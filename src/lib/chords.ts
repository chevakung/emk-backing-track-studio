import { Midi } from '@tonejs/midi';
import type { ChordRecord } from '../types';

/** Bump when the analysis changes, so stored auto chords are analysed again. */
export const CHORD_ANALYSIS_VERSION = 2;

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
  aug: [0, 4, 8]
};
/** Optional fourth tone for each triad quality: [suffix, interval]. */
const extensions: Record<string, [string, number][]> = {
  '': [['7', 10], ['maj7', 11], ['6', 9], ['add9', 2]],
  m: [['m7', 10], ['m6', 9], ['madd9', 2]],
  dim: [['m7b5', 10], ['dim7', 9]],
  aug: []
};

function bpmAt(midi: Midi, timeSec: number): number {
  const tempos = midi.header.tempos;
  if (!tempos.length) return 120;
  let bpm = tempos[0].bpm || 120;
  for (const t of tempos) {
    if ((t.time ?? 0) <= timeSec) bpm = t.bpm || bpm;
    else break;
  }
  return bpm || 120;
}

function secondsToTick(midi: Midi, seconds: number): number {
  const ppq = midi.header.ppq || 480;
  const header = midi.header as unknown as { secondsToTicks?: (s: number) => number };
  if (typeof header.secondsToTicks === 'function') return Math.round(header.secondsToTicks(seconds));

  const tempos = midi.header.tempos;
  if (!tempos.length) return Math.round(seconds * (120 / 60) * ppq);

  let tick = 0;
  let prevTime = 0;
  let prevBpm = tempos[0].bpm || 120;
  for (const t of tempos) {
    const tTime = t.time ?? 0;
    if (tTime >= seconds) break;
    tick += (tTime - prevTime) * (prevBpm / 60) * ppq;
    prevTime = tTime;
    prevBpm = t.bpm || prevBpm;
  }
  tick += (seconds - prevTime) * (prevBpm / 60) * ppq;
  return Math.round(tick);
}

export function analyzeChords(midiBytes: ArrayBuffer, songId: string): ChordRecord[] {
  const midi = new Midi(midiBytes.slice(0));
  const duration = midi.duration;
  const output: ChordRecord[] = [];

  let startSec = 0;
  while (startSec < duration - 0.05) {
    const bpm = bpmAt(midi, startSec);
    const barDuration = Math.max(0.25, (60 / bpm) * 4);
    const endSec = Math.min(duration, startSec + barDuration);
    const harmony = new Array(12).fill(0);
    const bass = new Array(12).fill(0);

    for (const track of midi.tracks) {
      if (track.instrument.percussion || track.channel === 9) continue;
      for (const note of track.notes) {
        if (note.time >= endSec || note.time + note.duration <= startSec) continue;
        const overlap = Math.min(note.time + note.duration, endSec) - Math.max(note.time, startSec);
        if (overlap <= 0) continue;
        const weight = overlap * Math.max(0.05, note.velocity);
        const pc = note.midi % 12;
        if (note.midi < 52) bass[pc] += weight * 1.35;
        else if (note.midi <= 84) harmony[pc] += weight;
        else harmony[pc] += weight * 0.45;
      }
    }

    const weights = harmony.map((h, i) => h + bass[i] * 0.55);
    const total = weights.reduce((a, b) => a + b, 0);
    if (total < 0.08) {
      startSec = endSec;
      continue;
    }

    // 1) Pick the triad. Every template has three tones, so a bigger chord cannot win just by
    //    soaking up melody notes.
    let best = { score: -Infinity, root: 0, quality: '', symbol: '', confidence: 0 };
    for (let root = 0; root < 12; root++) {
      for (const [quality, intervals] of Object.entries(triads)) {
        let score = 0;
        for (let p = 0; p < 12; p++) {
          const rel = (p - root + 12) % 12;
          score += weights[p] * (intervals.includes(rel) ? 1 : -0.3);
        }
        score += bass[root] * 0.35;
        if (score > best.score) {
          best = { score, root, quality, symbol: names[root] + quality, confidence: Math.max(0, Math.min(1, score / total)) };
        }
      }
    }

    // 2) Only name an extra tone when the accompaniment really holds it: as strong as the
    //    triad's weakest tone and a real share of the bar, not a passing melody note.
    const pc = (interval: number) => (best.root + interval) % 12;
    const triadTones = triads[best.quality].map(pc);
    const weakest = Math.min(...triadTones.map((p) => weights[p]));
    const harmonyOnly = (interval: number) => harmony[pc(interval)] + bass[pc(interval)] * 0.55;
    let extension: { suffix: string; weight: number } | null = null;
    for (const [suffix, interval] of extensions[best.quality]) {
      const weight = harmonyOnly(interval);
      // The 9th is the commonest passing tone in a melody, so it has to be held more firmly.
      const strongEnough = interval === 2
        ? weight >= weakest * 1.1 && weight >= total * 0.2
        : weight >= weakest * 0.85 && weight >= total * 0.14;
      if (strongEnough && (!extension || weight > extension.weight)) extension = { suffix, weight };
    }
    if (extension) best.symbol = names[best.root] + extension.suffix;

    // 3) sus chords: the third is missing and a 2nd/4th clearly takes its place.
    if (best.quality === '' || best.quality === 'm') {
      const third = weights[pc(best.quality === 'm' ? 3 : 4)];
      for (const [suffix, interval] of [['sus4', 5], ['sus2', 2]] as const) {
        if (!extension && weights[pc(interval)] >= weakest && third < weights[pc(interval)] * 0.25) {
          best.symbol = names[best.root] + suffix;
          break;
        }
      }
    }

    if (best.symbol && best.confidence >= 0.1) {
      const prev = output[output.length - 1];
      if (!prev || prev.symbol !== best.symbol) {
        output.push({
          id: crypto.randomUUID(),
          songId,
          tick: secondsToTick(midi, startSec),
          symbol: best.symbol,
          source: 'auto',
          confidence: Number(best.confidence.toFixed(3)),
          version: CHORD_ANALYSIS_VERSION
        });
      }
    }
    startSec = endSec;
  }
  return output;
}

export function transposeChord(symbol: string, semitones: number): string {
  const match = symbol.match(/^([A-G][#b]?)(.*)$/);
  if (!match) return symbol;
  const index = rootIndex[match[1]];
  if (index === undefined) return symbol;
  const out = (index + semitones + 120) % 12;
  const root = preferFlat.has(out) ? flatNames[out] : names[out];
  return root + match[2];
}
