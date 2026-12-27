import { Midi } from '@tonejs/midi';
import { secondsToTicks } from './timing';
import type { ChordRecord, SongRecord } from '../types';

/** Bump when the analysis changes, so stored auto chords are analysed again. */
export const CHORD_ANALYSIS_VERSION = 4;

export function needsChordAnalysis(rows: ChordRecord[]) {
  return !rows.length || rows.some(c => c.source === 'auto' && (c.version ?? 0) < CHORD_ANALYSIS_VERSION);
}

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
        // Propose a low chord tone only when separated from upper voices.
        // Verify its continuity across beats before emitting a songbook cue.
        if (lowest < 52 && root !== bass && intervals.includes((bass - root + 12) % 12) &&
            notes.some(n => n.pitch === lowest && n.end - start >= .75 * ppq) &&
            notes.some(n => n.pitch >= lowest + 7 && n.end > start)) {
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

type Evidence = {
  tick: number; symbol: string; confidence: number;
  beat: number; bar: number; structural: boolean;
  block: boolean; lowBass: boolean; supportedUntil: number; bassUntil: number;
};

// Assess the sounding notes, not the gap to the next cue. Silence after a short
// fill should not turn it into several beats of harmonic evidence.
function evidence(notes: Tone[], tick: number, beat: number, bar: number, origin: number) {
  const ends = new Map<number, number>();
  const attack = new Set<number>();
  let lowBass = false, lowest = Infinity, bassUntil = tick;
  for (const n of notes) {
    if (n.end <= tick) continue;
    if (n.pitch < lowest && n.start <= tick + beat / 8) {
      lowest = n.pitch;
      bassUntil = n.end;
    }
    const pc = n.pitch % 12;
    ends.set(pc, Math.max(ends.get(pc) ?? tick, n.end));
    if (Math.abs(n.start - tick) <= beat / 8 && n.end - tick >= beat * .4) {
      attack.add(pc);
      if (n.pitch < 52) lowBass = true;
    }
  }
  const phase = (tick - origin) % bar;
  const structural = Math.min(phase, Math.abs(phase - bar / 2), bar - phase) <= beat / 8;
  return { beat, bar, structural, block: attack.size >= 3, lowBass, bassUntil,
    supportedUntil: [...ends.values()].sort((a,b) => b-a)[2] ?? tick };
}

function songbookHarmony(candidates: Evidence[]) {
  // A brief colour next to the same underlying triad is usually a fill.
  // Keep the exact symbol when it is sustained or is the only voicing.
  const base = (name: string) => name.replace(/(?:maj7|7|sus[24])$/, '');
  const span = (c: Evidence, next?: Evidence) => Math.min(c.supportedUntil, next?.tick ?? Infinity) - c.tick;
  // A stable inversion can define the voicing. A sequence of different
  // bass notes under one shape usually belongs to the bass player.
  const voiced = candidates.map((c, i) => {
    const [shape, bass] = c.symbol.split('/');
    if (!bass) return c;
    const duration = Math.min(span(c, candidates[i+1]), c.bassUntil - c.tick);
    const neighbors = [candidates[i-1], candidates[i+1]].filter(n =>
      n && n.symbol.split('/')[0] === shape && Math.abs(n.tick - c.tick) <= c.bar);
    const walking = neighbors.length > 0 && duration < c.bar &&
      (!c.block || neighbors.length === 2 || neighbors.some(n => n.symbol.includes('/')));
    const stable = duration >= Math.min(1.5 * c.beat, c.bar / 2) &&
      (c.structural || duration >= c.bar / 2) && c.confidence >= .7;
    return stable && !walking ? c : { ...c, symbol: shape };
  });
  const runs: Evidence[] = [];
  for (const [i, c] of voiced.entries()) {
    const before = voiced[i-1], after = voiced[i+1];
    const simple = base(c.symbol);
    const adjacent = (other?: Evidence) => other && (other === before || other.tick - c.tick <= c.bar) &&
      (other.symbol === simple || (other.symbol !== c.symbol && c.symbol.endsWith('7') &&
        other.symbol.endsWith('7') && base(other.symbol) === simple));
    const short = span(c, after) < Math.min(c.bar / 2, c.beat * 1.25);
    const symbol = short && (adjacent(before) || adjacent(after)) ? simple : c.symbol;
    const last = runs.at(-1);
    if (last?.symbol === symbol) last.supportedUntil = Math.max(last.supportedUntil, c.supportedUntil);
    else runs.push({ ...c, symbol });
  }

  // Prefer a whole or half bar. For faster changes require a clear new attack,
  // reliable pitch coverage and enough duration. Allow real syncopated changes
  // at their original tick, without quantizing or imposing a fixed chord count.
  const kept: Evidence[] = [];
  for (const [i, c] of runs.entries()) {
    const prev = kept.at(-1), next = runs[i+1];
    if (prev?.symbol === c.symbol) continue;
    const duration = span(c, next);
    const beats = duration / c.beat;
    const returns = prev && next?.symbol === prev.symbol;
    const stable = duration >= c.bar / 2 || beats >= 1.5;
    const clear = c.block && c.confidence >= .8;
    const fast = clear && (beats >= .75 || (beats >= .4 && (c.lowBass || !prev))) &&
      (!returns || (c.lowBass && beats >= .75));
    const accent = c.structural && beats >= .75 && c.confidence >= .7 && !returns;
    if (!prev || stable || fast || accent) kept.push(c);
  }
  return kept;
}

export function analyzeChords(midiBytes: ArrayBuffer, songId: string, mode: 'songbook' | 'detailed' = 'songbook'): ChordRecord[] {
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
  const candidates: Evidence[] = [];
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
    const keepPrevious = candidates.length > 0 && (!attacks.length || passing);
    let brokenUntil = 0;
    let result = keepPrevious ? undefined : identify(active, start, end, ppq);
    // Broken chords can span two beats. Don't borrow a new block chord or cross a bar.
    const bar = ppq * 4 * count / unit;
    const nextBar = origin + (Math.floor((start - origin) / bar) + 1) * bar;
    // If the accompaniment itself holds a complete voicing, short upper notes
    // must not obscure it or inherit the backing notes' longer duration.
    if (mode === 'songbook' && !keepPrevious) {
      const hold = Math.min(beat * 1.5, bar / 2);
      const sustained = active.filter(n => n.start <= start + beat / 8 && n.end >= start + hold);
      const backing = sustained.length >= 3 && identify(sustained, start, start + hold, ppq);
      if (backing) {
        const unchanged = sustained.every(n => n.start < start);
        if (unchanged && candidates.length) result = undefined;
        else result = backing;
      }
    }
    const limit = Math.min(end + beat, nextBar, meters[meter + 1]?.ticks ?? Infinity);
    if (!keepPrevious && !result && new Set(active.map(n => n.pitch % 12)).size === 2 && limit > end) {
      const following: Tone[] = [];
      for (let i = index; i < notes.length && notes[i].start < limit; i++) following.push(notes[i]);
      if (following.length && new Set(following.map(n => n.pitch % 12)).size < 3) {
        result = identify(active.concat(following), start, limit, ppq);
        if (result) brokenUntil = Math.min(limit, Math.max(...following.map(n => n.end)));
      }
    }
    if (result) {
      const support = evidence(active, start, beat, bar, origin);
      support.supportedUntil = Math.max(support.supportedUntil, brokenUntil);
      const prev = candidates.at(-1);
      if (prev?.symbol === result.symbol) {
        prev.supportedUntil = Math.max(prev.supportedUntil, support.supportedUntil);
        if (start <= prev.bassUntil + beat / 8) prev.bassUntil = Math.max(prev.bassUntil, support.bassUntil);
      } else candidates.push({ tick: start, ...result, ...support });
    }
    active = active.filter(n => n.end > end);
    start = end;
  }
  const changes = mode === 'detailed' ? candidates : songbookHarmony(candidates);
  return changes.map(({tick, symbol, confidence}) => ({
    id: crypto.randomUUID(), songId, tick, symbol, confidence,
    source: 'auto', version: CHORD_ANALYSIS_VERSION
  }));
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
  if (symbol.includes('/') && semitones % 12 === 0) return symbol;
  const moved = symbol.replace(/^[A-G][#b]?/, shift);
  return moved.replace(/\/([A-G][#b]?)$/, (_, bass: string) => {
    const note = shift(bass);
    const root = moved.match(/^[A-G][#b]?/)![0];
    // Spell thirds and fifths by chord degree (D/F# + 2 = E/G#, not E/Ab).
    const interval = (rootIndex[note] - rootIndex[root] + 12) % 12;
    const degree = interval === 3 || interval === 4 ? 2 : interval === 7 ? 4 : 0;
    if (!degree) return '/' + note;
    const letters = 'CDEFGAB';
    const letter = letters[(letters.indexOf(root[0]) + degree) % 7];
    const pc = rootIndex[note];
    return '/' + ([names[pc], flatNames[pc]].find(n => n[0] === letter) ?? note);
  });
}
