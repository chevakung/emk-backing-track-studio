import { Midi } from '@tonejs/midi';
import { secondsToTicks } from './timing';
import type { ChordRecord, SongRecord } from '../types';

/** Bump when the analysis changes, so stored auto chords are analysed again. */
export const CHORD_ANALYSIS_VERSION = 3;

const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
/** Flat spelling for the same pitch classes (used when preferring flats in display). */
const flatNames = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const rootIndex: Record<string, number> = {
  C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5,
  'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11
};
/** Prefer flat spelling for A#→Bb, D#→Eb, G#→Ab (C#/F# stay sharp). */
const preferFlat = new Set([3, 8, 10]);
const triads: Record<string, number[]> = {
  '': [0, 4, 7],
  m: [0, 3, 7],
  dim: [0, 3, 6],
  aug: [0, 4, 8],
  sus4: [0, 5, 7],
  sus2: [0, 2, 7]
};
/** Optional fourth tone for each triad quality: [suffix, interval]. */
const extensions: Record<string, [string, number][]> = {
  '': [['7', 10], ['maj7', 11], ['6', 9], ['add9', 2]],
  m: [['m7', 10], ['m6', 9], ['madd9', 2]],
  dim: [['m7b5', 10], ['dim7', 9]],
  aug: [], sus4: [], sus2: []
};

type Tone = { start: number; end: number; pitch: number; weight: number };

function identify(notes: Tone[], start: number, end: number, ppq: number) {
  const weights = Array<number>(12).fill(0);
  let lowest = Infinity;
  const held = new Set<number>();
  const attacks = new Set<number>();
  for (const n of notes) {
    const overlap = Math.min(n.end, end) - Math.max(n.start, start);
    if (overlap <= 0) continue;
    const share = overlap / (end - start);
    // A note ringing across a change is weaker evidence than a new attack.
    weights[n.pitch % 12] += share * n.weight * (n.start < start ? 0.8 : 1);
    if (n.start >= start && share >= 0.5) attacks.add(n.pitch % 12);
    if (n.end - n.start >= ppq * 1.5) held.add(n.pitch % 12);
    if (share >= 0.3) lowest = Math.min(lowest, n.pitch);
  }
  // Limit octave doubling. Require three meaningful classes, not a lone bass or fifth.
  const peak = Math.max(...weights);
  if (!peak) return;
  const tones = weights.map(w => w < peak * 0.12 ? 0 : Math.sqrt(w));
  if (tones.filter(Boolean).length < 3) return;
  const total = tones.reduce((sum, w) => sum + w, 0);
  const bass = lowest % 12;
  let score = -Infinity, second = -Infinity, symbol = '';
  for (let root = 0; root < 12; root++) {
    const at = (interval: number) => tones[(root + interval) % 12];
    for (const [quality, intervals] of Object.entries(triads)) {
      const chord = intervals.map(at);
      const weakest = Math.min(...chord);
      if (!weakest) continue;
      let suffix = quality;
      let extra = 0;
      for (const [name, interval] of extensions[quality]) {
        const w = at(interval);
        if (w >= weakest * 0.85 && w >= total * 0.16 && w > extra) {
          // Account for 6/9 in the scoring without spelling every embellishment.
          // A lone melodic attack over an already sounding triad is not a new seventh.
          const color = (root + interval) % 12;
          const voiced = held.has(color) || (attacks.has(color) && attacks.size >= 3);
          suffix = voiced && interval !== 9 && interval !== 2 ? name : quality;
          extra = w;
        }
      }
      // Bass breaks ties (C6 vs Am7), but cannot turn C/E into an incomplete Em.
      const covered = chord[0] + chord[1] + chord[2] + extra;
      const candidate = (covered - extra * 0.15) / total + (root === bass ? 0.08 : 0);
      if (candidate > score) {
        second = score;
        score = candidate;
        symbol = names[root] + suffix;
        // Only show a slash when a sustained low inversion supports a complete upper voicing.
        if (lowest < 52 && root !== bass && intervals.includes((bass - root + 12) % 12) &&
            notes.some(n => n.pitch === lowest && n.end - n.start >= 1.5 * ppq) &&
            notes.some(n => n.pitch >= lowest + 12 && n.pitch % 12 === bass && n.end > start)) {
          symbol += '/' + names[bass];
        }
      } else second = Math.max(second, candidate);
    }
  }
  // Don't force a label when equally plausible incomplete matches disagree.
  if (score < 0.72 || (score < 0.9 && score - second < 0.015)) return;
  const confidence = Math.min(1, score) * (0.65 + Math.min(0.35, score - second));
  return { symbol, confidence: Number(confidence.toFixed(3)) };
}

