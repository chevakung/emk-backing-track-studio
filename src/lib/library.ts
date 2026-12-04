import type { LibraryRoot, SongRecord } from '../types';
import { deleteRootHandle } from './db';
import { peekEmkInfo } from './emk';
import {
  fileFromDirectory,
  getDirectoryRootHandle,
  persistDirectoryRoot,
  persistLooseFileRoot,
  pickDirectory,
  pickEmkFiles,
  pickSongPackFiles,
  removePersistedRoot,
  resolveSongFile,
  saveBytesWithPicker,
  supportsDirectoryPicker,
  supportsOpenFilePicker,
  writeEmkUnderImports,
  type FsProgress
} from './fsAccess';
import { buildSongPack, parseSongPack, prefsToDbRows } from './songPack';
import {
  clearAllLibrary,
  deleteSong,
  getSong,
  insertRoot,
  insertSongsSkipExisting,
  listChords,
  listGroups,
  listRoots,
  listSongsNeedingTitlePeek,
  listTracks,
  replaceChords,
  replaceGroups,
  replaceTracks,
  updateSong,
  type SongInsert
} from './sqlite';

const uid = () => crypto.randomUUID();

export { supportsDirectoryPicker, supportsOpenFilePicker };

export async function addDirectoryToLibrary(opts: {
  signal?: { cancelled: boolean };
  onProgress?: (p: FsProgress & { phase: 'scan' | 'insert' }) => void;
}): Promise<{ root: LibraryRoot; added: number; scanned: number }> {
  if (!supportsDirectoryPicker()) throw new Error('เบราว์เซอร์นี้ไม่รองรับการผูกโฟลเดอร์ ใช้ Chrome หรือ Edge');
  const handle = await pickDirectory();
  if (!handle) throw new Error('cancelled');
  const root: LibraryRoot = { id: uid(), name: handle.name, kind: 'directory', createdAt: Date.now() };
  await persistDirectoryRoot(root.id, handle);
  await insertRoot(root);

  let added = 0;
  let scanned = 0;
  let seen = 0;
  const batch: SongInsert[] = [];
  const flush = async () => {
    if (!batch.length) return;
    added += await insertSongsSkipExisting(batch.splice(0, batch.length));
  };

  // One pass: walk → read songInfo → insert. No deferred re-read of the same files.
  type DirLike = FileSystemDirectoryHandle & {
    entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
  };
  type FileLike = FileSystemFileHandle & { getFile(): Promise<File> };

  const walk = async (node: FileSystemDirectoryHandle, prefix: string) => {
    for await (const [name, entry] of (node as DirLike).entries()) {
      if (opts.signal?.cancelled) throw new Error('cancelled');
      if (entry.kind === 'directory') {
        await walk(entry as FileSystemDirectoryHandle, prefix ? `${prefix}/${name}` : name);
        continue;
      }
      seen++;
      if (!name.toLowerCase().endsWith('.emk')) {
        if (seen % 80 === 0) opts.onProgress?.({ seen, found: scanned, name, phase: 'scan' });
        continue;
      }

      const relativePath = prefix ? `${prefix}/${name}` : name;
      const file = await (entry as FileLike).getFile();
      scanned++;
      opts.onProgress?.({
        seen: scanned,
        found: scanned,
        name: `อ่านชื่อ · ${name}`,
        phase: 'insert'
      });

      let title = name.replace(/\.emk$/i, '');
      let artist = '';
      let year: number | undefined;
      let decodeStatus: SongInsert['decodeStatus'] = 'pending';
      try {
        const meta = await peekEmkInfo(file);
        title = meta.title || title;
        artist = meta.artist || '';
        year = meta.year;
        decodeStatus = 'metadata-only';
      } catch {
        /* keep filename */
      }

      batch.push({
        id: uid(),
        rootId: root.id,
        relativePath,
        fileName: name,
        fileCode: name.replace(/\.emk$/i, '').trim().toUpperCase(),
        folderPath: prefix || handle.name,
        size: file.size,
        lastModified: file.lastModified,
        title,
        artist,
        year,
        decodeStatus,
        importedAt: Date.now()
      });
      if (batch.length >= 40) await flush();
      if (scanned % 8 === 0) await new Promise((r) => setTimeout(r, 0));
    }
  };

  try {
    await walk(handle, '');
    await flush();
  } catch (err) {
    if ((err as Error)?.message === 'cancelled') {
      await removePersistedRoot(root.id);
      const { deleteRoot } = await import('./sqlite');
      await deleteRoot(root.id);
    }
    throw err;
  }

  opts.onProgress?.({ seen, found: scanned, name: '', phase: 'insert' });
  return { root, added, scanned };
}

