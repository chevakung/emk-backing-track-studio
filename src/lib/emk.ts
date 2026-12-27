import { decodeEmkClient, parseSongInfoClient } from '@karaplay/file-coder';
import { Midi } from '@tonejs/midi';
import { Buffer } from 'buffer';
import { Inflate } from 'pako';
import type { SongRecord, TrackMix } from '../types';
import { DRUM_CATEGORIES, drumCategoryOf, readTrackVolumes } from './trackRouting';
import { buildLyricTimeline, fallbackLinesFromRaw, LYRIC_SYNC_VERSION } from './lyrics';
import { parseSongYear } from './recommend';

const safeString = (value: unknown, fallback = '') => (typeof value === 'string' ? value.trim() : fallback);
const bytes = (value: unknown): Uint8Array | null => {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return null;
};

/** Same key / zlib filter as @karaplay/file-coder — used only for lightweight songInfo peek. */
const EMK_XOR_KEY = new Uint8Array([0xaf, 0xf2, 0x4c, 0x9c, 0xe9, 0xea, 0x99, 0x43]);
const EMK_MAGIC = '.SFDS';
const ZLIB_SECOND_BYTES = new Set([0x01, 0x5e, 0x9c, 0xda, 0x7d, 0x20, 0xbb]);

function xorDecryptEmk(raw: ArrayBuffer): Uint8Array {
  const src = new Uint8Array(raw);
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = src[i] ^ EMK_XOR_KEY[i & 7];
  return out;
}

function asciiPrefix(data: Uint8Array, n = 16): string {
  const len = Math.min(n, data.length);
  let s = '';
  for (let i = 0; i < len; i++) s += String.fromCharCode(data[i]);
  return s;
}

/** Inflate one zlib stream at offset; returns payload + how many input bytes were consumed. */
function inflateAt(data: Uint8Array, offset: number): { payload: Uint8Array; consumed: number } | null {
  try {
    const input = data.subarray(offset);
    const inflator = new Inflate();
    inflator.push(input, true);
    if (inflator.err || !inflator.result) return null;
    const payload =
      typeof inflator.result === 'string'
        ? new TextEncoder().encode(inflator.result)
        : (inflator.result as Uint8Array);
    // @types/pako omits strm; avail_in tells how much of the input was left unused.
    const avail = (inflator as unknown as { strm?: { avail_in?: number } }).strm?.avail_in ?? 0;
    const consumed = Math.max(1, input.length - avail);
    return { payload, consumed };
  } catch {
    return null;
  }
}

/**
 * Extract TITLE/ARTIST from the small CODE= zlib block only.
 * Stops as soon as songInfo is found — never inflates MIDI/lyrics (those make full decodeEmk slow).
 */
function peekSongInfoFromRaw(raw: ArrayBuffer): Record<string, string> | null {
  const decrypted = xorDecryptEmk(raw);
  if (asciiPrefix(decrypted, EMK_MAGIC.length) !== EMK_MAGIC) return null;

  for (let i = 0; i < decrypted.length - 2; ) {
    const b0 = decrypted[i];
    const b1 = decrypted[i + 1];
    if (b0 !== 0x78 || !ZLIB_SECOND_BYTES.has(b1)) {
      i++;
      continue;
    }
    const hit = inflateAt(decrypted, i);
    if (!hit) {
      i++;
      continue;
    }
    const prefix = asciiPrefix(hit.payload, 16);
    if (prefix.startsWith('CODE=')) {
      const text = new TextDecoder('windows-874', { fatal: false }).decode(hit.payload);
      const info: Record<string, string> = {};
      for (const line of text.split(/\r?\n/)) {
        const eq = line.indexOf('=');
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim().toUpperCase();
        const value = line.slice(eq + 1).trim();
        if (key) info[key] = value;
      }
      return info;
    }
    // Skip past this zlib stream so we do not re-scan inside compressed bytes.
    i += hit.consumed;
  }
  return null;
}

export async function sha256(file: File): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function inferKey(midi: Midi): string {
  const profileMajor = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const profileMinor = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  const histogram = new Array(12).fill(0);
  for (const track of midi.tracks) for (const note of track.notes) histogram[note.midi % 12] += Math.max(0.05, note.duration) * note.velocity;
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  let best = { score: -Infinity, name: '—' };
  for (let root = 0; root < 12; root++) {
    for (const [profile, suffix] of [[profileMajor, ''], [profileMinor, 'm']] as const) {
      let score = 0;
      for (let i = 0; i < 12; i++) score += histogram[(i + root) % 12] * profile[i];
      if (score > best.score) best = { score, name: names[root] + suffix };
    }
  }
  return histogram.some((n) => n > 0) ? best.name : '—';
}

