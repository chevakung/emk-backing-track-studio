import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { LyricRow, wrapLyrics } from './LyricRow';
import { isDecorativeLyricLine } from '../lib/lyrics';
import { chordCue } from '../lib/chordCue';
import { transposeChord } from '../lib/chords';
import { buildSongbookLines, displayStart, type SongbookLine } from '../lib/songbookLines';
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
export function stageRows(lines: SongbookLine[], width: number, font: number, shift: number, songbook = false) {
  if (!width || !font) return lines;
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return lines;
  const rows: SongbookLine[] = [];
  // Local to one layout pass and font size. Never cache across font loads.
  const widths = new Map<string,number>();
  for (const line of lines) {
    if (line.kind === 'instrumental') {
      if (songbook) { rows.push(line); continue; }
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
    rows.push(...wrapLyrics(line, ctx, width, font, shift, songbook, widths));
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
    const fonts = node.ownerDocument.fonts;
    const refresh = () => setSpace(old => ({ ...old }));
    fonts.addEventListener('loadingdone', refresh);
    return () => {
      fonts.removeEventListener('loadingdone', refresh);
      observer.disconnect();
    };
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
    if (displayStart(lines[i]) <= tick) active = i;
    else break;
  }
  const started = displayStart(lines[active]) <= tick && tick < endTick;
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
                <LyricRow line={line} prefix="k" tick={tick} active={isActive} done={done}
                  current={current?.symbol} shift={keyShift} onChord={onChord} />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
