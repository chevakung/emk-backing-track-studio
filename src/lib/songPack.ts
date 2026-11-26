import { strToU8, strFromU8, zipSync, unzipSync } from 'fflate';
import type { ChordRecord, GroupMix, TrackMix } from '../types';

export const PACK_EXT = '.emkpack';
export const PACK_VERSION = 1;
const MANIFEST_NAME = 'manifest.json';
const PREFS_NAME = 'prefs.json';
const EMK_NAME = 'song.emk';

export interface SongPackTrack {
  trackIndex: number;
  name: string;
  channels: number[];
  drumCategory?: string;
  sourceTrackIndexes?: number[];
  family: string;
  muted: boolean;
  solo: boolean;
  volume: number;
  baseVolume?: number;
}

export interface SongPackGroup {
  name: string;
  volume: number;
  baseVolume?: number;
  muted: boolean;
  solo: boolean;
}

export interface SongPackChord {
  tick: number;
  symbol: string;
  source: ChordRecord['source'];
  confidence?: number;
  version?: number;
}

export interface SongPackPrefs {
  version: number;
  keyShift: number;
  tempoPercent: number;
  capo?: number;
  title?: string;
  artist?: string;
  key?: string;
  titleManual?: boolean;
  artistManual?: boolean;
  keyManual?: boolean;
  chords: SongPackChord[];
  tracks: SongPackTrack[];
  groups: SongPackGroup[];
}

export interface SongPackManifest {
  version: number;
  format: 'emkpack';
  fileName: string;
  exportedAt: number;
  title?: string;
  artist?: string;
}

export interface BuiltSongPack {
  bytes: Uint8Array;
  suggestedName: string;
}

export interface ParsedSongPack {
  manifest: SongPackManifest;
  prefs: SongPackPrefs;
  emkBytes: Uint8Array;
  emkFileName: string;
}

function safeFileName(name: string): string {
  const base = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim() || 'song';
  return base.toLowerCase().endsWith('.emk') ? base : `${base}.emk`;
}

function packDownloadName(fileName: string, title?: string): string {
  const stem = (title?.trim() || fileName.replace(/\.emk$/i, '') || 'song')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .slice(0, 80);
  return `${stem}${PACK_EXT}`;
}

export function buildSongPack(input: {
  emkBytes: ArrayBuffer | Uint8Array;
  fileName: string;
  title?: string;
  artist?: string;
  keyShift: number;
  tempoPercent: number;
  capo?: number;
  titleManual?: boolean;
  artistManual?: boolean;
  keyManual?: boolean;
  key?: string;
  chords: ChordRecord[];
  tracks: TrackMix[];
  groups: GroupMix[];
}): BuiltSongPack {
  const fileName = safeFileName(input.fileName);
  const manifest: SongPackManifest = {
    version: PACK_VERSION,
    format: 'emkpack',
    fileName,
    exportedAt: Date.now(),
    title: input.title,
    artist: input.artist
  };
  const prefs: SongPackPrefs = {
    version: PACK_VERSION,
    keyShift: input.keyShift,
    tempoPercent: input.tempoPercent,
    capo: input.capo ?? 0,
    title: input.title,
    artist: input.artist,
    key: input.key,
    titleManual: input.titleManual,
    artistManual: input.artistManual,
    keyManual: input.keyManual,
    chords: input.chords.map((c) => ({
      tick: c.tick,
      symbol: c.symbol,
      source: c.source,
      confidence: c.confidence,
      version: c.version
    })),
    tracks: input.tracks.map((t) => ({
      trackIndex: t.trackIndex,
      name: t.name,
      channels: [...t.channels],
      drumCategory: t.drumCategory,
      sourceTrackIndexes: t.sourceTrackIndexes ? [...t.sourceTrackIndexes] : undefined,
      family: t.family,
      muted: t.muted,
      solo: t.solo,
      volume: t.volume,
      baseVolume: t.baseVolume
    })),
    groups: input.groups.map((g) => ({
      name: g.name,
      volume: g.volume,
      baseVolume: g.baseVolume,
      muted: g.muted,
      solo: g.solo
    }))
  };

  const emk = input.emkBytes instanceof Uint8Array ? input.emkBytes : new Uint8Array(input.emkBytes);
  const zipped = zipSync(
    {
      [MANIFEST_NAME]: strToU8(JSON.stringify(manifest, null, 2)),
      [PREFS_NAME]: strToU8(JSON.stringify(prefs, null, 2)),
      [EMK_NAME]: emk
    },
    { level: 6 }
  );
  return { bytes: zipped, suggestedName: packDownloadName(fileName, input.title) };
}