export function analyzeChords(midiBytes: ArrayBuffer, songId: string): ChordRecord[] {
  const midi = new Midi(midiBytes.slice(0));
  const notes: Tone[] = [];
  for (const track of midi.tracks) {
    // Channel 9 (one-based) is the EMK guide line, channel 10 is percussion.
    if (track.instrument.percussion || track.channel === 9 || track.channel === 8) continue;
    for (const n of track.notes) {
      if (n.durationTicks <= 0) continue;
      notes.push({ start: n.ticks, end: n.ticks + n.durationTicks, pitch: n.midi,
        weight: Math.max(0.1, n.velocity) * (n.midi > 84 ? 0.4 : 1) });
    }
  }
  notes.sort((a, b) => a.start - b.start);
  const output: ChordRecord[] = [];
  const ppq = midi.header.ppq || 480;
  const meters = midi.header.timeSignatures;
  let meter = -1, index = 0;
  let active: Tone[] = [];
  let start = 0;
  while (index < notes.length || active.length) {
    if (!active.length) start = notes[index].start;
    while (meters[meter + 1]?.ticks <= start) meter++;
    const origin = meters[meter]?.ticks ?? 0;
    const [count, unit] = meters[meter]?.timeSignature ?? [4, 4];
    const beat = Math.max(1, ppq * 4 / unit * (unit === 8 && count % 3 === 0 && count > 3 ? 3 : 1));
    const nextBeat = origin + (Math.floor((start - origin) / beat) + 1) * beat;
    let end = Math.min(Math.ceil(nextBeat), meters[meter + 1]?.ticks ?? Infinity);
    // Split a beat for a distinct offbeat chord attack, not a single passing note.
    while (index < notes.length && notes[index].start < end) {
      const tick = notes[index].start;
      if (tick - start >= beat / 4 && end - tick >= beat / 4 &&
          notes[index + 2]?.start === tick && active.some(n => n.end <= tick)) {
        end = tick;
        break;
      }
      active.push(notes[index++]);
    }
    // A release tail or a single passing bass/melody note over a sustained chord
    // should not introduce another shape for the guitarist.
    const attacks = active.filter(n => n.start >= start);
    const passing = attacks.length === 1 && attacks[0].end - attacks[0].start <= beat &&
      new Set(active.filter(n => n.start < start && n.end >= end).map(n => n.pitch % 12)).size >= 3;
    const keepPrevious = output.length > 0 && (!attacks.length || passing);
    let result = keepPrevious ? undefined : identify(active, start, end, ppq);
    // Broken chords can span two beats. Don't borrow a new block chord or cross a bar.
    const bar = ppq * 4 * count / unit;
    const nextBar = origin + (Math.floor((start - origin) / bar) + 1) * bar;
    const limit = Math.min(end + beat, nextBar, meters[meter + 1]?.ticks ?? Infinity);
    if (!keepPrevious && !result && new Set(active.map(n => n.pitch % 12)).size === 2 && limit > end) {
      const following: Tone[] = [];
      for (let i = index; i < notes.length && notes[i].start < limit; i++) following.push(notes[i]);
      if (following.length && new Set(following.map(n => n.pitch % 12)).size < 3) {
        result = identify(active.concat(following), start, limit, ppq);
      }
    }
    if (result && output.at(-1)?.symbol !== result.symbol) {
      output.push({ id: crypto.randomUUID(), songId, tick: start, ...result,
        source: 'auto', version: CHORD_ANALYSIS_VERSION });
    }
    active = active.filter(n => n.end > end);
    start = end;
  }
  return output;
}

/** Resolve simultaneous cues for playback without deleting the underlying records. */
export function chordsForDisplay(rows: ChordRecord[]) {
  const priority = { auto: 0, import: 1, manual: 2 };
  const byTick = new Map<number, ChordRecord>();
  for (const row of rows) {
    const existing = byTick.get(row.tick);
    if (!existing || priority[row.source] >= priority[existing.source]) byTick.set(row.tick, row);
  }
  return [...byTick.values()].sort((a, b) => a.tick - b.tick);
}

export function parseChordImport(text: string, json: boolean, song: Pick<SongRecord, 'id' | 'ppq' | 'tempoMap' | 'tempo'>): ChordRecord[] {
  const rows = json ? JSON.parse(text) : text.split(/\r?\n/).filter(Boolean).slice(1).map(line => {
    const [tick, symbol] = line.split(',');
    return { tick, symbol };
  });
  const invalid = new Error('ตรวจสอบไฟล์คอร์ด ต้องมีชื่อคอร์ดและตำแหน่งที่ถูกต้อง');
  if (!Array.isArray(rows) || !rows.length) throw invalid;
  return rows.map(row => {
    const position = row?.tick ?? row?.time;
    const symbol = row?.symbol ?? row?.chord;
    if (typeof symbol !== 'string' || !symbol.trim() ||
        (typeof position !== 'number' && typeof position !== 'string') ||
        !String(position).trim() || !Number.isFinite(Number(position)) || Number(position) < 0) throw invalid;
    const tick = row.tick != null ? Number(position)
      : secondsToTicks(Number(position), song.ppq || 480, song.tempoMap, song.tempo);
    return { id: crypto.randomUUID(), songId: song.id, tick: Math.round(tick), symbol: symbol.trim(), source: 'import' };
  });
}

export function transposeChord(symbol: string, semitones: number): string {
  const shift = (note: string) => {
    const index = rootIndex[note];
    if (index === undefined) return note;
    const out = ((index + semitones) % 12 + 12) % 12;
    return preferFlat.has(out) ? flatNames[out] : names[out];
  };
  if (!/^[A-G]/.test(symbol)) return symbol;
  return symbol.replace(/^[A-G][#b]?/, shift)
    .replace(/\/([A-G][#b]?)$/, (_, bass: string) => '/' + shift(bass));
}
