import { deleteRootHandle, getRootHandle, saveRootHandle, type RootHandleRow } from './db';

// IndexedDB returns a structured clone. Keep the exact handle the user granted,
// including across concurrent queue, export and metadata reads in this tab.
const roots = new Map<string, Promise<RootHandleRow | undefined>>();
const requests = new WeakMap<FileSystemHandle, Promise<boolean>>();
const declined = new WeakSet<FileSystemHandle>();
const folders = new Map<string, Map<string, File>>();

function loadRoot(id: string) {
  let pending = roots.get(id);
  if (!pending) {
    pending = Promise.resolve(getRootHandle(id));
    roots.set(id, pending);
    const forget = () => { if (roots.get(id) === pending) roots.delete(id); };
    void pending.then(row => { if (!row) forget(); }, forget);
  }
  return pending;
}

export function clearRootSession() {
  roots.clear();
  folders.clear();
}

export interface SessionFolder { name: string; files: Map<string, File> }

/** Only File references from the user's folder input. Never store the contents. */
export function sessionFolder(selection: ArrayLike<File>): SessionFolder {
  const files = new Map<string, File>();
  let name = '';
  for (let i = 0; i < selection.length; i++) {
    const file = selection[i];
    if (!/\.emk$/i.test(file.name)) continue;
    const [root, ...parts] = file.webkitRelativePath.split('/');
    const path = parts.join('/');
    if (!root || !path || (name && root !== name) || files.has(path) ||
        parts.some(s => !s || s === '.' || s === '..')) throw new Error('กรุณาเลือกโฟลเดอร์ EMK เดียว');
    name = root;
    files.set(path, file);
  }
  if (!files.size) throw new Error('ไม่พบไฟล์ EMK ในโฟลเดอร์');
  return { name, files };
}

export function useSessionFolder(id: string, folder: SessionFolder, expectedPath?: string) {
  if (expectedPath && !folder.files.has(expectedPath)) throw new Error('ไม่พบเพลงที่เลือก กรุณาเลือกโฟลเดอร์เดิม');
  roots.delete(id);
  folders.set(id, folder.files);
}

export type FsProgress = { seen: number; found: number; name: string };

export function supportsDirectoryPicker(): boolean {
  return typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
}

export function supportsOpenFilePicker(): boolean {
  return typeof (window as unknown as { showOpenFilePicker?: unknown }).showOpenFilePicker === 'function';
}

