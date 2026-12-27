import { isDecorativeLyricLine } from './lyrics';
import type { ChordRecord, LyricEvent, MeterPoint } from '../types';

export interface Syllable {
  text: string;
  start: number;
  end: number;
  chord?: string;
  /** Source ChordRecord.id when pinned from library chords. */
  chordId?: string;
  chordTick?: number;
  chordEnd?: number;
}

export interface LyricLine {
  kind: 'lyric';
  /** Early change in a breath. Seek and lyric wipe still use the actual vocal tick. */
  previewTick?: number;
  start: number;
  end: number;
  syllables: Syllable[];
  /** A short instrumental fill following the final syllable. */
  tail?: InstrumentalLine['chords'];
  tailWidth?: number;
}

/** A part without singing (intro, solo, interlude, outro): shown as a songbook chord chart. */
export interface InstrumentalLine {
  kind: 'instrumental';
  label: string;
  start: number;
  end: number;
  chords: { symbol: string; tick: number; barEnd?: boolean }[];
}

export type SongbookLine = LyricLine | InstrumentalLine;

export function displayStart(line: SongbookLine) {
  return line.kind === 'lyric' ? line.previewTick ?? line.start : line.start;
}

/** Section markers karaoke authors write in place of lyrics. */
const SECTION_WORDS: [RegExp, string][] = [
  [/^(intro|อินโทร)|(intro|อินโทร)$/i, 'Intro'],
  [/^(solo|โซโล)|(solo|โซโล่?)$/i, 'Solo'],
  [/^(outro|ending|เอาท์โทร)|(outro|ending|เอาท์โทร)$|^จบ(เพลง)?$/i, 'Outro'],
  [/^(interlude|instrumental|music|ดนตรี)|(interlude|instrumental|music|ดนตรี)$/i, 'Instrumental']
];
/** Opening credit lines: "<<RS Promotion>>", "GMM Grammy", phone numbers, a lone key name. */
const CREDIT_LINE = /^\s*(<<.*>>|>>.*<<)\s*$|^\s*(song|art|artist)\s*:|grammy|promotion|records|ติดต่อ|โทร|\d{2,}-\d{3,}|^\s*[A-G][#b]?m?\s*$/i;
/** Meter changes reset the bar grid. Tempo only affects conversion from seconds to ticks. */
function measureAt(tick: number, ppq: number, meters: MeterPoint[]) {
  let origin = 0, length = 4 * ppq, next = Infinity;
  for (const meter of meters) {
    if (meter.numerator <= 0 || meter.denominator <= 0) continue;
    if (meter.tick > tick) { next = meter.tick; break; }
    origin = meter.tick;
    length = ppq * 4 * meter.numerator / meter.denominator;
  }
  const boundary = origin + (Math.floor((tick - origin) / length) + 1) * length;
  return { length, boundary: Math.min(next, boundary) };
}

/** Label when the line is a section marker or only dots/arrows; null for a sung line. */
function sectionLabel(text: string): string | null {
  const bare = text.replace(/[.\s<>:_\-*=~]+/g, '');
  for (const [re, label] of SECTION_WORDS) if (re.test(bare) && bare.length <= 24) return label;
  return bare.replace(/\d/g, '').length === 0 ? '' : null;
}

/** Chords sounding in [start, end): the one held over from before, then every change; repeats merged. */
function chordsBetween(chords: ChordRecord[], start: number, end: number): InstrumentalLine['chords'] {
  const out: { symbol: string; tick: number; id: string }[] = [];
  const opening = [...chords].reverse().find((c) => c.tick <= start);
  if (opening) out.push({ id: opening.id, symbol: opening.symbol, tick: start });
  for (const c of chords) {
    if (c.tick <= start || c.tick >= end) continue;
    if (out[out.length - 1]?.symbol === c.symbol) continue;
    out.push({ id: c.id, symbol: c.symbol, tick: c.tick });
  }
  return out;
}

/** Group glyphs into syllables and lines, add instrumental sections, and pin chords above syllables. */
export function buildSongbookLines(
  events: LyricEvent[],
  chords: ChordRecord[],
  ppq: number,
  endTick: number,
  meters: MeterPoint[] = []
): SongbookLine[] {
  const byLine = new Map<number, LyricEvent[]>();
  for (const e of events) {
    const list = byLine.get(e.lineIndex);
    if (list) list.push(e);
    else byLine.set(e.lineIndex, [e]);
  }

  const raw: (LyricLine | { kind: 'marker'; label: string; start: number })[] = [];
  for (const key of [...byLine.keys()].sort((a, b) => a - b)) {
    const glyphs = byLine.get(key)!;
    const text = glyphs.map((g) => g.text).join('');
    const label = sectionLabel(text);
    if (label !== null) {
      raw.push({ kind: 'marker', label, start: glyphs[0].tick });
      continue;
    }
    if (isDecorativeLyricLine(text) || CREDIT_LINE.test(text)) continue;
    const syllables: Syllable[] = [];
    for (const g of glyphs) {
      const last = syllables[syllables.length - 1];
      if (last && last.start === g.tick) last.text += g.text;
      else syllables.push({ text: g.text, start: g.tick, end: g.tick });
    }
    raw.push({ kind: 'lyric', start: syllables[0].start, end: syllables[syllables.length - 1].start, syllables });
  }
  raw.sort((a, b) => a.start - b.start);
  while (raw[0]?.kind === 'lyric' && /^\s*(เพลง|ศิลปิน)\s/.test(raw[0].syllables.map((s) => s.text).join(''))) raw.shift();

  raw.forEach((line, i) => {
    if (line.kind !== 'lyric') return;
    const nextStart = raw[i + 1]?.start ?? Number.POSITIVE_INFINITY;
    line.syllables.forEach((s, j) => {
      const next = line.syllables[j + 1];
      s.end = next ? next.start : Math.max(s.start + 1, Math.min(nextStart, s.start + ppq));
    });
    line.end = line.syllables[line.syllables.length - 1].end;
  });

  // Merge repeated symbols only when looking for changes. Keep source IDs for carried chords.
  const changes = chords.filter((c,i) => i === 0 || c.symbol !== chords[i-1].symbol);
  const lines: SongbookLine[] = [];
  const firstChord = chords[0]?.tick ?? 0;
  const addSection = (label: string, start: number, end: number, explicit = false, beforeVocal = false) => {
    if (end <= start || !chords.length) return;
    let first = measureAt(start, ppq, meters);
    // Ignore a trailing part-beat before a full fill begins on the downbeat.
    if (!explicit && end-start>first.length && first.boundary-start<first.length &&
        first.boundary<end && !changes.some(c=>c.tick>=start && c.tick<first.boundary)) {
      start = first.boundary;
      first = measureAt(start, ppq, meters);
    }
    const previous = lines.at(-1);
    const gap = end - start;
    // A fill lives on the preceding lyric row. A pickup still sounding when
    // the next phrase begins belongs over its first word, at the original tick.
    if (previous?.kind === 'lyric' && !label && gap <= first.length && gap > 0) {
      const bar = gap === first.length;
      const fill = chordsBetween(changes, start, end);
      if (!bar && fill[0]?.tick === start && !changes.some(c => c.tick === start)) fill.shift();
      const last = fill.at(-1);
      const pickup = beforeVocal && last && end-last.tick < first.length &&
        !changes.some(c => c.tick === end);
      if (pickup) fill.pop();
      if (fill.length) {
        if (bar && !pickup) fill[fill.length-1].barEnd = true;
        previous.tail = fill;
      }
      return;
    }
    if (!explicit && gap < first.length) return;
    const list = chordsBetween(changes, start, end);
    if (!list.length) return;
    let index = 0;
    let from = start;
    let steps: InstrumentalLine['chords'] = [];
    let bars = 0;
    for (let tick = start; tick < end;) {
      const { boundary } = measureAt(tick, ppq, meters);
      const until = Math.min(boundary, end);
      if (!(until > tick)) break;
      // Repeat a held shape at each new bar, including after a signature change.
      if (index && list[index]?.tick !== tick) {
        steps.push({ tick, symbol: list[index - 1].symbol });
      }
      while (index < list.length && list[index].tick < until) {
        const cue = list[index++];
        steps.push({ tick: cue.tick, symbol: cue.symbol });
      }
      if (steps.length && until === boundary) steps[steps.length - 1].barEnd = true;
      if (++bars === 4 || until === end) {
        if (steps.length) lines.push({ kind: 'instrumental', label, start: from, end: until, chords: steps });
        label = '';
        from = until;
        bars = 0;
        steps = [];
      }
      tick = until;
    }
  };
  let cursor = Math.min(firstChord, raw[0]?.start ?? 0);
  raw.forEach((line, i) => {
    if (line.kind === 'marker') {
      const end = raw[i + 1]?.start ?? endTick;
      addSection(line.label, cursor, end, !!line.label, raw[i+1]?.kind === 'lyric');
      cursor = end;
      return;
    }
    addSection('', cursor, line.start, false, true);
    lines.push(line);
    cursor = Math.max(cursor, line.end);
  });
  // A short ending with its own chord is still playable.
  addSection('', cursor, endTick, !raw.length ||
    (endTick - cursor < measureAt(cursor, ppq, meters).length && changes.some(c => c.tick >= cursor && c.tick < endTick)));
  lines.sort((a, b) => a.start - b.start);

  let opening = -1;
  for (const [index, line] of lines.entries()) {
    if (line.kind !== 'lyric') continue;
    while (opening + 1 < chords.length && chords[opening + 1].tick <= line.start) opening++;
    const held = chords[opening];
    const cues = changes.filter(c => c.tick > line.start && c.tick < line.end);
    if (held) {
      cues.unshift(held);
      const prev = lines[index - 1];
      const lastFill = prev?.kind === 'lyric' ? prev.tail?.at(-1) : undefined;
      if (held.tick < line.start && (!prev || held.tick >= prev.end) &&
          (!lastFill || held.tick > lastFill.tick)) line.previewTick = held.tick;
    }
    const syllables = line.syllables;
    let previous: Syllable | undefined;
    let anchor = 0;
    for (const cue of cues) {
      // Pin to the closest sung cue. Never move a chord to a different word to make room.
      while (anchor + 1 < syllables.length &&
             Math.abs(syllables[anchor + 1].start - cue.tick) < Math.abs(syllables[anchor].start - cue.tick)) anchor++;
      if (cue === held) {
        while (anchor + 1 < syllables.length && !syllables[anchor].text.trim()) anchor++;
      }
      let target = syllables[anchor];
      if (target.chord) {
        // More than one change during a sustained syllable.
        target = { start: cue.tick, end: cue.tick + 1, text: '' };
        syllables.splice(++anchor, 0, target);
      }
      target.chord = cue.symbol;
      target.chordId = cue.id;
      target.chordTick = cue.tick;
      if (previous) previous.chordEnd = cue.tick;
      previous = target;
    }
    if (previous && line.tail) previous.chordEnd = line.tail[0].tick;
  }
  return lines;
}