export async function addFilesToLibrary(opts?: {
  onProgress?: (p: { done: number; total: number; name: string }) => void;
}): Promise<{ added: number; roots: number }> {
  if (!supportsOpenFilePicker()) throw new Error('เบราว์เซอร์นี้ไม่รองรับการเลือกไฟล์แบบนี้ ใช้ Chrome หรือ Edge');
  const handles = await pickEmkFiles();
  if (!handles.length) return { added: 0, roots: 0 };
  let added = 0;
  let roots = 0;
  const songBatch: SongInsert[] = [];
  for (let i = 0; i < handles.length; i++) {
    const handle = handles[i];
    if (!handle.name.toLowerCase().endsWith('.emk')) continue;
    opts?.onProgress?.({ done: i + 1, total: handles.length, name: handle.name });
    const root: LibraryRoot = { id: uid(), name: handle.name, kind: 'loose', createdAt: Date.now() };
    await persistLooseFileRoot(root.id, handle);
    await insertRoot(root);
    roots++;
    const file = await handle.getFile();
    let title = handle.name.replace(/\.emk$/i, '');
    let artist = '';
    let year: number | undefined;
    let decodeStatus: SongInsert['decodeStatus'] = 'pending';
    try {
      const meta = await peekEmkInfo(file);
      title = meta.title || title;
      artist = meta.artist || '';
      year = meta.year;
      decodeStatus = 'metadata-only';
    } catch { /* filename fallback */ }
    songBatch.push({
      id: uid(),
      rootId: root.id,
      relativePath: handle.name,
      fileName: handle.name,
      fileCode: handle.name.replace(/\.emk$/i, '').trim().toUpperCase(),
      folderPath: '',
      size: file.size,
      lastModified: file.lastModified,
      title,
      artist,
      year,
      decodeStatus,
      importedAt: Date.now()
    });
    if (songBatch.length >= 40) {
      added += await insertSongsSkipExisting(songBatch.splice(0, songBatch.length));
    }
    if (i % 8 === 7) await new Promise((r) => setTimeout(r, 0));
  }
  if (songBatch.length) added += await insertSongsSkipExisting(songBatch);
  return { added, roots };
}

function enrichConcurrency(): number {
  if (typeof navigator === 'undefined') return 3;
  const cores = navigator.hardwareConcurrency || 4;
  const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
  if (mobile) return Math.min(2, Math.max(1, Math.floor(cores / 2)));
  return Math.min(4, Math.max(2, Math.floor(cores / 2)));
}

/** Fill title/artist for songs that were imported as filenames only (e.g. older scans). */
export async function enrichPendingTitles(opts: {
  signal?: { cancelled: boolean };
  onProgress?: (p: { done: number; name: string }) => void;
  limit?: number;
  concurrency?: number;
}): Promise<number> {
  const batch = await listSongsNeedingTitlePeek(opts.limit ?? 60);
  if (!batch.length) return 0;
  const workers = Math.max(1, opts.concurrency ?? enrichConcurrency());
  let cursor = 0;
  let done = 0;

  const runOne = async () => {
    while (cursor < batch.length) {
      if (opts.signal?.cancelled) return;
      const song = batch[cursor++];
      opts.onProgress?.({ done, name: song.fileName });
      try {
        const file = await resolveSongFile(song.rootId, song.relativePath);
        const meta = await peekEmkInfo(file);
        if (!song.titleManual) {
          await updateSong(song.id, {
            title: meta.title || song.title,
            artist: meta.artist || song.artist,
            year: meta.year ?? song.year,
            decodeStatus: 'metadata-only'
          });
        } else {
          await updateSong(song.id, { decodeStatus: 'metadata-only' });
        }
        done++;
      } catch {
        // Mark done so a bad file does not block the pending queue forever.
        try {
          await updateSong(song.id, { decodeStatus: 'metadata-only' });
        } catch { /* ignore */ }
      }
      // Let the UI paint between heavy EMK decodes (especially on mobile).
      await new Promise((r) => setTimeout(r, 0));
    }
  };

  await Promise.all(Array.from({ length: Math.min(workers, batch.length) }, () => runOne()));
  return done;
}