function readJson<T>(files: Record<string, Uint8Array>, name: string): T {
  const raw = files[name];
  if (!raw) throw new Error(`ไฟล์แพ็กไม่ครบ (ไม่มี ${name})`);
  return JSON.parse(strFromU8(raw)) as T;
}

function assertSafeEmkName(name: string): string {
  const base = name.split(/[/\\]/).pop() || '';
  if (!base || base === '.' || base === '..' || base.includes('..')) {
    throw new Error('ชื่อไฟล์ในแพ็กไม่ปลอดภัย');
  }
  return safeFileName(base);
}

export function parseSongPack(data: ArrayBuffer | Uint8Array): ParsedSongPack {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch {
    throw new Error('เปิดไฟล์แพ็กไม่สำเร็จ (ต้องเป็น .emkpack)');
  }

  const manifest = readJson<SongPackManifest>(files, MANIFEST_NAME);
  if (manifest.format !== 'emkpack') throw new Error('ไม่ใช่ไฟล์แพ็กของ Backtrack Studio');
  const prefs = readJson<SongPackPrefs>(files, PREFS_NAME);
  const emkBytes = files[EMK_NAME];
  if (!emkBytes?.length) throw new Error('แพ็กไม่มีไฟล์ .emk');

  const emkFileName = assertSafeEmkName(manifest.fileName || 'song.emk');
  return {
    manifest: { ...manifest, fileName: emkFileName },
    prefs: {
      version: prefs.version ?? PACK_VERSION,
      keyShift: Number(prefs.keyShift ?? 0),
      tempoPercent: Number(prefs.tempoPercent ?? 100),
      capo: Math.max(0, Math.min(11, Number(prefs.capo ?? 0) || 0)),
      title: prefs.title,
      artist: prefs.artist,
      key: prefs.key,
      titleManual: prefs.titleManual,
      artistManual: prefs.artistManual,
      keyManual: prefs.keyManual,
      chords: Array.isArray(prefs.chords) ? prefs.chords : [],
      tracks: Array.isArray(prefs.tracks) ? prefs.tracks : [],
      groups: Array.isArray(prefs.groups) ? prefs.groups : []
    },
    emkBytes,
    emkFileName
  };
}

/** Remap exported mixer rows onto a new song id (stable ids match decode-on-play). */
export function prefsToDbRows(songId: string, prefs: SongPackPrefs): {
  chords: ChordRecord[];
  tracks: TrackMix[];
  groups: GroupMix[];
} {
  const tracks: TrackMix[] = prefs.tracks.map((t) => {
    const id = t.drumCategory ? `${songId}-drum-${t.drumCategory}` : `${songId}-t${t.trackIndex}`;
    return {
      id,
      songId,
      trackIndex: t.trackIndex,
      name: t.name,
      channels: t.channels ?? [],
      drumCategory: t.drumCategory,
      sourceTrackIndexes: t.sourceTrackIndexes,
      family: t.family || 'Other',
      muted: Boolean(t.muted),
      solo: Boolean(t.solo),
      volume: Number(t.volume ?? 100),
      baseVolume: t.baseVolume == null ? undefined : Number(t.baseVolume)
    };
  });
  const groups: GroupMix[] = prefs.groups.map((g) => {
    const members = tracks.filter((t) => t.family === g.name);
    return {
      id: `${songId}-${g.name}`,
      songId,
      name: g.name,
      trackIds: members.map((t) => t.id),
      volume: Number(g.volume ?? 100),
      baseVolume: g.baseVolume == null ? undefined : Number(g.baseVolume),
      muted: Boolean(g.muted),
      solo: Boolean(g.solo)
    };
  });
  const chords: ChordRecord[] = prefs.chords.map((c) => ({
    id: crypto.randomUUID(),
    songId,
    tick: Number(c.tick) || 0,
    symbol: String(c.symbol || ''),
    source: c.source === 'manual' || c.source === 'import' || c.source === 'auto' ? c.source : 'import',
    confidence: c.confidence,
    version: c.version
  })).filter((c) => c.symbol);
  return { chords, tracks, groups };
}
