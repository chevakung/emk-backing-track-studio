import type { ChordRecord, MeterPoint } from '../types';
import { transposeChord } from './chords';

export function chordCue(chords: ChordRecord[], tick: number, end: number, ppq: number, shift: number, meters: MeterPoint[] = []) {
  if (tick >= end || !chords.length) return {};
  let lo = 0, hi = chords.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (chords[mid].tick <= tick) lo = mid + 1;
    else hi = mid;
  }
  const current = lo ? chords[lo - 1] : undefined;
  const shape = current && transposeChord(current.symbol, shift);
  while (lo < chords.length && transposeChord(chords[lo].symbol, shift) === shape) lo++;
  const next = chords[lo];
  if (!next || next.tick >= end) return { current, shape };
  // Count musical beats, splitting the interval at any meter changes.
  let beat = ppq, from = tick, remaining = 0;
  for (const m of meters) {
    if (m.tick >= next.tick) break;
    if (m.tick > from) {
      remaining += (m.tick - from) / beat;
      from = m.tick;
    }
    const compound = m.denominator === 8 && m.numerator > 3 && m.numerator % 3 === 0;
    beat = ppq * 4 / m.denominator * (compound ? 3 : 1);
  }
  remaining += (next.tick - from) / beat;
  return { current, shape, nextSymbol: next.symbol, next: transposeChord(next.symbol, shift),
    beats: Number.isFinite(remaining) && remaining > 0 ? Math.max(.5, Math.ceil(remaining * 2 - 1e-8) / 2) : undefined };
}
