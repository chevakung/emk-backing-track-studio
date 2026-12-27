import sqlite3InitModule, { type Database, type Sqlite3Static } from '@sqlite.org/sqlite-wasm';
import type { ChordRecord, GroupMix, LibraryRoot, LibraryView, Playlist, SongRecord, TrackMix } from '../types';

const DB_FILE = 'library-meta.sqlite3';
const PAGE_DEFAULT = 80;

let sqlite3: Sqlite3Static | null = null;
let db: Database | null = null;
let persistTimer = 0;
let ready: Promise<void> | null = null;

function json<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try { return JSON.parse(value) as T; } catch { return fallback; }
}

async function readPersisted(): Promise<Uint8Array | null> {
  try {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle(DB_FILE);
    const file = await handle.getFile();
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return null;
  }
}

async function writePersisted(bytes: Uint8Array) {
  const root = await navigator.storage.getDirectory();
  const handle = await root.getFileHandle(DB_FILE, { create: true });
  const writable = await handle.createWritable();
  await writable.write(bytes);
  await writable.close();
}

let persistDirty = false;

async function flushPersistNow() {
  if (!persistDirty || !db || !sqlite3) return;
  persistDirty = false;
  try {
    const data = sqlite3.capi.sqlite3_js_db_export(db);
    await writePersisted(data);
  } catch (err) {
    console.error('sqlite persist', err);
  }
}

function schedulePersist() {
  if (!db || !sqlite3) return;
  persistDirty = true;
  window.clearTimeout(persistTimer);
  persistTimer = window.setTimeout(() => {
    const idle = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    if (typeof idle === 'function') {
      idle(() => { void flushPersistNow(); }, { timeout: 2500 });
    } else {
      void flushPersistNow();
    }
  }, 1500);
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => { void flushPersistNow(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flushPersistNow();
  });
}

