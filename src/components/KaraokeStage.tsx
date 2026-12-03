import { useMemo } from 'react';
import type { CSSProperties } from 'react';
import { isDecorativeLyricLine } from '../lib/lyrics';
import { transposeChord } from '../lib/chords';
import { buildSongbookLines } from '../lib/songbookLines';
import type { ChordRecord, LyricEvent } from '../types';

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

export function KaraokeStage({ events, chords, tick, ppq, endTick, keyShift, fallbackLines }: Props) {
  const lines = useMemo(() => buildSongbookLines(events, chords, ppq, endTick), [events, chords, ppq, endTick]);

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
