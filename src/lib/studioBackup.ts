import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { clearRootSession, persistDirectoryRoot, pickDirectory, pickStudioBackupFile, saveBytesWithPicker } from './fsAccess';
import { loadRecommendProfile, restoreRecommendProfile, type RecommendProfile } from './recommend';
import { applyTheme, loadTheme, type AppTheme } from './theme';
import { countSongs, exportLibraryDbBytes, listRoots, replaceLibraryFromBytes } from './sqlite';
import type { LibraryRoot } from '../types';

export const STUDIO_BACKUP_EXT = '.emkstudio';
export const STUDIO_BACKUP_VERSION = 1;

const LIVE_MUTE_KEY = 'emk-live-mute-v1';

type RootManifest = { id: string; name: string; kind: LibraryRoot['kind']; songCount: number };

export type StudioBackupManifest = {
  version: number;
  exportedAt: number;
  songCount: number;
  roots: RootManifest[];
};

export type RestoreResult = {
  rootsRebound: number;
  rootsFailed: string[];
  theme: AppTheme;
};

function readLiveMute(): unknown {
  try {
    const raw = localStorage.getItem(LIVE_MUTE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeLiveMute(value: unknown) {
  if (value == null) return;
  try {
    localStorage.setItem(LIVE_MUTE_KEY, JSON.stringify(value));
  } catch { /* ignore */ }
}

/** Build and download a full-studio settings backup (no EMK audio files). */
export async function exportStudioBackup(): Promise<boolean> {
  const dbBytes = await exportLibraryDbBytes();
  const roots = await listRoots();
  const songCount = await countSongs();

  const manifest: StudioBackupManifest = {
    version: STUDIO_BACKUP_VERSION,
    exportedAt: Date.now(),
    songCount,
    roots: roots.map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind,
      songCount
    }))
  };

  const files: Record<string, Uint8Array> = {
    'manifest.json': strToU8(JSON.stringify(manifest, null, 2)),
    'library-meta.sqlite3': dbBytes,
    'recommend-profile.json': strToU8(JSON.stringify(loadRecommendProfile())),
    'theme.json': strToU8(JSON.stringify({ theme: loadTheme() })),
    'live-mute.json': strToU8(JSON.stringify(readLiveMute() ?? {}))
  };

  const zipped = zipSync(files, { level: 6 });
  const stamp = new Date().toISOString().slice(0, 10);
  return saveBytesWithPicker(zipped, `emk-studio-backup-${stamp}${STUDIO_BACKUP_EXT}`, {
    description: 'EMK Studio Backup',
    extensions: [STUDIO_BACKUP_EXT]
  });
}

/**
 * Import a backup file, restore OPFS DB + prefs, then re-bind each directory root
 * by asking the user to pick the same EMK folder tree (no rescan).
 */
export async function importStudioBackup(opts?: {
  onRootPrompt?: (root: RootManifest, index: number, total: number) => void;
}): Promise<RestoreResult> {
  const file = await pickStudioBackupFile();
  if (!file) throw new Error('cancelled');
  const raw = new Uint8Array(await file.arrayBuffer());
  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(raw);
  } catch {
    throw new Error('ไฟล์สำรองเสียหรือไม่ใช่ .emkstudio');
  }

  const dbPart = unzipped['library-meta.sqlite3'];
  if (!dbPart?.byteLength) throw new Error('ไฟล์สำรองไม่มีฐานข้อมูลคลัง');

  const manifest = JSON.parse(strFromU8(unzipped['manifest.json'] ?? strToU8('{}'))) as StudioBackupManifest;
  if (manifest.version && manifest.version > STUDIO_BACKUP_VERSION) {
    throw new Error('ไฟล์สำรองใหม่กว่าแอปนี้ — อัปเดตแอปแล้วลองอีกครั้ง');
  }

  await replaceLibraryFromBytes(dbPart);
  clearRootSession();

  if (unzipped['recommend-profile.json']) {
    try {
      restoreRecommendProfile(JSON.parse(strFromU8(unzipped['recommend-profile.json'])) as RecommendProfile);
    } catch { /* ignore bad profile */ }
  }
  if (unzipped['live-mute.json']) {
    try {
      writeLiveMute(JSON.parse(strFromU8(unzipped['live-mute.json'])));
    } catch { /* ignore */ }
  }

  let theme: AppTheme = loadTheme();
  if (unzipped['theme.json']) {
    try {
      const t = JSON.parse(strFromU8(unzipped['theme.json'])) as { theme?: AppTheme };
      if (t.theme === 'light' || t.theme === 'dark') {
        theme = t.theme;
        applyTheme(theme);
      }
    } catch { /* ignore */ }
  }

  const roots = manifest.roots?.length ? manifest.roots : (await listRoots()).map((r) => ({
    id: r.id, name: r.name, kind: r.kind, songCount: 0
  }));

  let rootsRebound = 0;
  const rootsFailed: string[] = [];
  const dirRoots = roots.filter((r) => r.kind === 'directory');
  for (let i = 0; i < dirRoots.length; i++) {
    const root = dirRoots[i];
    opts?.onRootPrompt?.(root, i, dirRoots.length);
    const handle = await pickDirectory('read');
    if (!handle) {
      rootsFailed.push(root.name);
      continue;
    }
    await persistDirectoryRoot(root.id, handle);
    rootsRebound++;
  }

  for (const root of roots.filter((r) => r.kind === 'loose')) {
    rootsFailed.push(`${root.name} (ไฟล์เดี่ยว/.emkpack — ต้องเลือกไฟล์ใหม่ถ้าหาย)`);
  }

  return { rootsRebound, rootsFailed, theme };
}

/**
 * Re-point existing directory roots to a moved EMK folder tree.
 * Does not scan or insert songs — relative paths / file codes must stay the same.
 */
export async function rebindLibraryFolders(opts?: {
  onRootPrompt?: (root: RootManifest, index: number, total: number) => void;
}): Promise<{ rootsRebound: number; rootsFailed: string[] }> {
  const roots = (await listRoots()).filter((r) => r.kind === 'directory');
  if (!roots.length) throw new Error('ยังไม่มีโฟลเดอร์คลังที่ผูกไว้');

  let rootsRebound = 0;
  const rootsFailed: string[] = [];
  for (let i = 0; i < roots.length; i++) {
    const root = roots[i];
    opts?.onRootPrompt?.(
      { id: root.id, name: root.name, kind: root.kind, songCount: 0 },
      i,
      roots.length
    );
    const handle = await pickDirectory('read');
    if (!handle) {
      rootsFailed.push(root.name);
      continue;
    }
    await persistDirectoryRoot(root.id, handle);
    rootsRebound++;
  }
  return { rootsRebound, rootsFailed };
}
