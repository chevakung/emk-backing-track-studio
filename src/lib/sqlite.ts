import sqlite3InitModule, { type Database, type Sqlite3Static } from '@sqlite.org/sqlite-wasm';
import type { ChordRecord, GroupMix, LibraryRoot, SongRecord, TrackMix } from '../types';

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

function schedulePersist() {
  if (!db || !sqlite3) return;
  window.clearTimeout(persistTimer);
  persistTimer = window.setTimeout(() => {
    void (async () => {
      if (!db || !sqlite3) return;
      try {
        const data = sqlite3.capi.sqlite3_js_db_export(db);
        await writePersisted(data);
      } catch (err) {
        console.error('sqlite persist', err);
      }
    })();
  }, 400);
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
    CREATE INDEX IF NOT EXISTS idx_songs_root ON songs(rootId);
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
  `);
  // Additive columns for older OPFS DB files (CREATE IF NOT EXISTS does not add new cols).
  for (const sql of [
    'ALTER TABLE songs ADD COLUMN keyShift INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE songs ADD COLUMN tempoPercent INTEGER NOT NULL DEFAULT 100'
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

export type SongInsert = Pick<
  SongRecord,
  'id' | 'rootId' | 'relativePath' | 'fileName' | 'fileCode' | 'folderPath' | 'size' | 'lastModified' | 'title' | 'artist' | 'importedAt'
> & { decodeStatus?: SongRecord['decodeStatus'] };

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
          title, artist, key, tempo, ppq, duration, trackCount, channels, checksum,
          decodeStatus, importedAt
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '—', 0, 480, 0, 0, '[]', '', ?, ?)`,
        bind: [
          s.id, s.rootId, s.relativePath, s.fileName, s.fileCode, s.folderPath, s.size, s.lastModified,
          s.title, s.artist ?? '', s.decodeStatus ?? 'pending', s.importedAt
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

/** Songs that still only have a filename as the title (need peekEmkInfo). */
export async function listSongsNeedingTitlePeek(limit = 40): Promise<SongRecord[]> {
  await openLibraryDb();
  const rows = requireDb().exec({
    sql: `SELECT * FROM songs
          WHERE titleManual = 0
            AND (decodeStatus = 'pending' OR decodeStatus = 'metadata-only')
            AND (artist = '' OR title = replace(fileName, '.emk', '') OR title = replace(fileName, '.EMK', ''))
          ORDER BY title COLLATE NOCASE
          LIMIT ?`,
    bind: [limit],
    rowMode: 'object',
    returnValue: 'resultRows'
  }) as Record<string, unknown>[];
  return rows.map(rowToSong);
}

export async function countSongs(query = ''): Promise<number> {
  await openLibraryDb();
  const q = query.trim().toLowerCase();
  if (!q) return Number(requireDb().selectValue('SELECT COUNT(*) FROM songs') ?? 0);
  const like = `%${q}%`;
  return Number(requireDb().selectValue(
    `SELECT COUNT(*) FROM songs WHERE lower(title) LIKE ? OR lower(artist) LIKE ? OR lower(fileCode) LIKE ? OR lower(fileName) LIKE ?`,
    [like, like, like, like]
  ) ?? 0);
}

export async function searchSongs(query = '', offset = 0, limit = PAGE_DEFAULT): Promise<SongRecord[]> {
  await openLibraryDb();
  const q = query.trim().toLowerCase();
  const sql = q
    ? `SELECT * FROM songs WHERE lower(title) LIKE ? OR lower(artist) LIKE ? OR lower(fileCode) LIKE ? OR lower(fileName) LIKE ?
       ORDER BY title COLLATE NOCASE LIMIT ? OFFSET ?`
    : `SELECT * FROM songs ORDER BY title COLLATE NOCASE LIMIT ? OFFSET ?`;
  const bind = q ? [`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, limit, offset] : [limit, offset];
  const rows = requireDb().exec({
    sql,
    bind,
    rowMode: 'object',
    returnValue: 'resultRows'
  }) as Record<string, unknown>[];
  return rows.map(rowToSong);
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
      title=?, artist=?, key=?, tempo=?, ppq=?, duration=?, trackCount=?, channels=?, checksum=?,
      tempoMap=?, lyricsText=?, lyricEvents=?, lyricLines=?, lyricWarnings=?, lyricSyncVersion=?,
      isZxioFormat=?, decodeStatus=?, decodeMessage=?, titleManual=?, artistManual=?, keyManual=?,
      keyShift=?, tempoPercent=?,
      decodedAt=?, size=?, lastModified=?, fileCode=?
      WHERE id=?`,
    bind: [
      next.title, next.artist, next.key, next.tempo, next.ppq, next.duration, next.trackCount,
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

export async function replaceChords(songId: string, chords: ChordRecord[]) {
  await openLibraryDb();
  const d = requireDb();
  d.exec('BEGIN');
  try {
    d.exec({ sql: 'DELETE FROM chords WHERE songId = ?', bind: [songId] });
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
