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
  start: number;
  end: number;
  syllables: Syllable[];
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
function chordsBetween(chords: ChordRecord[], start: number, end: number) {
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

  // Lyrics mark changes only. Instrumental bars still need a held shape on each downbeat.
  const changes = chords.filter((c,i) => i === 0 || c.symbol !== chords[i-1].symbol);
  const lines: SongbookLine[] = [];
  const firstChord = chords[0]?.tick ?? 0;
  const addSection = (label: string, start: number, end: number, explicit = false) => {
    if (end <= start || !chords.length) return;
    const first = measureAt(start, ppq, meters);
    // Avoid inserting charts into short breaths between sung lines.
    if (!explicit && end - start < first.length &&
        !changes.some(c => c.tick >= start && c.tick < end)) return;
    // The final sung syllable may end just before the next downbeat. A held
    // lyric chord in that tail is not another instrumental measure.
    if (!explicit && first.boundary - start < first.length && first.boundary < end &&
        !changes.some(c => c.tick >= start && c.tick < first.boundary)) start = first.boundary;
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
      addSection(line.label, cursor, end, true);
      cursor = end;
      return;
    }
    addSection('', cursor, line.start, i === 0);
    lines.push(line);
    cursor = Math.max(cursor, line.end);
  });
  addSection('', cursor, endTick, !raw.length);
  lines.sort((a, b) => a.start - b.start);

  for (const line of lines) {
    if (line.kind !== 'lyric') continue;
    const cues = changes.filter(c => c.tick >= line.start && c.tick < line.end);
    const syllables = line.syllables;
    let previous: Syllable | undefined;
    let anchor = 0;
    for (const cue of cues) {
      // Pin to the closest sung cue. Never move a chord to a different word to make room.
      while (anchor + 1 < syllables.length &&
             Math.abs(syllables[anchor + 1].start - cue.tick) < Math.abs(syllables[anchor].start - cue.tick)) anchor++;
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
  }
  return lines;
}
