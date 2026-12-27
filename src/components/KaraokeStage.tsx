import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { isDecorativeLyricLine } from '../lib/lyrics';
import { chordCue } from '../lib/chordCue';
import { transposeChord } from '../lib/chords';
import { buildSongbookLines, type SongbookLine } from '../lib/songbookLines';
import type { ChordRecord, LyricEvent, MeterPoint } from '../types';

interface Props {
  events: LyricEvent[];
  chords: ChordRecord[];
  tick: number;
  diagramOpen?: boolean;
  cue?: ReturnType<typeof chordCue>;
  onChord?: (symbol: string) => void;
  ppq: number;
  meters?: MeterPoint[];
  /** Song length in ticks, so the outro runs to the end. */
  endTick: number;
  keyShift: number;
  fallbackLines?: string[];
}

const useMeasure = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** Wrap at timed syllable boundaries so the next row remains visible. */
function stageRows(lines: SongbookLine[], width: number, font: number, shift: number) {
  if (!width || !font) return lines;
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return lines;
  const rows: SongbookLine[] = [];
  for (const line of lines) {
    if (line.kind === 'instrumental') {
      let start = 0, used = line.label ? 4 * font : 0;
      ctx.font = `800 ${font * .95}px Manrope, sans-serif`;
      for (let i = 0; i < line.chords.length; i++) {
        const c = line.chords[i];
        const size = ctx.measureText(transposeChord(c.symbol, shift)).width + font * (c.barEnd ? 1.5 : .45);
        if (i > start && used + size > width) {
          rows.push({ ...line, label: start ? '' : line.label, start: start ? line.chords[start].tick : line.start,
            end: c.tick, chords: line.chords.slice(start, i) });
          start = i;
          used = 0;
        }
        used += size;
      }
      rows.push({ ...line, label: start ? '' : line.label, start: start ? line.chords[start].tick : line.start,
        chords: line.chords.slice(start) });
      continue;
    }
    let start = 0, used = 0, phrase = 0;
    const rowStart = (i: number) => Math.min(line.syllables[i].start, line.syllables[i].chordTick ?? Infinity);
    for (let i = 0; i < line.syllables.length; i++) {
      const s = line.syllables[i];
      ctx.font = `700 ${font}px "IBM Plex Sans Thai", sans-serif`;
      let size = ctx.measureText(s.text).width;
      if (s.chord) {
        ctx.font = `800 ${font * .82}px Manrope, sans-serif`;
        size = Math.max(size, ctx.measureText(transposeChord(s.chord, shift)).width + font * .42);
      }
      // Prefer a new chord or a phrase boundary to leaving one word on its own.
      if (i > start && used >= width * .35 && (s.chord || /\s$/.test(line.syllables[i-1].text))) phrase = i;
      if (i > start && used + size > width) {
        const split = phrase > start ? phrase : i;
        rows.push({ ...line, start: rowStart(start), end: rowStart(split), syllables: line.syllables.slice(start, split) });
        start = split;
        used = 0;
        i = split - 1;
        continue;
      }
      used += size + .5;
    }
    rows.push({ ...line, start: rowStart(start), syllables: line.syllables.slice(start) });
  }
  return rows;
}

export function KaraokeStage({ events, chords, tick, ppq, meters, endTick, keyShift, fallbackLines, onChord, diagramOpen, cue }: Props) {
  const stage = useRef<HTMLDivElement>(null);
  const [space, setSpace] = useState({ width: 0, font: 0 });
  useMeasure(() => {
    const node = stage.current;
    if (!node) return;
    const measure = () => {
      const width = Math.max(1, node.clientWidth - 48);
      const font = parseFloat(getComputedStyle(node).fontSize);
      setSpace(old => old.width === width && old.font === font ? old : { width, font });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [diagramOpen]);
  const chart = useMemo(() => buildSongbookLines(events, chords, ppq, endTick, meters), [events, chords, ppq, endTick, meters]);
  const lines = useMemo(() => stageRows(chart, space.width, space.font, keyShift), [chart, space, keyShift]);

  if (!lines.length) {
    const plain = (fallbackLines ?? []).filter((l) => !isDecorativeLyricLine(l)).slice(0, 2);
    return (
      <div className="karaoke" ref={stage}>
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
  const started = lines[active].start <= tick && tick < endTick;
  const current = (cue ?? chordCue(chords, tick, endTick, ppq, keyShift, meters)).current;
  // Even lines live on the top row, odd lines on the bottom row; the other row shows what comes next.
  const rowLines = [0, 1].map((row) => (active % 2 === row ? active : active + 1));

  return (
    <div className="karaoke" ref={stage}>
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
                {line.label && <span className="k-section">{line.label}</span>}
                <span className="k-chart-chords">
                  {line.chords.map((c, i) => {
                    const next = line.chords[i + 1];
                    const now = isActive && c.symbol === current?.symbol && c.tick <= tick && (!next || next.tick > tick);
                    const past = done || (isActive && !!next && next.tick <= tick);
                    return (
                      <span className="k-step" key={i}>
                        <b className={now ? 'now' : past ? 'past' : ''}>{transposeChord(c.symbol, keyShift)}</b>
                        {c.barEnd && <span className="k-slash">/</span>}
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
                        <button type="button" onClick={() => onChord?.(s.chord!)} className={`k-chord${s.chord === current?.symbol && (s.chordTick ?? s.start) <= tick && tick < (s.chordEnd ?? Infinity) && isActive ? ' hit' : ''}`}>
                          {transposeChord(s.chord, keyShift)}
                        </button>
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