function migrate(database: Database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS roots (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      createdAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS songs (
      id TEXT PRIMARY KEY,
      rootId TEXT NOT NULL,
      relativePath TEXT NOT NULL,
      fileName TEXT NOT NULL,
      fileCode TEXT NOT NULL,
      folderPath TEXT NOT NULL DEFAULT '',
      size INTEGER NOT NULL DEFAULT 0,
      lastModified INTEGER NOT NULL DEFAULT 0,
      title TEXT NOT NULL,
      artist TEXT NOT NULL DEFAULT '',
      key TEXT NOT NULL DEFAULT '—',
      tempo REAL NOT NULL DEFAULT 0,
      ppq INTEGER NOT NULL DEFAULT 480,
      duration REAL NOT NULL DEFAULT 0,
      trackCount INTEGER NOT NULL DEFAULT 0,
      channels TEXT NOT NULL DEFAULT '[]',
      checksum TEXT NOT NULL DEFAULT '',
      tempoMap TEXT,
      lyricsText TEXT,
      lyricEvents TEXT,
      lyricLines TEXT,
      lyricWarnings TEXT,
      lyricSyncVersion INTEGER,
      isZxioFormat INTEGER DEFAULT 0,
      decodeStatus TEXT NOT NULL DEFAULT 'pending',
      decodeMessage TEXT,
      titleManual INTEGER NOT NULL DEFAULT 0,
      artistManual INTEGER NOT NULL DEFAULT 0,
      keyManual INTEGER NOT NULL DEFAULT 0,
      keyShift INTEGER NOT NULL DEFAULT 0,
      tempoPercent INTEGER NOT NULL DEFAULT 100,
      importedAt INTEGER NOT NULL,
      decodedAt INTEGER,
      UNIQUE(rootId, relativePath)
    );
    CREATE INDEX IF NOT EXISTS idx_songs_title ON songs(title COLLATE NOCASE);
    CREATE INDEX IF NOT EXISTS idx_songs_artist ON songs(artist COLLATE NOCASE);
    CREATE INDEX IF NOT EXISTS idx_songs_root ON songs(rootId);
    -- The recent/favorite indexes are created below, after adding their columns.
    CREATE TABLE IF NOT EXISTS chords (
      id TEXT PRIMARY KEY,
      songId TEXT NOT NULL,
      tick INTEGER NOT NULL,
      symbol TEXT NOT NULL,
      source TEXT NOT NULL,
      confidence REAL,
      version INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_chords_song ON chords(songId, tick);
    CREATE TABLE IF NOT EXISTS tracks (
      id TEXT PRIMARY KEY,
      songId TEXT NOT NULL,
      trackIndex INTEGER NOT NULL,
      name TEXT NOT NULL,
      channels TEXT NOT NULL DEFAULT '[]',
      drumCategory TEXT,
      sourceTrackIndexes TEXT,
      family TEXT NOT NULL,
      muted INTEGER NOT NULL DEFAULT 0,
      solo INTEGER NOT NULL DEFAULT 0,
      volume INTEGER NOT NULL DEFAULT 100,
      baseVolume INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_tracks_song ON tracks(songId);
    CREATE TABLE IF NOT EXISTS groups (
      id TEXT PRIMARY KEY,
      songId TEXT NOT NULL,
      name TEXT NOT NULL,
      trackIds TEXT,
      volume INTEGER NOT NULL DEFAULT 100,
      baseVolume INTEGER,
      muted INTEGER NOT NULL DEFAULT 0,
      solo INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_groups_song ON groups(songId);
    CREATE TABLE IF NOT EXISTS playlists (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      createdAt INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS playlist_songs (
      playlistId TEXT NOT NULL,
      songId TEXT NOT NULL,
      position INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (playlistId, songId)
    );
    CREATE INDEX IF NOT EXISTS idx_playlist_songs_song ON playlist_songs(songId);
  `);
  // Additive columns for older OPFS DB files (CREATE IF NOT EXISTS does not add new cols).
  for (const sql of [
    'ALTER TABLE songs ADD COLUMN keyShift INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE songs ADD COLUMN tempoPercent INTEGER NOT NULL DEFAULT 100',
    'ALTER TABLE songs ADD COLUMN capo INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE songs ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE songs ADD COLUMN lastPlayedAt INTEGER',
    'ALTER TABLE songs ADD COLUMN year INTEGER',
    'CREATE INDEX IF NOT EXISTS idx_songs_artist ON songs(artist COLLATE NOCASE)',
    'CREATE INDEX IF NOT EXISTS idx_songs_recent ON songs(lastPlayedAt DESC) WHERE lastPlayedAt IS NOT NULL',
    'CREATE INDEX IF NOT EXISTS idx_songs_fav ON songs(favorite, title COLLATE NOCASE) WHERE favorite = 1'
  ]) {
    try { database.exec(sql); } catch { /* already exists */ }
  }
}

export async function openLibraryDb() {
  if (ready) return ready;
  ready = (async () => {
    sqlite3 = await sqlite3InitModule();
    const existing = await readPersisted();
    db = new sqlite3.oo1.DB();
    if (existing && existing.byteLength > 0) {
      const p = sqlite3.wasm.allocFromTypedArray(existing);
      const rc = sqlite3.capi.sqlite3_deserialize(
        db.pointer!,
        'main',
        p,
        existing.byteLength,
        existing.byteLength,
        sqlite3.capi.SQLITE_DESERIALIZE_FREEONCLOSE | sqlite3.capi.SQLITE_DESERIALIZE_RESIZEABLE
      );
      if (rc !== 0) {
        db.close();
        db = new sqlite3.oo1.DB();
      }
    }
    migrate(db);
  })();
  return ready;
}

/** Flush pending writes and return a snapshot of the OPFS library database. */
export async function exportLibraryDbBytes(): Promise<Uint8Array> {
  await openLibraryDb();
  if (!db || !sqlite3) throw new Error('SQLite ยังไม่พร้อม');
  window.clearTimeout(persistTimer);
  persistDirty = false;
  const data = sqlite3.capi.sqlite3_js_db_export(db);
  await writePersisted(data);
  return data;
}

/** Replace the on-disk library DB and reopen (used by studio backup restore). */
export async function replaceLibraryFromBytes(bytes: Uint8Array): Promise<void> {
  window.clearTimeout(persistTimer);
  if (db) {
    try { db.close(); } catch { /* ignore */ }
  }
  db = null;
  ready = null;
  await writePersisted(bytes);
  await openLibraryDb();
}

function requireDb(): Database {
  if (!db) throw new Error('SQLite ยังไม่พร้อม');
  return db;
}

function rowToSong(r: Record<string, unknown>): SongRecord {
  return {
    id: String(r.id),
    rootId: String(r.rootId),
    relativePath: String(r.relativePath),
    fileName: String(r.fileName),
    fileCode: String(r.fileCode),
    folderPath: String(r.folderPath ?? ''),
    size: Number(r.size ?? 0),
    lastModified: Number(r.lastModified ?? 0),
    title: String(r.title),
    artist: String(r.artist ?? ''),
    year: r.year == null ? undefined : Number(r.year),
    key: String(r.key ?? '—'),
    tempo: Number(r.tempo ?? 0),
    ppq: Number(r.ppq ?? 480),
    duration: Number(r.duration ?? 0),
    trackCount: Number(r.trackCount ?? 0),
    channels: json(String(r.channels ?? '[]'), [] as number[]),
    checksum: String(r.checksum ?? ''),
    tempoMap: json(r.tempoMap as string | null, undefined),
    lyricsText: (r.lyricsText as string) || undefined,
    lyricEvents: json(r.lyricEvents as string | null, undefined),
    lyricLines: json(r.lyricLines as string | null, undefined),
    lyricWarnings: json(r.lyricWarnings as string | null, undefined),
    lyricSyncVersion: r.lyricSyncVersion == null ? undefined : Number(r.lyricSyncVersion),
    isZxioFormat: Boolean(r.isZxioFormat),
    decodeStatus: (r.decodeStatus as SongRecord['decodeStatus']) || 'pending',
    decodeMessage: (r.decodeMessage as string) || undefined,
    titleManual: Boolean(r.titleManual),
    artistManual: Boolean(r.artistManual),
    keyManual: Boolean(r.keyManual),
    keyShift: Number(r.keyShift ?? 0),
    tempoPercent: Number(r.tempoPercent ?? 100),
    capo: Number(r.capo ?? 0),
    favorite: Boolean(r.favorite),
    lastPlayedAt: r.lastPlayedAt == null ? undefined : Number(r.lastPlayedAt),
    importedAt: Number(r.importedAt),
    decodedAt: r.decodedAt == null ? undefined : Number(r.decodedAt)
  };
}

export async function insertRoot(root: LibraryRoot) {
  await openLibraryDb();
  requireDb().exec({
    sql: 'INSERT OR REPLACE INTO roots (id, name, kind, createdAt) VALUES (?, ?, ?, ?)',
    bind: [root.id, root.name, root.kind, root.createdAt]
  });
  schedulePersist();
}

export async function rootKind(id: string): Promise<LibraryRoot['kind'] | undefined> {
  await openLibraryDb();
  const kind = requireDb().selectValue('SELECT kind FROM roots WHERE id = ?', [id]);
  return kind === 'directory' || kind === 'loose' ? kind : undefined;
}

export async function listRoots(): Promise<LibraryRoot[]> {
  await openLibraryDb();
  const rows = requireDb().exec({
    sql: 'SELECT * FROM roots ORDER BY createdAt',
    rowMode: 'object',
    returnValue: 'resultRows'
  }) as Record<string, unknown>[];
  return rows.map((o) => ({
    id: String(o.id), name: String(o.name), kind: o.kind as LibraryRoot['kind'], createdAt: Number(o.createdAt)
  }));
}

export async function deleteRoot(rootId: string) {
  await openLibraryDb();
  const d = requireDb();
  d.exec('BEGIN');
  try {
    const songIds = (d.selectValues('SELECT id FROM songs WHERE rootId = ?', [rootId]) ?? []).map(String);
    for (const id of songIds) {
      d.exec({ sql: 'DELETE FROM chords WHERE songId = ?', bind: [id] });
      d.exec({ sql: 'DELETE FROM tracks WHERE songId = ?', bind: [id] });
      d.exec({ sql: 'DELETE FROM groups WHERE songId = ?', bind: [id] });
      d.exec({ sql: 'DELETE FROM playlist_songs WHERE songId = ?', bind: [id] });
    }
    d.exec({ sql: 'DELETE FROM songs WHERE rootId = ?', bind: [rootId] });
    d.exec({ sql: 'DELETE FROM roots WHERE id = ?', bind: [rootId] });
    d.exec('COMMIT');
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  }
  schedulePersist();
}

let scanNumber = 0;

/** Keep incomplete imports out of the library and out of OPFS snapshots. */
export async function beginFolderScan(root: LibraryRoot, rescan: boolean) {
  await openLibraryDb();
  const d = requireDb();
  const table = `temp.folder_scan_${++scanNumber}`;
  d.exec(`CREATE TEMP TABLE ${table} (
    id TEXT, relativePath TEXT, fileName TEXT, fileCode TEXT, folderPath TEXT,
    size INTEGER, lastModified INTEGER, title TEXT, artist TEXT, year INTEGER,
    decodeStatus TEXT, importedAt INTEGER
  )`);

  function existing(paths: string[]) {
    const stamps = new Map<string, { id: string; size: number; lastModified: number; status: string }>();
    if (!rescan || !paths.length) return stamps;
    const rows = d.exec({
      sql: `SELECT relativePath, id, size, lastModified, decodeStatus FROM songs
            WHERE rootId = ? AND relativePath IN (${paths.map(() => '?').join(',')})`,
      bind: [root.id, ...paths], rowMode: 'array', returnValue: 'resultRows'
    });
    for (const [path, id, size, modified, status] of rows) {
      stamps.set(String(path), { id: String(id), size: Number(size), lastModified: Number(modified), status: String(status) });
    }
    return stamps;
  }

  function stage(rows: SongInsert[]) {
    if (!rows.length) return;
    // Keep each statement below the 999-variable limit even on older SQLite builds.
    for (let i = 0; i < rows.length; i += 80) {
      const part = rows.slice(i, i + 80);
      d.exec({
        sql: `INSERT INTO ${table} VALUES ${part.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?)').join(',')}`,
        bind: part.flatMap(s => [s.id, s.relativePath, s.fileName, s.fileCode, s.folderPath,
          s.size, s.lastModified, s.title, s.artist, s.year ?? null, s.decodeStatus ?? 'pending', s.importedAt])
      });
    }
  }

  function commit() {
    if (d !== requireDb()) throw new Error('คลังเพลงเปลี่ยนไป กรุณาเลือกโฟลเดอร์อีกครั้ง');
    d.exec('BEGIN');
    try {
      if (!rescan) {
        d.exec({ sql: 'INSERT INTO roots (id, name, kind, createdAt) VALUES (?, ?, ?, ?)',
          bind: [root.id, root.name, root.kind, root.createdAt] });
      } else {
        if (!d.selectValue('SELECT 1 FROM roots WHERE id = ?', [root.id])) throw new Error('ไม่พบโฟลเดอร์เดิม');
        // Refresh derived data at next playback. Keep manual/import cues and mixer controls.
        d.exec(`UPDATE chords SET version = NULL WHERE source = 'auto' AND songId IN (SELECT id FROM ${table})`);
        d.exec(`UPDATE tracks SET baseVolume = NULL WHERE songId IN (SELECT id FROM ${table})`);
      }
      d.exec({
        sql: `INSERT INTO songs (id, rootId, relativePath, fileName, fileCode, folderPath, size, lastModified,
                title, artist, year, decodeStatus, importedAt)
              SELECT id, ?, relativePath, fileName, fileCode, folderPath, size, lastModified,
                title, artist, year, decodeStatus, importedAt FROM ${table} WHERE true
              ON CONFLICT(rootId, relativePath) DO UPDATE SET
                size=excluded.size, lastModified=excluded.lastModified, importedAt=excluded.importedAt,
                title=CASE WHEN titleManual THEN songs.title ELSE excluded.title END,
                artist=CASE WHEN artistManual THEN songs.artist ELSE excluded.artist END,
                year=excluded.year, decodeStatus=excluded.decodeStatus, decodedAt=NULL, decodeMessage=NULL,
                key=CASE WHEN keyManual THEN songs.key ELSE '—' END,
                tempo=0, ppq=480, duration=0, trackCount=0, channels='[]', checksum='',
                tempoMap=NULL, lyricsText=NULL, lyricEvents=NULL, lyricLines=NULL, lyricWarnings=NULL,
                lyricSyncVersion=NULL, isZxioFormat=0`,
        bind: [root.id]
      });
      d.exec('COMMIT');
    } catch (err) {
      d.exec('ROLLBACK');
      throw err;
    }
    schedulePersist();
  }
  return { existing, stage, commit, dispose: () => d.exec(`DROP TABLE IF EXISTS ${table}`) };
}

export type SongInsert = Pick<
  SongRecord,
  'id' | 'rootId' | 'relativePath' | 'fileName' | 'fileCode' | 'folderPath' | 'size' | 'lastModified' | 'title' | 'artist' | 'importedAt'
> & { decodeStatus?: SongRecord['decodeStatus']; year?: number };

/** Insert songs; skips rows that already exist at the same root+path. Returns how many were added. */
export async function insertSongsSkipExisting(rows: SongInsert[]): Promise<number> {
  await openLibraryDb();
  const d = requireDb();
  let added = 0;
  d.exec('BEGIN');
  try {
    for (const s of rows) {
      const exists = d.selectValue('SELECT 1 FROM songs WHERE rootId = ? AND relativePath = ?', [s.rootId, s.relativePath]);
      if (exists) continue;
      d.exec({
        sql: `INSERT INTO songs (
          id, rootId, relativePath, fileName, fileCode, folderPath, size, lastModified,
          title, artist, year, key, tempo, ppq, duration, trackCount, channels, checksum,
          decodeStatus, importedAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '—', 0, 480, 0, 0, '[]', '', ?, ?)`,
        bind: [
          s.id, s.rootId, s.relativePath, s.fileName, s.fileCode, s.folderPath, s.size, s.lastModified,
          s.title, s.artist ?? '', s.year ?? null, s.decodeStatus ?? 'pending', s.importedAt
        ]
      });
      added++;
    }
    d.exec('COMMIT');
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  }
  schedulePersist();
  return added;
}

/** Songs imported as filenames only — one deferred peekEmkInfo pass each. */
export async function listSongsNeedingTitlePeek(limit = 40): Promise<SongRecord[]> {
  await openLibraryDb();
  const rows = requireDb().exec({
    sql: `SELECT * FROM songs
          WHERE titleManual = 0
            AND decodeStatus = 'pending'
          ORDER BY importedAt DESC
          LIMIT ?`,
    bind: [limit],
    rowMode: 'object',
    returnValue: 'resultRows'
  }) as Record<string, unknown>[];
  return rows.map(rowToSong);
}

const ALL_VIEW: LibraryView = { kind: 'all' };

/** FROM / WHERE / ORDER BY for a library view plus an optional text search. */
function buildSongQuery(query: string, view: LibraryView) {
  const q = query.trim().toLowerCase();
  let from = 'songs';
  const fromBinds: (string | number)[] = [];
  const where: string[] = [];
  const whereBinds: (string | number)[] = [];
  let order = 'songs.title COLLATE NOCASE';
  const orderBinds: (string | number)[] = [];
  switch (view.kind) {
    case 'recent':
      where.push('songs.lastPlayedAt IS NOT NULL');
      order = 'songs.lastPlayedAt DESC';
      break;
    case 'favorites':
      where.push('songs.favorite = 1');
      break;
    case 'playlists':
      where.push('songs.id IN (SELECT songId FROM playlist_songs)');
      break;
    case 'playlist':
      from = 'songs JOIN playlist_songs ps ON ps.songId = songs.id AND ps.playlistId = ?';
      fromBinds.push(view.id);
      order = 'ps.position, songs.title COLLATE NOCASE';
      break;
    default:
      break;
  }
  if (q) {
    const like = `%${q}%`;
    const starts = `${q}%`;
    where.push('(lower(songs.title) LIKE ? OR lower(songs.artist) LIKE ? OR lower(songs.fileCode) LIKE ? OR lower(songs.fileName) LIKE ?)');
    whereBinds.push(like, like, like, like);
    // Relevance: exact → starts with → ends with → artist exact → contains → shorter title.
    // Keep view order (e.g. recent) as a secondary signal only when not searching.
    order = `
      CASE
        WHEN lower(songs.title) = ? THEN 0
        WHEN lower(songs.title) LIKE ? THEN 1
        WHEN substr(lower(songs.title), ?) = ? THEN 2
        WHEN lower(songs.artist) = ? THEN 3
        WHEN lower(songs.artist) LIKE ? THEN 4
        WHEN lower(songs.title) LIKE ? THEN 5
        ELSE 6
      END,
      length(songs.title),
      songs.title COLLATE NOCASE
    `.replace(/\s+/g, ' ').trim();
    orderBinds.push(q, starts, -q.length, q, q, starts, like);
  }
  return {
    from,
    where: where.length ? `WHERE ${where.join(' AND ')}` : '',
    order,
    whereBinds: [...fromBinds, ...whereBinds],
    orderBinds
  };
}

export async function countSongs(query = '', view: LibraryView = ALL_VIEW): Promise<number> {
  await openLibraryDb();
  const b = buildSongQuery(query, view);
  // sqlite-wasm rejects an empty bind array for a statement without parameters.
  return Number(requireDb().selectValue(`SELECT COUNT(*) FROM ${b.from} ${b.where}`, b.whereBinds.length ? b.whereBinds : undefined) ?? 0);
}

/** Columns needed by list rows / recommendations (omits heavy lyric/tempo blobs). */
const SONG_LITE_COLS = `
  songs.id, songs.rootId, songs.relativePath, songs.fileName, songs.fileCode,
  songs.folderPath, songs.size, songs.lastModified, songs.title, songs.artist,
  songs.year, songs.key, songs.tempo, songs.ppq, songs.duration, songs.trackCount,
  songs.decodeStatus, songs.decodeMessage, songs.titleManual, songs.artistManual,
  songs.keyManual, songs.keyShift, songs.tempoPercent, songs.capo,
  songs.favorite, songs.lastPlayedAt, songs.importedAt, songs.decodedAt
`.replace(/\s+/g, ' ').trim();

export async function searchSongs(
  query = '',
  offset = 0,
  limit = PAGE_DEFAULT,
  view: LibraryView = ALL_VIEW
): Promise<SongRecord[]> {
  await openLibraryDb();
  const b = buildSongQuery(query, view);
  const rows = requireDb().exec({
    sql: `SELECT ${SONG_LITE_COLS} FROM ${b.from} ${b.where} ORDER BY ${b.order} LIMIT ? OFFSET ?`,
    bind: [...b.whereBinds, ...b.orderBinds, limit, offset],
    rowMode: 'object',
    returnValue: 'resultRows'
  }) as Record<string, unknown>[];
  return rows.map(rowToSong);
}

/** Bounded primary-key lookups, without loading lyric blobs or sorting whole playlists. */
export async function recommendationSongs(ids?: string[]): Promise<SongRecord[]> {
  if (ids && !ids.length) return [];
  await openLibraryDb();
  const keys = ids?.slice(0, 128);
  const rows = requireDb().exec({
    sql: `SELECT ${SONG_LITE_COLS} FROM songs WHERE songs.id IN (${
      keys ? keys.map(() => '?').join(',') : 'SELECT songId FROM playlist_songs LIMIT 64'
    })`,
    bind: keys, rowMode: 'object', returnValue: 'resultRows'
  }) as Record<string, unknown>[];
  return rows.map(rowToSong);
}

/** Fast indexed lookup by exact artist name (case-insensitive). */
export async function listSongsByArtist(artist: string, limit = 24): Promise<SongRecord[]> {
  const a = artist.trim();
  if (!a) return [];
  await openLibraryDb();
  const rows = requireDb().exec({
    sql: `SELECT ${SONG_LITE_COLS} FROM songs
          WHERE songs.artist = ? COLLATE NOCASE
          LIMIT ?`,
    bind: [a, limit],
    rowMode: 'object',
    returnValue: 'resultRows'
  }) as Record<string, unknown>[];
  return rows.map(rowToSong);
}

export async function getLibraryCounts(): Promise<{ all: number; favorites: number; recent: number; playlisted: number }> {
  await openLibraryDb();
  const d = requireDb();
  const n = (sql: string) => Number(d.selectValue(sql) ?? 0);
  return {
    all: n('SELECT COUNT(*) FROM songs'),
    favorites: n('SELECT COUNT(*) FROM songs WHERE favorite = 1'),
    recent: n('SELECT COUNT(*) FROM songs WHERE lastPlayedAt IS NOT NULL'),
    playlisted: n('SELECT COUNT(*) FROM songs WHERE id IN (SELECT songId FROM playlist_songs)')
  };
}

export async function listPlaylists(): Promise<Playlist[]> {
  await openLibraryDb();
  const rows = requireDb().exec({
    sql: `SELECT p.id, p.name, p.createdAt,
            (SELECT COUNT(*) FROM playlist_songs ps WHERE ps.playlistId = p.id) AS count
          FROM playlists p ORDER BY p.createdAt`,
    rowMode: 'object',
    returnValue: 'resultRows'
  }) as Record<string, unknown>[];
  return rows.map((o) => ({ id: String(o.id), name: String(o.name), createdAt: Number(o.createdAt), count: Number(o.count ?? 0) }));
}

export async function createPlaylist(name: string): Promise<Playlist> {
  await openLibraryDb();
  const playlist: Playlist = { id: crypto.randomUUID(), name: name.trim() || 'เพลย์ลิสต์ใหม่', createdAt: Date.now(), count: 0 };
  requireDb().exec({
    sql: 'INSERT INTO playlists (id, name, createdAt) VALUES (?, ?, ?)',
    bind: [playlist.id, playlist.name, playlist.createdAt]
  });
  schedulePersist();
  return playlist;
}

export async function renamePlaylist(id: string, name: string) {
  await openLibraryDb();
  requireDb().exec({ sql: 'UPDATE playlists SET name = ? WHERE id = ?', bind: [name.trim() || 'เพลย์ลิสต์', id] });
  schedulePersist();
}

export async function deletePlaylist(id: string) {
  await openLibraryDb();
  const d = requireDb();
  d.exec({ sql: 'DELETE FROM playlist_songs WHERE playlistId = ?', bind: [id] });
  d.exec({ sql: 'DELETE FROM playlists WHERE id = ?', bind: [id] });
  schedulePersist();
}

export async function playlistIdsForSong(songId: string): Promise<string[]> {
  await openLibraryDb();
  return (requireDb().selectValues('SELECT playlistId FROM playlist_songs WHERE songId = ?', [songId]) ?? []).map(String);
}

export async function setSongInPlaylist(playlistId: string, songId: string, inList: boolean) {
  await openLibraryDb();
  const d = requireDb();
  if (inList) {
    const next = Number(d.selectValue('SELECT COALESCE(MAX(position), 0) + 1 FROM playlist_songs WHERE playlistId = ?', [playlistId]) ?? 1);
    d.exec({
      sql: 'INSERT OR IGNORE INTO playlist_songs (playlistId, songId, position) VALUES (?, ?, ?)',
      bind: [playlistId, songId, next]
    });
  } else {
    d.exec({ sql: 'DELETE FROM playlist_songs WHERE playlistId = ? AND songId = ?', bind: [playlistId, songId] });
  }
  schedulePersist();
}

export async function getSong(id: string): Promise<SongRecord | undefined> {
  await openLibraryDb();
  const rows = requireDb().exec({
    sql: 'SELECT * FROM songs WHERE id = ?',
    bind: [id],
    rowMode: 'object',
    returnValue: 'resultRows'
  }) as Record<string, unknown>[];
  return rows[0] ? rowToSong(rows[0]) : undefined;
}

export async function updateSong(id: string, patch: Partial<SongRecord>) {
  await openLibraryDb();
  const cur = await getSong(id);
  if (!cur) return;
  const next = { ...cur, ...patch };
  requireDb().exec({
    sql: `UPDATE songs SET
      title=?, artist=?, year=?, key=?, tempo=?, ppq=?, duration=?, trackCount=?, channels=?, checksum=?,
      tempoMap=?, lyricsText=?, lyricEvents=?, lyricLines=?, lyricWarnings=?, lyricSyncVersion=?,
      isZxioFormat=?, decodeStatus=?, decodeMessage=?, titleManual=?, artistManual=?, keyManual=?,
      keyShift=?, tempoPercent=?, capo=?, favorite=?, lastPlayedAt=?,
      decodedAt=?, size=?, lastModified=?, fileCode=?
      WHERE id=?`,
    bind: [
      next.title, next.artist, next.year ?? null, next.key, next.tempo, next.ppq, next.duration, next.trackCount,
      JSON.stringify(next.channels ?? []), next.checksum,
      next.tempoMap ? JSON.stringify(next.tempoMap) : null,
      next.lyricsText ?? null,
      next.lyricEvents ? JSON.stringify(next.lyricEvents) : null,
      next.lyricLines ? JSON.stringify(next.lyricLines) : null,
      next.lyricWarnings ? JSON.stringify(next.lyricWarnings) : null,
      next.lyricSyncVersion ?? null,
      next.isZxioFormat ? 1 : 0,
      next.decodeStatus, next.decodeMessage ?? null,
      next.titleManual ? 1 : 0, next.artistManual ? 1 : 0, next.keyManual ? 1 : 0,
      next.keyShift ?? 0, next.tempoPercent ?? 100,
      next.capo ?? 0, next.favorite ? 1 : 0, next.lastPlayedAt ?? null,
      next.decodedAt ?? null, next.size, next.lastModified, next.fileCode, id
    ]
  });
  schedulePersist();
}

export async function deleteSong(id: string) {
  await openLibraryDb();
  const d = requireDb();
  d.exec('BEGIN');
  try {
    d.exec({ sql: 'DELETE FROM chords WHERE songId = ?', bind: [id] });
    d.exec({ sql: 'DELETE FROM tracks WHERE songId = ?', bind: [id] });
    d.exec({ sql: 'DELETE FROM groups WHERE songId = ?', bind: [id] });
    d.exec({ sql: 'DELETE FROM playlist_songs WHERE songId = ?', bind: [id] });
    d.exec({ sql: 'DELETE FROM songs WHERE id = ?', bind: [id] });
    d.exec('COMMIT');
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  }
  schedulePersist();
}

export async function clearAllLibrary() {
  await openLibraryDb();
  const d = requireDb();
  d.exec('BEGIN');
  try {
    d.exec('DELETE FROM chords');
    d.exec('DELETE FROM tracks');
    d.exec('DELETE FROM groups');
    d.exec('DELETE FROM playlist_songs');
    d.exec('DELETE FROM songs');
    d.exec('DELETE FROM roots');
    d.exec('COMMIT');
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  }
  schedulePersist();
}

export async function listChords(songId: string): Promise<ChordRecord[]> {
  await openLibraryDb();
  return readChordRows(songId);
}

function readChordRows(songId: string): ChordRecord[] {
  const rows = requireDb().exec({
    sql: 'SELECT * FROM chords WHERE songId = ? ORDER BY tick',
    bind: [songId],
    rowMode: 'object',
    returnValue: 'resultRows'
  }) as Record<string, unknown>[];
  return rows.map((o) => ({
    id: String(o.id), songId: String(o.songId), tick: Number(o.tick), symbol: String(o.symbol),
    source: o.source as ChordRecord['source'],
    confidence: o.confidence == null ? undefined : Number(o.confidence),
    version: o.version == null ? undefined : Number(o.version)
  }));
}

export type AnalysisMode = 'keep' | 'all';

export function planChordAnalysis(current: ChordRecord[], generated: ChordRecord[], mode: AnalysisMode) {
  const protectedRows = current.filter(c => c.source !== 'auto');
  const occupied = new Set(protectedRows.map(c => c.tick));
  const inserts = mode === 'keep' ? generated.filter(c => !occupied.has(c.tick)) : generated;
  return { protectedRows, inserts };
}

/** Update only the selected song. Recheck cache eligibility inside the write path. */
export async function saveChordAnalysis(
  songId: string, generated: ChordRecord[], mode: AnalysisMode,
  isCurrent: () => boolean, confirmAll: (counts: { total: number; manual: number; imported: number }) => boolean,
  eligible?: (current: ChordRecord[]) => boolean
) {
  if (!generated.length || generated.some(c => c.songId !== songId || c.source !== 'auto')) return false;
  await openLibraryDb();
  if (!isCurrent()) return false;
  // Read again after preview. No async gap between checking, confirming and writing.
  const current = readChordRows(songId);
  if (eligible && !eligible(current)) return false;
  const { protectedRows, inserts } = planChordAnalysis(current, generated, mode);
  if (mode === 'all') {
    if (!confirmAll({
      total: current.length,
      manual: protectedRows.filter(c => c.source === 'manual').length,
      imported: protectedRows.filter(c => c.source === 'import').length
    })) return false;
  } else if (mode !== 'keep') return false;
  if (!isCurrent()) return false;
  writeChordRows(songId, inserts, mode === 'keep');
  return true;
}

export async function replaceChords(songId: string, chords: ChordRecord[], confirmOverwrite?: () => boolean) {
  if (!chords.length) return false;
  await openLibraryDb();
  const d = requireDb();
  // Check persisted rows immediately before replacement, including edits made during file reads.
  const protectedRow = d.selectValue("SELECT 1 FROM chords WHERE songId = ? AND source IS NOT 'auto' LIMIT 1", [songId]);
  if (protectedRow && !confirmOverwrite?.()) return false;
  writeChordRows(songId, chords, false);
  return true;
}

function writeChordRows(songId: string, chords: ChordRecord[], keepUserRows: boolean) {
  const d = requireDb();
  d.exec('BEGIN');
  try {
    const sql = keepUserRows ? "DELETE FROM chords WHERE songId = ? AND source = 'auto'" : 'DELETE FROM chords WHERE songId = ?';
    d.exec({ sql, bind: [songId] });
    for (const c of chords) {
      d.exec({
        sql: 'INSERT INTO chords (id, songId, tick, symbol, source, confidence, version) VALUES (?, ?, ?, ?, ?, ?, ?)',
        bind: [c.id, songId, c.tick, c.symbol, c.source, c.confidence ?? null, c.version ?? null]
      });
    }
    d.exec('COMMIT');
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  }
  schedulePersist();
}

export async function putChord(chord: ChordRecord) {
  await openLibraryDb();
  requireDb().exec({
    sql: 'INSERT OR REPLACE INTO chords (id, songId, tick, symbol, source, confidence, version) VALUES (?, ?, ?, ?, ?, ?, ?)',
    bind: [chord.id, chord.songId, chord.tick, chord.symbol, chord.source, chord.confidence ?? null, chord.version ?? null]
  });
  schedulePersist();
}

export async function deleteChord(id: string) {
  await openLibraryDb();
  requireDb().exec({ sql: 'DELETE FROM chords WHERE id = ?', bind: [id] });
  schedulePersist();
}

export async function listTracks(songId: string): Promise<TrackMix[]> {
  await openLibraryDb();
  const rows = requireDb().exec({
    sql: 'SELECT * FROM tracks WHERE songId = ? ORDER BY trackIndex',
    bind: [songId],
    rowMode: 'object',
    returnValue: 'resultRows'
  }) as Record<string, unknown>[];
  return rows.map((o) => ({
    id: String(o.id), songId: String(o.songId), trackIndex: Number(o.trackIndex), name: String(o.name),
    channels: json(String(o.channels ?? '[]'), [] as number[]),
    drumCategory: (o.drumCategory as string) || undefined,
    sourceTrackIndexes: json(o.sourceTrackIndexes as string | null, undefined),
    family: String(o.family), muted: Boolean(o.muted), solo: Boolean(o.solo),
    volume: Number(o.volume), baseVolume: o.baseVolume == null ? undefined : Number(o.baseVolume)
  }));
}

export async function replaceTracks(songId: string, tracks: TrackMix[]) {
  await openLibraryDb();
  const d = requireDb();
  d.exec('BEGIN');
  try {
    d.exec({ sql: 'DELETE FROM tracks WHERE songId = ?', bind: [songId] });
    for (const t of tracks) {
      d.exec({
        sql: `INSERT INTO tracks (id, songId, trackIndex, name, channels, drumCategory, sourceTrackIndexes, family, muted, solo, volume, baseVolume)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        bind: [
          t.id, songId, t.trackIndex, t.name, JSON.stringify(t.channels), t.drumCategory ?? null,
          t.sourceTrackIndexes ? JSON.stringify(t.sourceTrackIndexes) : null,
          t.family, t.muted ? 1 : 0, t.solo ? 1 : 0, t.volume, t.baseVolume ?? null
        ]
      });
    }
    d.exec('COMMIT');
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  }
  schedulePersist();
}

export async function putTrack(track: TrackMix) {
  await openLibraryDb();
  requireDb().exec({
    sql: `INSERT OR REPLACE INTO tracks (id, songId, trackIndex, name, channels, drumCategory, sourceTrackIndexes, family, muted, solo, volume, baseVolume)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    bind: [
      track.id, track.songId, track.trackIndex, track.name, JSON.stringify(track.channels), track.drumCategory ?? null,
      track.sourceTrackIndexes ? JSON.stringify(track.sourceTrackIndexes) : null,
      track.family, track.muted ? 1 : 0, track.solo ? 1 : 0, track.volume, track.baseVolume ?? null
    ]
  });
  schedulePersist();
}

export async function listGroups(songId: string): Promise<GroupMix[]> {
  await openLibraryDb();
  const rows = requireDb().exec({
    sql: 'SELECT * FROM groups WHERE songId = ?',
    bind: [songId],
    rowMode: 'object',
    returnValue: 'resultRows'
  }) as Record<string, unknown>[];
  return rows.map((o) => ({
    id: String(o.id), songId: String(o.songId), name: String(o.name),
    trackIds: json(o.trackIds as string | null, undefined),
    volume: Number(o.volume), baseVolume: o.baseVolume == null ? undefined : Number(o.baseVolume),
    muted: Boolean(o.muted), solo: Boolean(o.solo)
  }));
}

export async function replaceGroups(songId: string, groups: GroupMix[]) {
  await openLibraryDb();
  const d = requireDb();
  d.exec('BEGIN');
  try {
    d.exec({ sql: 'DELETE FROM groups WHERE songId = ?', bind: [songId] });
    for (const g of groups) {
      d.exec({
        sql: `INSERT INTO groups (id, songId, name, trackIds, volume, baseVolume, muted, solo) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        bind: [g.id, songId, g.name, g.trackIds ? JSON.stringify(g.trackIds) : null, g.volume, g.baseVolume ?? null, g.muted ? 1 : 0, g.solo ? 1 : 0]
      });
    }
    d.exec('COMMIT');
  } catch (e) {
    d.exec('ROLLBACK');
    throw e;
  }
  schedulePersist();
}

export async function putGroup(group: GroupMix) {
  await openLibraryDb();
  requireDb().exec({
    sql: `INSERT OR REPLACE INTO groups (id, songId, name, trackIds, volume, baseVolume, muted, solo) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    bind: [group.id, group.songId, group.name, group.trackIds ? JSON.stringify(group.trackIds) : null, group.volume, group.baseVolume ?? null, group.muted ? 1 : 0, group.solo ? 1 : 0]
  });
  schedulePersist();
}

export async function flushLibraryDb() {
  if (!db || !sqlite3) return;
  const data = sqlite3.capi.sqlite3_js_db_export(db);
  await writePersisted(data);
}
