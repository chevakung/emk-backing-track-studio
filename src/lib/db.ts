import Dexie, { type Table } from 'dexie';

/** Persisted File System Access handles (structured-clone only works in IndexedDB). */
export interface RootHandleRow {
  id: string;
  kind: 'directory' | 'loose';
  handle: FileSystemHandle;
}

export interface SoundFontAsset {
  id: string;
  name: string;
  data: ArrayBuffer;
  size: number;
  importedAt: number;
}

/**
 * IndexedDB is only for SoundFont + FS handles. Song metadata lives in SQLite (OPFS).
 * Version 3 clears the old blob-heavy song tables from earlier app versions.
 */
class StudioDatabase extends Dexie {
  rootHandles!: Table<RootHandleRow, string>;
  assets!: Table<SoundFontAsset, string>;

  constructor() {
    super('emk-backing-track-studio');
    this.version(1).stores({
      songs: 'id, fileCode, title, artist, key, tempo, checksum, importedAt',
      chords: 'id, songId, [songId+tick]',
      tracks: 'id, songId, trackIndex',
      groups: 'id, songId, name'
    });
    this.version(2).stores({
      songs: 'id, fileCode, title, artist, key, tempo, checksum, importedAt',
      chords: 'id, songId, [songId+tick]',
      tracks: 'id, songId, trackIndex',
      groups: 'id, songId, name',
      assets: 'id, name, importedAt'
    });
    this.version(3).stores({
      songs: null,
      chords: null,
      tracks: null,
      groups: null,
      assets: 'id, name, importedAt',
      rootHandles: 'id, kind'
    });
  }
}

export const db = new StudioDatabase();
export const SOUND_FONT_ASSET_ID = 'active-soundfont';

export async function saveSoundFont(name: string, data: ArrayBuffer): Promise<void> {
  await db.assets.put({
    id: SOUND_FONT_ASSET_ID,
    name,
    data: data.slice(0),
    size: data.byteLength,
    importedAt: Date.now()
  });
}

export async function loadSoundFont(): Promise<SoundFontAsset | undefined> {
  return db.assets.get(SOUND_FONT_ASSET_ID);
}

export async function saveRootHandle(id: string, kind: 'directory' | 'loose', handle: FileSystemHandle) {
  await db.rootHandles.put({ id, kind, handle });
}

export async function getRootHandle(id: string): Promise<RootHandleRow | undefined> {
  return db.rootHandles.get(id);
}

export async function listRootHandles(): Promise<RootHandleRow[]> {
  return db.rootHandles.toArray();
}

export async function deleteRootHandle(id: string) {
  await db.rootHandles.delete(id);
}