function instrumentFamily(program: number): string {
  if (program <= 7) return 'Keys';
  if (program <= 15) return 'Keys';
  if (program <= 23) return 'Organ';
  if (program <= 31) return 'Guitar';
  if (program <= 39) return 'Bass';
  if (program <= 47) return 'Strings';
  if (program <= 55) return 'Strings';
  if (program <= 63) return 'Brass';
  if (program <= 79) return 'Brass';
  if (program <= 103) return 'Synth';
  return 'Other';
}

export type DecodeResult = {
  song: SongRecord;
  tracks: TrackMix[];
  /** MIDI bytes for this play session only — not persisted. */
  midiBuffer?: ArrayBuffer;
};

export type EmkPeekInfo = { title: string; artist: string; year?: number };

/**
 * Fast read of title/artist from EMK songInfo only.
 * Does not run full decodeEmk (which inflates MIDI/lyrics and is the mobile import bottleneck).
 */
export async function peekEmkInfo(file: File): Promise<EmkPeekInfo> {
  const fallbackTitle = file.name.replace(/\.emk$/i, '');
  try {
    const raw = await file.arrayBuffer();
    const info = peekSongInfoFromRaw(raw);
    if (!info) return { title: fallbackTitle, artist: '' };
    const title = safeString(info.TITLE ?? info.title, '');
    const artist = safeString(info.ARTIST ?? info.artist, '');
    const year = parseSongYear(info);
    return { title: title || fallbackTitle, artist, year };
  } catch {
    return { title: fallbackTitle, artist: '' };
  }
}

/**
 * Decode an EMK File from disk. Does not store blobs; caller keeps midiBuffer in RAM for playback
 * and writes metadata/tracks into SQLite.
 */
