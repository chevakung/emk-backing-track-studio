export type DecodeStatus = 'pending' | 'decoded' | 'metadata-only' | 'failed';
export type RootKind = 'directory' | 'loose';

export interface LyricEvent {
  tick: number;
  text: string;
  lineIndex: number;
  isLineStart: boolean;
}

export interface MeterPoint {
  tick: number;
  numerator: number;
  denominator: number;
}

export interface TempoPoint {
  tick: number;
  bpm: number;
}

/** A folder or loose-file root the user granted via File System Access API. */
export interface LibraryRoot {
  id: string;
  name: string;
  kind: RootKind;
  createdAt: number;
}

/**
 * Song metadata in SQLite. The .emk stays on disk; only this row is persisted.
 * Identity is (rootId, relativePath): same file name in two folders = two songs.
 */
export interface SongRecord {
  id: string;
  rootId: string;
  relativePath: string;
  fileName: string;
  fileCode: string;
  folderPath: string;
  size: number;
  lastModified: number;
  title: string;
  artist: string;
  /** Release year from EMK metadata when available. */
  year?: number;
  key: string;
  tempo: number;
  ppq: number;
  duration: number;
  trackCount: number;
  channels: number[];
  checksum: string;
  tempoMap?: TempoPoint[];
  /** Session-only values from the MIDI, refreshed on every song selection. */
  meterMap?: MeterPoint[];
  endTick?: number;
  lyricsText?: string;
  lyricEvents?: LyricEvent[];
  lyricLines?: string[];
  lyricWarnings?: string[];
  lyricSyncVersion?: number;
  isZxioFormat?: boolean;
  decodeStatus: DecodeStatus;
  decodeMessage?: string;
  titleManual?: boolean;
  artistManual?: boolean;
  keyManual?: boolean;
  /** Playback key offset in semitones, remembered per song. */
  keyShift?: number;
  /** Playback speed percent (50–150), remembered per song. */
  tempoPercent?: number;
  /** Capo fret (0–11): chord shapes are shown this many semitones lower; sound is unchanged. */
  capo?: number;
  favorite?: boolean;
  /** Last time playback started (ms since epoch). */
  lastPlayedAt?: number;
  importedAt: number;
  decodedAt?: number;
}

/** In-memory payload for the song currently open (never written to SQLite as blobs). */
export interface SongSession {
  songId: string;
  midiBuffer: ArrayBuffer;
  file?: File;
}

export interface Playlist {
  id: string;
  name: string;
  createdAt: number;
  count: number;
}

export type LibraryView =
  | { kind: 'all' }
  | { kind: 'queue' }
  | { kind: 'recent' }
  | { kind: 'favorites' }
  | { kind: 'playlists' }
  | { kind: 'playlist'; id: string };

export interface ChordRecord {
  id: string;
  songId: string;
  tick: number;
  symbol: string;
  source: 'auto' | 'manual' | 'import';
  confidence?: number;
  version?: number;
}

export interface TrackMix {
  id: string;
  songId: string;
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

export interface GroupMix {
  id: string;
  songId: string;
  name: string;
  trackIds?: string[];
  volume: number;
  baseVolume?: number;
  muted: boolean;
  solo: boolean;
}