type DirHandle = FileSystemDirectoryHandle & {
  entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
  getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<FileSystemDirectoryHandle>;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<FileSystemFileHandle>;
  removeEntry(name: string, opts?: { recursive?: boolean }): Promise<void>;
  requestPermission?(opts: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
  queryPermission?(opts: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
};

type FileHandle = FileSystemFileHandle & {
  getFile(): Promise<File>;
  remove?: () => Promise<void>;
  requestPermission?(opts: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
  queryPermission?(opts: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
};

// Only explicit write operations (delete, unpack) use this path.
async function ensureWrite(handle: FileSystemHandle) {
  const h = handle as DirHandle;
  const options = { mode: 'readwrite' as const };
  try {
    const state = await h.queryPermission?.(options);
    if (state === 'granted') return true;
    if (state === 'denied' || navigator.userActivation?.isActive === false) return false;
    return h.requestPermission ? await h.requestPermission(options) === 'granted' : !h.queryPermission;
  } catch { return false; }
}

export function isAccessError(err: unknown) {
  const e = err as Error;
  return ['NotAllowedError', 'SecurityError'].includes(e?.name) ||
    ['MISSING_ROOT', 'READ_PROMPT', 'READ_DENIED', 'READ_RESELECT'].includes(e?.message);
}

async function readState(h: DirHandle): Promise<PermissionState | undefined> {
  try {
    return await h.queryPermission?.({ mode: 'read' });
  } catch {
    throw new Error('READ_RESELECT');
  }
}

/** Called only by the reconnect button. Never request from a read or a page effect. */
export async function reconnectRoot(id: string): Promise<boolean> {
  if (navigator.userActivation?.isActive === false) return false;
  const pending = loadRoot(id);
  const row = await pending;
  if (!row || roots.get(id) !== pending) return false;
  const h = row.handle as DirHandle;
  let task = requests.get(h);
  if (!task) {
    task = (async () => {
      const state = await readState(h);
      if (roots.get(id) !== pending) return false;
      if (state === 'granted') return true;
      if (state !== 'prompt' || !h.requestPermission || declined.has(h)) return false;
      try {
        if (await h.requestPermission({ mode: 'read' }) === 'granted') return true;
      } catch { /* requires a fresh picker on some browsers */ }
      declined.add(h);
      return false;
    })();
    requests.set(h, task);
  }
  try {
    return await task && roots.get(id) === pending;
  } finally {
    if (requests.get(h) === task) requests.delete(h);
  }
}

export async function pickDirectory(mode: 'read' | 'readwrite' = 'read'): Promise<FileSystemDirectoryHandle | null> {
  const show = (window as unknown as { showDirectoryPicker: (o?: object) => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
  try {
    return await show({ mode });
  } catch (err) {
    if ((err as DOMException)?.name === 'AbortError') return null;
    throw err;
  }
}

export async function pickEmkFiles(): Promise<FileSystemFileHandle[]> {
  const show = (window as unknown as {
    showOpenFilePicker: (o?: object) => Promise<FileSystemFileHandle[]>;
  }).showOpenFilePicker;
  try {
    return await show({
      multiple: true,
      excludeAcceptAllOption: false,
      types: [{ description: 'EMK', accept: { 'application/octet-stream': ['.emk'] } }]
    });
  } catch (err) {
    if ((err as DOMException)?.name === 'AbortError') return [];
    throw err;
  }
}

export async function pickSongPackFiles(): Promise<File[]> {
  const show = (window as unknown as {
    showOpenFilePicker: (o?: object) => Promise<FileSystemFileHandle[]>;
  }).showOpenFilePicker;
  try {
    const handles = await show({
      multiple: true,
      excludeAcceptAllOption: false,
      types: [{ description: 'EMK Pack', accept: { 'application/zip': ['.emkpack'], 'application/octet-stream': ['.emkpack'] } }]
    });
    const files: File[] = [];
    for (const h of handles) {
      if (!h.name.toLowerCase().endsWith('.emkpack')) continue;
      files.push(await h.getFile());
    }
    return files;
  } catch (err) {
    if ((err as DOMException)?.name === 'AbortError') return [];
    throw err;
  }
}

export async function saveBytesWithPicker(
  bytes: Uint8Array,
  suggestedName: string,
  opts?: { description?: string; extensions?: string[] }
): Promise<boolean> {
  const exts = opts?.extensions ?? ['.emkpack'];
  const description = opts?.description ?? 'EMK Pack';
  const accept: Record<string, string[]> = { 'application/zip': exts, 'application/octet-stream': exts };
  const show = (window as unknown as {
    showSaveFilePicker?: (o?: object) => Promise<FileSystemFileHandle>;
  }).showSaveFilePicker;
  if (typeof show === 'function') {
    try {
      const handle = await show({
        suggestedName,
        types: [{ description, accept }]
      });
      const writable = await handle.createWritable();
      await writable.write(bytes);
      await writable.close();
      return true;
    } catch (err) {
      if ((err as DOMException)?.name === 'AbortError') return false;
      throw err;
    }
  }
  // Fallback download for browsers without save picker.
  const blob = new Blob([bytes], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = suggestedName;
  a.click();
  URL.revokeObjectURL(url);
  return true;
}

/** Pick one studio backup (.emkstudio) file. */
export async function pickStudioBackupFile(): Promise<File | null> {
  const show = (window as unknown as {
    showOpenFilePicker: (o?: object) => Promise<FileSystemFileHandle[]>;
  }).showOpenFilePicker;
  try {
    const handles = await show({
      multiple: false,
      excludeAcceptAllOption: false,
      types: [{
        description: 'EMK Studio Backup',
        accept: { 'application/zip': ['.emkstudio'], 'application/octet-stream': ['.emkstudio'] }
      }]
    });
    const h = handles[0];
    if (!h) return null;
    return h.getFile();
  } catch (err) {
    if ((err as DOMException)?.name === 'AbortError') return null;
    throw err;
  }
}

export interface ScannedEmk {
  relativePath: string;
  fileName: string;
  size: number;
  lastModified: number;
}

/** Walk a directory for .emk files; calls onProgress periodically. */
export async function scanDirectoryForEmk(
  dir: FileSystemDirectoryHandle,
  opts: { signal?: { cancelled: boolean }; onProgress?: (p: FsProgress) => void }
): Promise<ScannedEmk[]> {
  const out: ScannedEmk[] = [];
  let seen = 0;
  const walk = async (node: FileSystemDirectoryHandle, prefix: string) => {
    const d = node as DirHandle;
    for await (const [name, handle] of d.entries()) {
      if (opts.signal?.cancelled) return;
      if (handle.kind === 'directory') {
        await walk(handle as FileSystemDirectoryHandle, prefix ? `${prefix}/${name}` : name);
        continue;
      }
      seen++;
      if (name.toLowerCase().endsWith('.emk')) {
        const file = await (handle as FileHandle).getFile();
        out.push({
          relativePath: prefix ? `${prefix}/${name}` : name,
          fileName: name,
          size: file.size,
          lastModified: file.lastModified
        });
      }
      if (seen % 100 === 0) opts.onProgress?.({ seen, found: out.length, name });
    }
  };
  await walk(dir, '');
  opts.onProgress?.({ seen, found: out.length, name: '' });
  return out;
}

export async function persistDirectoryRoot(rootId: string, handle: FileSystemDirectoryHandle) {
  await saveRootHandle(rootId, 'directory', handle);
  folders.delete(rootId);
  roots.set(rootId, Promise.resolve({ id: rootId, kind: 'directory', handle }));
}

export async function persistLooseFileRoot(rootId: string, handle: FileSystemFileHandle) {
  await saveRootHandle(rootId, 'loose', handle);
  folders.delete(rootId);
  roots.set(rootId, Promise.resolve({ id: rootId, kind: 'loose', handle }));
}

export async function removePersistedRoot(rootId: string) {
  await deleteRootHandle(rootId);
  roots.delete(rootId);
  folders.delete(rootId);
}

/** Delete the .emk on disk (needs write permission). Library row is separate. */
export async function deleteSongFile(rootId: string, relativePath: string): Promise<void> {
  if (folders.has(rootId)) throw new Error('โฟลเดอร์ชั่วคราวใช้สำหรับอ่านเท่านั้น');
  const row = await loadRoot(rootId);
  if (!row) throw new Error('MISSING_ROOT');
  if (!(await ensureWrite(row.handle))) {
    throw new Error('ต้องอนุญาตเขียนโฟลเดอร์เพื่อลบไฟล์จริง');
  }

  if (row.kind === 'loose') {
    const h = row.handle as FileHandle;
    if (typeof h.remove !== 'function') {
      throw new Error('เบราว์เซอร์นี้ลบไฟล์เดี่ยวไม่ได้ — ใช้การนำเข้าโฟลเดอร์ หรือลบเฉพาะจากคลัง');
    }
    try {
      await h.remove();
    } catch (err) {
      const name = (err as DOMException)?.name;
      if (name === 'NotFoundError') {
        await removePersistedRoot(rootId);
        return;
      }
      throw err;
    }
    await removePersistedRoot(rootId);
    return;
  }

  const parts = relativePath.split('/').filter(Boolean);
  if (!parts.length) throw new Error('ไม่พบพาธไฟล์');
  let cur = row.handle as DirHandle;
  try {
    for (let i = 0; i < parts.length - 1; i++) {
      cur = (await cur.getDirectoryHandle(parts[i])) as DirHandle;
    }
    await cur.removeEntry(parts[parts.length - 1]);
  } catch (err) {
    const name = (err as DOMException)?.name;
    if (name === 'NotFoundError') return;
    if (name === 'NotAllowedError') throw new Error('ต้องอนุญาตเขียนโฟลเดอร์เพื่อลบไฟล์จริง');
    throw err;
  }
}

/** Open a file under a directory handle by relative path (e.g. "sub/a.emk"). */
export async function fileFromDirectory(dir: FileSystemDirectoryHandle, relativePath: string): Promise<File> {
  const parts = relativePath.split('/').filter(Boolean);
  let cur = dir as DirHandle;
  try {
    for (let i = 0; i < parts.length - 1; i++) {
      cur = (await cur.getDirectoryHandle(parts[i])) as DirHandle;
    }
    return await (await cur.getFileHandle(parts[parts.length - 1])).getFile();
  } catch (err) {
    const name = (err as DOMException)?.name;
    if (name === 'NotFoundError' || name === 'TypeMismatchError') {
      throw new Error(`MISSING_PATH:${relativePath}`);
    }
    throw err;
  }
}

/** Read without prompting, including when invoked by queue advance or a worker. */
export async function resolveSongFile(rootId: string, relativePath: string): Promise<File> {
  const files = folders.get(rootId);
  if (files) {
    const file = files.get(relativePath);
    if (!file) throw new Error(`MISSING_PATH:${relativePath}`);
    return file;
  }
  const pending = loadRoot(rootId);
  const row = await pending;
  if (!row) throw new Error('MISSING_ROOT');
  const h = row.handle as DirHandle;
  const state = await readState(h);
  if (roots.get(rootId) !== pending) throw new Error('READ_RESELECT');
  if (state === 'granted') declined.delete(h);
  else if (state === 'denied' || declined.has(h)) throw new Error('READ_DENIED');
  else if (state === 'prompt') throw new Error(h.requestPermission ? 'READ_PROMPT' : 'READ_RESELECT');
  // When permission queries aren't implemented, try only the ordinary read.
  try {
    const file = row.kind === 'loose' ? await (row.handle as FileHandle).getFile() :
      await fileFromDirectory(h, relativePath);
    if (roots.get(rootId) !== pending) throw new Error('READ_RESELECT');
    return file;
  } catch (err) {
    if (isAccessError(err)) throw new Error('READ_RESELECT');
    if ((err as Error)?.name === 'NotFoundError') throw new Error(`MISSING_PATH:${relativePath}`);
    throw err;
  }
}

/** Validate the selected song before replacing a binding. Never rescan the library. */
export async function repickRoot(id: string, kind: 'directory' | 'loose', path: string) {
  if (kind === 'directory') {
    const dir = await pickDirectory('read');
    if (!dir) return false;
    await fileFromDirectory(dir, path);
    await persistDirectoryRoot(id, dir);
  } else {
    const selected = await pickEmkFiles();
    if (!selected.length) return false;
    if (selected.length !== 1 || selected[0].name !== path) throw new Error('กรุณาเลือกไฟล์เดิม');
    await persistLooseFileRoot(id, selected[0]);
  }
  return true;
}

export async function getDirectoryRootHandle(rootId: string): Promise<FileSystemDirectoryHandle | null> {
  if (folders.has(rootId)) throw new Error('โฟลเดอร์ชั่วคราวใช้สำหรับอ่านเท่านั้น');
  const row = await loadRoot(rootId);
  if (!row || row.kind !== 'directory') return null;
  if (!(await ensureWrite(row.handle))) {
    throw new Error('ต้องอนุญาตเขียนโฟลเดอร์เพื่อนำเข้าแพ็ก');
  }
  return row.handle as FileSystemDirectoryHandle;
}

/** Unique file name under dir (adds -2, -3… if taken). */
async function uniqueFileName(dir: DirHandle, fileName: string): Promise<string> {
  const dot = fileName.toLowerCase().lastIndexOf('.emk');
  const stem = dot > 0 ? fileName.slice(0, fileName.length - 4) : fileName;
  const ext = '.emk';
  for (let n = 0; n < 200; n++) {
    const candidate = n === 0 ? `${stem}${ext}` : `${stem}-${n + 1}${ext}`;
    try {
      await dir.getFileHandle(candidate);
    } catch {
      return candidate;
    }
  }
  return `${stem}-${Date.now()}${ext}`;
}

/**
 * Write bytes under root/Imports/<fileName>.emk (creates Imports/).
 * Returns relative path from the library root.
 */
export async function writeEmkUnderImports(
  rootDir: FileSystemDirectoryHandle,
  fileName: string,
  bytes: Uint8Array
): Promise<{ relativePath: string; fileName: string; size: number; lastModified: number }> {
  if (!(await ensureWrite(rootDir))) {
    throw new Error('ต้องอนุญาตเขียนโฟลเดอร์เพื่อนำเข้าแพ็ก');
  }
  const root = rootDir as DirHandle;
  const importsDir = (await root.getDirectoryHandle('Imports', { create: true })) as DirHandle;
  const unique = await uniqueFileName(importsDir, fileName);
  const fileHandle = await importsDir.getFileHandle(unique, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(bytes);
  await writable.close();
  const written = await fileHandle.getFile();
  return {
    relativePath: `Imports/${unique}`,
    fileName: unique,
    size: written.size,
    lastModified: written.lastModified
  };
}
