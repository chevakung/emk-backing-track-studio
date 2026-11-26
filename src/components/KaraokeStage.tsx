import { useMemo } from 'react';
import type { CSSProperties } from 'react';
import { isDecorativeLyricLine } from '../lib/lyrics';
import { transposeChord } from '../lib/chords';
import type { ChordRecord, LyricEvent } from '../types';

interface Syllable {
  text: string;
  start: number;
  end: number;
  chord?: string;
}

interface LyricLine {
  kind: 'lyric';
  start: number;
  end: number;
  syllables: Syllable[];
}

/** A part without singing (intro, solo, interlude, outro): shown as a songbook chord chart. */
interface InstrumentalLine {
  kind: 'instrumental';
  label: string;
  start: number;
  end: number;
  chords: { symbol: string; tick: number }[];
}

type KaraokeLine = LyricLine | InstrumentalLine;

interface Props {
  events: LyricEvent[];
  chords: ChordRecord[];
  tick: number;
  ppq: number;
  /** Song length in ticks, so the outro runs to the end. */
  endTick: number;
  keyShift: number;
  fallbackLines?: string[];
}

const ZERO_WIDTH = /[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/g;
const NARROW = /[\s.,:;!'"|()\-ilI\u0E32\u0E40-\u0E44]/;

/** Section markers karaoke authors write in place of lyrics. */
const SECTION_WORDS: [RegExp, string][] = [
  [/^(intro|อินโทร)|(intro|อินโทร)$/i, 'Intro'],
  [/^(solo|โซโล)|(solo|โซโล่?)$/i, 'Solo'],
  [/^(outro|ending|เอาท์โทร)|(outro|ending|เอาท์โทร)$|^จบ(เพลง)?$/i, 'Outro'],
  [/^(interlude|instrumental|music|ดนตรี)|(interlude|instrumental|music|ดนตรี)$/i, 'Instrumental']
];
/** Opening credit lines: "<<RS Promotion>>", "GMM Grammy", phone numbers, a lone key name. */
const CREDIT_LINE = /^\s*(<<.*>>|>>.*<<)\s*$|^\s*(song|art|artist)\s*:|grammy|promotion|records|ติดต่อ|โทร|\d{2,}-\d{3,}|^\s*[A-G][#b]?m?\s*$/i;
/** A pause between sung lines at least this many beats long becomes its own section. */
const MIN_GAP_BEATS = 6;

/** Label when the line is a section marker or only dots/arrows; null for a sung line. */
function sectionLabel(text: string): string | null {
  const bare = text.replace(/[.\s<>:_\-*=~]+/g, '');
  for (const [re, label] of SECTION_WORDS) if (re.test(bare) && bare.length <= 24) return label;
  // Dots, arrows, or a count-in such as "4...5...6>>".
  return bare.replace(/\d/g, '').length === 0 ? '' : null;
}

/** Chords sounding in [start, end): the one held over from before, then every change; repeats merged. */
function chordsBetween(chords: ChordRecord[], start: number, end: number) {
  const out: { symbol: string; tick: number }[] = [];
  const opening = [...chords].reverse().find((c) => c.tick <= start);
  if (opening) out.push({ symbol: opening.symbol, tick: start });
  for (const c of chords) {
    if (c.tick <= start || c.tick >= end) continue;
    if (out[out.length - 1]?.symbol === c.symbol) continue;
    out.push({ symbol: c.symbol, tick: c.tick });
  }
  return out;
}

/** Group glyphs into syllables and lines, add instrumental sections, and pin chords above syllables. */
function buildLines(events: LyricEvent[], chords: ChordRecord[], ppq: number, endTick: number): KaraokeLine[] {
  const byLine = new Map<number, LyricEvent[]>();
  for (const e of events) {
    const list = byLine.get(e.lineIndex);
    if (list) list.push(e);
    else byLine.set(e.lineIndex, [e]);
  }

  // 1) Lines from the lyric file, in time order. Marker lines ("...Intro...") become sections.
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
  // Anything before an opening "Intro"/"ดนตรี" marker is title or credit text, not singing.
  const opening = raw.findIndex((l) => l.kind === 'marker');
  if (opening > 0 && opening <= 3) raw.splice(0, opening);
  while (raw[0]?.kind === 'lyric' && /^\s*(เพลง|ศิลปิน)\s/.test(raw[0].syllables.map((s) => s.text).join(''))) raw.shift();

  // 2) Syllable ends: next syllable, or one beat (never past the next line).
  raw.forEach((line, i) => {
    if (line.kind !== 'lyric') return;
    const nextStart = raw[i + 1]?.start ?? Number.POSITIVE_INFINITY;
    line.syllables.forEach((s, j) => {
      const next = line.syllables[j + 1];
      s.end = next ? next.start : Math.max(s.start + 1, Math.min(nextStart, s.start + ppq));
    });
    line.end = line.syllables[line.syllables.length - 1].end;
  });

  // 3) Sections: marker lines, plus intro / breaks / outro where nothing is sung for a while.
  const lines: KaraokeLine[] = [];
  const firstChord = chords[0]?.tick ?? 0;
  const addSection = (label: string, start: number, end: number) => {
    if (end - start < ppq) return;
    const list = chordsBetween(chords, start, end);
    if (list.length) lines.push({ kind: 'instrumental', label, start, end, chords: list });
  };
  let cursor = Math.min(firstChord, raw[0]?.start ?? 0);
  raw.forEach((line, i) => {
    const isFirst = !lines.some((l) => l.kind === 'lyric');
    if (line.kind === 'marker') {
      if (lines.length && line.start < cursor) return;
      const nextLyric = raw.slice(i + 1).find((l) => l.kind === 'lyric');
      const start = Math.min(line.start, Math.max(cursor, 0));
      const end = nextLyric?.start ?? endTick;
      // Plain dots are often just a short count-in before the vocal; only a long run is a section.
      if (!line.label && end - start < MIN_GAP_BEATS * ppq) return;
      // Generic "music" markers before the first or after the last sung line are the intro / outro.
      const generic = !line.label || line.label === 'Instrumental';
      const label = !generic ? line.label : isFirst ? 'Intro' : nextLyric ? 'Instrumental' : 'Outro';
      addSection(label, isFirst ? Math.min(start, firstChord) : start, end);
      cursor = end;
      return;
    }
    if (line.start - cursor >= MIN_GAP_BEATS * ppq) addSection(isFirst ? 'Intro' : 'Instrumental', cursor, line.start);
    lines.push(line);
    cursor = Math.max(cursor, line.end);
  });
  if (endTick - cursor >= MIN_GAP_BEATS * ppq) addSection('Outro', cursor, endTick);
  lines.sort((a, b) => a.start - b.start);

  // 4) Pin chords above the syllable they land on.
  for (const line of lines) {
    if (line.kind !== 'lyric') continue;
    // Horizontal position of each syllable, counted in visible characters (Thai marks above/below take no width).
    const offsets: number[] = [];
    let width = 0;
    for (const s of line.syllables) {
      offsets.push(width);
      for (const ch of s.text.replace(ZERO_WIDTH, '')) width += NARROW.test(ch) ? 0.45 : 1;
    }
    // Room a chord label needs before the next label may start (labels are set smaller than the lyric).
    const room = (symbol: string) => Math.ceil(symbol.length * 0.8) + 1;

    const placed: { at: number; symbol: string; carried: boolean }[] = [];
    const opening = [...chords].reverse().find((c) => c.tick <= line.start);
    if (opening) placed.push({ at: 0, symbol: opening.symbol, carried: true });
    for (const c of chords) {
      if (c.tick <= line.start || c.tick >= line.end) continue;
      const prev = placed[placed.length - 1];
      if (prev && prev.symbol === c.symbol) continue;
      let at = 0;
      for (let j = 0; j < line.syllables.length; j++) {
        if (line.syllables[j].start <= c.tick) at = j;
        else break;
      }
      if (prev && offsets[at] - offsets[prev.at] < room(prev.symbol)) {
        if (prev.carried) {
          // A new chord starts right at the head of the line: the held-over chord would only collide with it.
          placed.pop();
        } else {
          // Two real changes too close together: slide the later one right until it is clear.
          while (at < line.syllables.length && offsets[at] - offsets[prev.at] < room(prev.symbol)) at++;
          if (at >= line.syllables.length) continue;
        }
      }
      placed.push({ at, symbol: c.symbol, carried: false });
    }
    for (const p of placed) line.syllables[p.at].chord = p.symbol;
  }
  return lines;
}

export function KaraokeStage({ events, chords, tick, ppq, endTick, keyShift, fallbackLines }: Props) {
  const lines = useMemo(() => buildLines(events, chords, ppq, endTick), [events, chords, ppq, endTick]);

  if (!lines.length) {
    const plain = (fallbackLines ?? []).filter((l) => !isDecorativeLyricLine(l)).slice(0, 2);
    return (
      <div className="karaoke">
        {[0, 1].map((row) => (
          <div className="k-row waiting" key={row}>
            <div className="k-line">{plain[row] ?? '\u00a0'}</div>
          </div>
        ))}
      </div>
    );
  }

  // Line being played = last line that has started (line 0 waits before the song reaches it).
  let active = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].start <= tick) active = i;
    else break;
  }
  const started = lines[active].start <= tick;
  // Even lines live on the top row, odd lines on the bottom row; the other row shows what comes next.
  const rowLines = [0, 1].map((row) => (active % 2 === row ? active : active + 1));

  return (
    <div className="karaoke">
      {rowLines.map((lineIdx, row) => {
        const line = lines[lineIdx];
        const isActive = lineIdx === active && started;
        const done = lineIdx < active;
        return (
          <div className={`k-row ${isActive ? 'singing' : 'waiting'}${line?.kind === 'instrumental' ? ' instrumental' : ''}`} key={row}>
            <span className="k-marker">{isActive ? '▶' : ''}</span>
            {!line ? (
              <div className="k-line">{'\u00a0'}</div>
            ) : line.kind === 'instrumental' ? (
              <div className="k-chart" key={lineIdx}>
                <span className="k-section">{line.label}</span>
                <span className="k-chart-chords">
                  {line.chords.map((c, i) => {
                    const next = line.chords[i + 1];
                    const now = isActive && c.tick <= tick && (!next || next.tick > tick);
                    const past = done || (isActive && !!next && next.tick <= tick);
                    return (
                      <span className="k-step" key={i}>
                        {i > 0 && <span className="k-slash">/</span>}
                        <b className={now ? 'now' : past ? 'past' : ''}>{transposeChord(c.symbol, keyShift)}</b>
                      </span>
                    );
                  })}
                </span>
              </div>
            ) : (
              <div className="k-line" key={lineIdx}>
                {line.syllables.map((s, i) => {
                  const span = Math.max(1, s.end - s.start);
                  const wipe = done ? 1 : Math.max(0, Math.min(1, (tick - s.start) / span));
                  return (
                    <span className="k-syl" key={i}>
                      {s.chord && (
                        <i className={`k-chord${s.start <= tick && isActive ? ' hit' : ''}`}>
                          {transposeChord(s.chord, keyShift)}
                        </i>
                      )}
                      <span className="k-text" style={{ '--wipe': `${(wipe * 100).toFixed(1)}%` } as CSSProperties}>
                        {s.text}
                      </span>
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