/** Apply decode metadata without overwriting user-edited fields. */
export async function applyDecodeToSong(existing: SongRecord, decoded: SongRecord): Promise<SongRecord> {
  const next: SongRecord = {
    ...existing,
    tempo: decoded.tempo,
    ppq: decoded.ppq,
    duration: decoded.duration,
    trackCount: decoded.trackCount,
    channels: decoded.channels,
    checksum: decoded.checksum || existing.checksum,
    tempoMap: decoded.tempoMap,
    lyricsText: decoded.lyricsText,
    lyricEvents: decoded.lyricEvents,
    lyricLines: decoded.lyricLines,
    lyricWarnings: decoded.lyricWarnings,
    lyricSyncVersion: decoded.lyricSyncVersion,
    isZxioFormat: decoded.isZxioFormat,
    decodeStatus: decoded.decodeStatus,
    decodeMessage: decoded.decodeMessage,
    decodedAt: Date.now(),
    size: decoded.size || existing.size,
    fileCode: decoded.fileCode || existing.fileCode,
    title: existing.titleManual ? existing.title : (decoded.title || existing.title),
    artist: existing.artistManual ? existing.artist : (decoded.artist || existing.artist),
    year: decoded.year ?? existing.year,
    key: existing.keyManual ? existing.key : (decoded.key || existing.key)
  };
  await updateSong(existing.id, next);
  return next;
}

export async function editSongDetails(
  id: string,
  patch: { title?: string; artist?: string; key?: string }
) {
  const flags: Partial<SongRecord> = { ...patch };
  if (patch.title !== undefined) flags.titleManual = true;
  if (patch.artist !== undefined) flags.artistManual = true;
  if (patch.key !== undefined) flags.keyManual = true;
  await updateSong(id, flags);
}

export async function removeSongFromLibrary(id: string, opts?: { deleteFile?: boolean }) {
  const song = await getSong(id);
  if (!song) return;
  if (opts?.deleteFile) {
    const { deleteSongFile } = await import('./fsAccess');
    await deleteSongFile(song.rootId, song.relativePath);
  }
  await deleteSong(id);
}

export async function wipeLibrary() {
  const roots = await listRoots();
  await clearAllLibrary();
  for (const r of roots) await deleteRootHandle(r.id);
}

export async function reloadSong(id: string) {
  return getSong(id);
}

/** Export one song as .emkpack (EMK bytes + prefs). */
export async function exportSongPack(songId: string): Promise<{ saved: boolean; name: string }> {
  const song = await getSong(songId);
  if (!song) throw new Error('ไม่พบเพลงในคลัง');
  const file = await resolveSongFile(song.rootId, song.relativePath);
  const [chords, tracks, groups] = await Promise.all([
    listChords(songId),
    listTracks(songId),
    listGroups(songId)
  ]);
  const pack = buildSongPack({
    emkBytes: new Uint8Array(await file.arrayBuffer()),
    fileName: song.fileName,
    title: song.title,
    artist: song.artist,
    key: song.key,
    keyShift: song.keyShift ?? 0,
    tempoPercent: song.tempoPercent ?? 100,
    capo: song.capo ?? 0,
    titleManual: song.titleManual,
    artistManual: song.artistManual,
    keyManual: song.keyManual,
    chords,
    tracks,
    groups
  });
  const saved = await saveBytesWithPicker(pack.bytes, pack.suggestedName);
  return { saved, name: pack.suggestedName };
}