export async function decodeEmk(
  file: File,
  opts: { songId?: string; rootId?: string; relativePath?: string; folderPath?: string } = {}
): Promise<DecodeResult> {
  const checksum = await sha256(file);
  const fileCode = file.name.replace(/\.emk$/i, '').trim().toUpperCase();
  const fallbackTitle = file.name.replace(/\.emk$/i, '');
  const songId = opts.songId ?? crypto.randomUUID();
  const base: SongRecord = {
    id: songId,
    rootId: opts.rootId ?? '',
    relativePath: opts.relativePath ?? file.name,
    fileName: file.name,
    fileCode,
    folderPath: opts.folderPath ?? '',
    size: file.size,
    lastModified: file.lastModified,
    title: fallbackTitle,
    artist: '',
    key: '—',
    tempo: 0,
    ppq: 480,
    duration: 0,
    trackCount: 0,
    channels: [],
    checksum,
    decodeStatus: 'failed',
    decodeMessage: '',
    importedAt: Date.now()
  };
  try {
    const decoded = decodeEmkClient(Buffer.from(await file.arrayBuffer())) as Record<string, unknown>;
    const infoBytes = bytes(decoded.songInfo);
    let info: Record<string, unknown> = {};
    if (infoBytes) info = parseSongInfoClient(Buffer.from(infoBytes)) as Record<string, unknown>;
    const midiBytes = bytes(decoded.midi);
    const lyricBytes = bytes(decoded.lyric ?? decoded.lyrics);
    const cursorBytes = bytes(decoded.cursor);
    const isZxioFormat = Boolean(decoded.isZxioFormat);
    if (!midiBytes) throw new Error('Decoder ไม่พบ MIDI payload ในไฟล์นี้');
    const midiBuffer = midiBytes.buffer.slice(midiBytes.byteOffset, midiBytes.byteOffset + midiBytes.byteLength) as ArrayBuffer;
    const midi = new Midi(midiBuffer);
    const tempo = midi.header.tempos[0]?.bpm ?? 0;
    const ppq = midi.header.ppq || 480;
    base.isZxioFormat = isZxioFormat;
    const authorVolumes = readTrackVolumes(midiBuffer);
    const trackRows: TrackMix[] = [];
    const drumIndexes: number[] = [];
    midi.tracks.forEach((track, index) => {
      if (!track.notes.length) return;
      const drum = track.instrument.percussion || track.channel === 9;
      if (drum) {
        drumIndexes.push(index);
        return;
      }
      const program = track.instrument.number ?? 0;
      trackRows.push({
        id: `${songId}-t${index}`,
        songId,
        trackIndex: index,
        name: track.name || track.instrument.name || `Track ${index + 1}`,
        channels: [track.channel],
        family: instrumentFamily(program),
        // MIDI channel 9 (1-based, stored as 8) is the guide/melody line — mute by default.
        muted: track.channel === 8,
        solo: false,
        volume: authorVolumes.get(index) ?? 100,
        baseVolume: authorVolumes.get(index) ?? 100
      });
    });
    if (drumIndexes.length) {
      const velocity = new Map<string, { sum: number; count: number }>();
      for (const index of drumIndexes) {
        for (const note of midi.tracks[index].notes) {
          const id = drumCategoryOf(note.midi);
          const v = velocity.get(id) ?? { sum: 0, count: 0 };
          v.sum += note.velocity;
          v.count += 1;
          velocity.set(id, v);
        }
      }
      const channelVolume = Math.max(...drumIndexes.map((index) => authorVolumes.get(index) ?? 100));
      const pieces: TrackMix[] = DRUM_CATEGORIES.filter((c) => velocity.has(c.id)).map((c) => {
        const v = velocity.get(c.id)!;
        const volume = Math.max(1, Math.round(channelVolume * (v.sum / v.count)));
        return {
          id: `${songId}-drum-${c.id}`,
          songId,
          trackIndex: drumIndexes[0],
          sourceTrackIndexes: drumIndexes,
          drumCategory: c.id,
          name: c.name,
          channels: [9],
          family: 'Drums',
          muted: false,
          solo: false,
          volume,
          baseVolume: volume
        };
      });
      const insertAt = trackRows.findIndex((t) => t.trackIndex > drumIndexes[0]);
      trackRows.splice(insertAt < 0 ? trackRows.length : insertAt, 0, ...pieces);
    }
    const title = safeString(info.TITLE ?? info.title, fallbackTitle);
    const artist = safeString(info.ARTIST ?? info.artist, '');
    base.title = title || fallbackTitle;
    base.artist = artist;
    base.year = parseSongYear(info as Record<string, unknown>);
    base.key = inferKey(midi);
    base.tempo = Math.round(tempo);
    base.ppq = ppq;
    base.duration = midi.duration;
    base.endTick = midi.durationTicks;
    base.meterMap = midi.header.timeSignatures.map(({ ticks, timeSignature }) => ({
      tick: ticks, numerator: timeSignature[0], denominator: timeSignature[1]
    }));
    base.trackCount = midi.tracks.length;
    base.channels = [...new Set(trackRows.flatMap((t) => t.channels))];
    base.tempoMap = midi.header.tempos.map((t) => ({ tick: t.ticks, bpm: t.bpm }));

    if (lyricBytes && cursorBytes) {
      try {
        const timeline = buildLyricTimeline(lyricBytes, cursorBytes, ppq);
        if (timeline.title && (!base.title || base.title === fallbackTitle)) base.title = timeline.title;
        if (timeline.artist && !base.artist) base.artist = timeline.artist;
        base.lyricsText = timeline.lyricsText;
        base.lyricLines = timeline.lines;
        base.lyricEvents = timeline.events;
        base.lyricWarnings = timeline.warnings;
        base.lyricSyncVersion = timeline.syncVersion;
      } catch (lyricError) {
        const raw = new TextDecoder('windows-874').decode(lyricBytes);
        base.lyricLines = fallbackLinesFromRaw(raw);
        base.lyricsText = base.lyricLines.join('\n');
        base.lyricEvents = [];
        base.lyricSyncVersion = LYRIC_SYNC_VERSION;
        base.lyricWarnings = [lyricError instanceof Error ? lyricError.message : 'อ่าน LYR/CUR ไม่สำเร็จ'];
      }
    } else if (lyricBytes) {
      const raw = new TextDecoder('windows-874').decode(lyricBytes);
      base.lyricLines = fallbackLinesFromRaw(raw);
      base.lyricsText = base.lyricLines.join('\n');
      base.lyricEvents = [];
      base.lyricSyncVersion = LYRIC_SYNC_VERSION;
      base.lyricWarnings = ['ไม่พบ CUR — แสดงเนื้อแบบไม่มีจังหวะ'];
    }

    base.decodeStatus = 'decoded';
    base.decodeMessage = base.lyricEvents?.length
      ? `ถอดรหัสสำเร็จ · เนื้อเพลง sync ${base.lyricEvents.length} พยางค์`
      : 'ถอดรหัส EMK และอ่าน MIDI metadata สำเร็จ';
    return { song: base, tracks: trackRows, midiBuffer };
  } catch (error) {
    base.decodeStatus = 'failed';
    base.decodeMessage = error instanceof Error ? error.message : 'ไม่สามารถถอดรหัสไฟล์ได้';
    return { song: base, tracks: [] };
  }
}
