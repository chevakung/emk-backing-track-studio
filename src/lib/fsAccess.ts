import { deleteRootHandle, getRootHandle, saveRootHandle } from './db';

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
  requestPermission?(opts: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
  queryPermission?(opts: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
};

type FileHandle = FileSystemFileHandle & {
  getFile(): Promise<File>;
  requestPermission?(opts: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
  queryPermission?(opts: { mode: 'read' | 'readwrite' }): Promise<PermissionState>;
};

async function ensurePermission(handle: FileSystemHandle, mode: 'read' | 'readwrite' = 'read'): Promise<boolean> {
  const h = handle as DirHandle;
  if (h.queryPermission) {
    const q = await h.queryPermission({ mode });
    if (q === 'granted') return true;
  }
  if (h.requestPermission) {
    const r = await h.requestPermission({ mode });
    return r === 'granted';
  }
  return true;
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
}

export async function persistLooseFileRoot(rootId: string, handle: FileSystemFileHandle) {
  await saveRootHandle(rootId, 'loose', handle);
}

export async function removePersistedRoot(rootId: string) {
  await deleteRootHandle(rootId);
}

/** Open a file under a directory handle by relative path (e.g. "sub/a.emk"). */
export async function fileFromDirectory(dir: FileSystemDirectoryHandle, relativePath: string): Promise<File> {
  const parts = relativePath.split('/').filter(Boolean);
  let cur = dir as DirHandle;
  try {
    for (let i = 0; i < parts.length - 1; i++) {
      cur = (await cur.getDirectoryHandle(parts[i])) as DirHandle;
    }
    return (await cur.getFileHandle(parts[parts.length - 1])).getFile();
  } catch (err) {
    const name = (err as DOMException)?.name;
    if (name === 'NotFoundError' || name === 'TypeMismatchError') {
      throw new Error(`MISSING_PATH:${relativePath}`);
    }
    throw err;
  }
}

/** Open the song file from a persisted root handle. May prompt for permission. */
export async function resolveSongFile(rootId: string, relativePath: string): Promise<File> {
  const row = await getRootHandle(rootId);
  if (!row) throw new Error('MISSING_ROOT');
  if (!(await ensurePermission(row.handle))) throw new Error('ยังไม่ได้อนุญาตให้อ่านโฟลเดอร์นี้ — กดอนุญาตแล้วลองอีกครั้ง');

  if (row.kind === 'loose') {
    try {
      return await (row.handle as FileHandle).getFile();
    } catch {
      throw new Error(`MISSING_PATH:${relativePath}`);
    }
  }

  return fileFromDirectory(row.handle as FileSystemDirectoryHandle, relativePath);
}

export async function getDirectoryRootHandle(rootId: string): Promise<FileSystemDirectoryHandle | null> {
  const row = await getRootHandle(rootId);
  if (!row || row.kind !== 'directory') return null;
  if (!(await ensurePermission(row.handle, 'readwrite'))) {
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
  if (!(await ensurePermission(rootDir, 'readwrite'))) {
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