async function resolveWritableDirectoryRoot(preferredRootId?: string): Promise<{ rootId: string; handle: FileSystemDirectoryHandle }> {
  if (preferredRootId) {
    const handle = await getDirectoryRootHandle(preferredRootId);
    if (handle) return { rootId: preferredRootId, handle };
  }
  const roots = await listRoots();
  for (const r of roots) {
    if (r.kind !== 'directory') continue;
    try {
      const handle = await getDirectoryRootHandle(r.id);
      if (handle) return { rootId: r.id, handle };
    } catch {
      /* try next */
    }
  }
  if (!supportsDirectoryPicker()) {
    throw new Error('ต้องผูกโฟลเดอร์คลังก่อน (Chrome / Edge) เพื่อแตกไฟล์ .emk ลงเครื่อง');
  }
  const picked = await pickDirectory('readwrite');
  if (!picked) throw new Error('cancelled');
  const root: LibraryRoot = { id: uid(), name: picked.name, kind: 'directory', createdAt: Date.now() };
  await persistDirectoryRoot(root.id, picked);
  await insertRoot(root);
  return { rootId: root.id, handle: picked };
}

/** Import .emkpack files: write .emk under Imports/, then apply prefs into SQLite. */
export async function importSongPacks(opts?: {
  preferredRootId?: string;
  onProgress?: (p: { done: number; total: number; name: string }) => void;
}): Promise<{ added: number; skipped: number }> {
  if (!supportsOpenFilePicker()) throw new Error('เบราว์เซอร์นี้ไม่รองรับการเลือกไฟล์แบบนี้ ใช้ Chrome หรือ Edge');
  const files = await pickSongPackFiles();
  if (!files.length) return { added: 0, skipped: 0 };

  const dest = await resolveWritableDirectoryRoot(opts?.preferredRootId);
  let added = 0;
  let skipped = 0;

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    opts?.onProgress?.({ done: i, total: files.length, name: file.name });
    try {
      const parsed = parseSongPack(await file.arrayBuffer());
      const written = await writeEmkUnderImports(dest.handle, parsed.emkFileName, parsed.emkBytes);

      let title = parsed.prefs.title || parsed.manifest.title || written.fileName.replace(/\.emk$/i, '');
      let artist = parsed.prefs.artist || parsed.manifest.artist || '';
      let decodeStatus: SongRecord['decodeStatus'] = 'pending';
      try {
        const emkFile = await fileFromDirectory(dest.handle, written.relativePath);
        const meta = await peekEmkInfo(emkFile);
        if (!parsed.prefs.titleManual) title = meta.title || title;
        if (!parsed.prefs.artistManual) artist = meta.artist || artist;
        decodeStatus = 'metadata-only';
      } catch { /* keep pack/filename fallback */ }

      const songId = uid();
      const inserted = await insertSongsSkipExisting([{
        id: songId,
        rootId: dest.rootId,
        relativePath: written.relativePath,
        fileName: written.fileName,
        fileCode: written.fileName.replace(/\.emk$/i, '').trim().toUpperCase(),
        folderPath: 'Imports',
        size: written.size,
        lastModified: written.lastModified,
        title,
        artist,
        decodeStatus,
        importedAt: Date.now()
      }]);
      if (!inserted) {
        skipped++;
        continue;
      }

      const metaPatch: Partial<SongRecord> = {
        keyShift: parsed.prefs.keyShift,
        tempoPercent: parsed.prefs.tempoPercent,
        capo: parsed.prefs.capo ?? 0,
        title: parsed.prefs.titleManual && parsed.prefs.title ? parsed.prefs.title : title,
        artist: parsed.prefs.artistManual && parsed.prefs.artist != null ? parsed.prefs.artist : artist
      };
      if (parsed.prefs.titleManual) metaPatch.titleManual = true;
      if (parsed.prefs.artistManual) metaPatch.artistManual = true;
      if (parsed.prefs.keyManual && parsed.prefs.key) {
        metaPatch.key = parsed.prefs.key;
        metaPatch.keyManual = true;
      }
      await updateSong(songId, metaPatch);

      const rows = prefsToDbRows(songId, parsed.prefs);
      if (rows.chords.length) await replaceChords(songId, rows.chords);
      if (rows.tracks.length) await replaceTracks(songId, rows.tracks);
      if (rows.groups.length) await replaceGroups(songId, rows.groups);
      added++;
    } catch (err) {
      if (err instanceof Error && err.message === 'cancelled') throw err;
      skipped++;
    }
  }
  return { added, skipped };
}
