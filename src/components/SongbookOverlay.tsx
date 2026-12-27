import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChordPreview } from './ChordPreview';
import { chordCue } from '../lib/chordCue';
import type { ReactNode } from 'react';
import { LyricRow } from './LyricRow';
import {
  ChevronDown, Crosshair, Drum, Guitar, Maximize2, Music4, Pause, Play,
  SlidersHorizontal, Volume2, VolumeX, X
} from 'lucide-react';
import { transposeChord } from '../lib/chords';
import { isDecorativeLyricLine } from '../lib/lyrics';
import { stageRows } from './KaraokeStage';
import { buildSongbookLines, displayStart, type SongbookLine } from '../lib/songbookLines';
import type { ChordRecord, LyricEvent, MeterPoint } from '../types';

export type SongbookMuteKey = 'drums' | 'bass' | 'guitar' | 'other';

interface Props {
  open: boolean;
  songId: string;
  title: string;
  artist?: string;
  events: LyricEvent[];
  chords: ChordRecord[];
  tick: number;
  onChord?: (symbol: string) => void;
  box?: ReactNode;
  cue?: ReturnType<typeof chordCue>;
  ppq: number;
  meters?: MeterPoint[];
  endTick: number;
  keyShift: number;
  fallbackLines?: string[];
  playing: boolean;
  muted: boolean;
  groupMute: Record<SongbookMuteKey, boolean>;
  onClose: () => void;
  onTogglePlay: () => void;
  onToggleMute: () => void;
  onToggleGroup: (key: SongbookMuteKey) => void;
  onSeekPlay: (tick: number) => void;
}

const GROUP_OPTS: { key: SongbookMuteKey; label: string; icon: typeof Drum }[] = [
  { key: 'drums', label: 'กลอง', icon: Drum },
  { key: 'bass', label: 'เบส', icon: Guitar },
  { key: 'guitar', label: 'กีตาร์', icon: Guitar },
  { key: 'other', label: 'อื่น ๆ', icon: Music4 }
];

export function SongbookOverlay({
  open,
  songId,
  title,
  artist,
  events,
  chords,
  tick,
  ppq,
  meters,
  endTick,
  keyShift,
  fallbackLines,
  playing,
  muted,
  groupMute,
  onClose,
  onTogglePlay,
  onToggleMute,
  onToggleGroup,
  onSeekPlay, cue, box, onChord
}: Props) {
  const hasChords = chords.length > 0;
  const [follow, setFollow] = useState(hasChords);
  const [groupsOpen, setGroupsOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<(HTMLDivElement | null)[]>([]);
  const ignoreScrollUntil = useRef(0);
  const userScrolling = useRef(false);
  const seekRef = useRef(onSeekPlay);
  seekRef.current = onSeekPlay;
  const seek = useCallback((at: number) => {
    userScrolling.current = false;
    setFollow(true);
    seekRef.current(at);
  }, []);
  const mutedGroupCount = GROUP_OPTS.filter((g) => groupMute[g.key]).length;

  const chart = useMemo<SongbookLine[]>(() => {
    if (!open) return [];
    const built = buildSongbookLines(events, chords, ppq, endTick, meters);
    if (built.length) return built;
    return (fallbackLines ?? [])
      .filter((l) => !isDecorativeLyricLine(l))
      .map((text, i) => ({
        kind: 'lyric' as const,
        start: i,
        end: i + 1,
        syllables: [{ text, start: i, end: i + 1 }]
      }));
  }, [open, events, chords, ppq, endTick, meters, fallbackLines]);

  // Measure the actual sheet so every wrapped row can show its opening shape.
  const [space, setSpace] = useState({ width: 0, font: 0 });
  useLayoutEffect(() => {
    const sheet = scrollRef.current?.querySelector<HTMLElement>('.sb-sheet');
    if (!open || !sheet) return;
    const measure = () => {
      const sample = sheet.querySelector<HTMLElement>('.sb-lyric');
      if (!sample) return;
      const width = Math.max(1, sample.clientWidth - 12);
      const font = parseFloat(getComputedStyle(sample).fontSize);
      setSpace(old => old.width === width && old.font === font ? old : { width, font });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(sheet);
    const fonts = sheet.ownerDocument.fonts;
    const refresh = () => setSpace(old => ({ ...old }));
    fonts.addEventListener('loadingdone', refresh);
    return () => {
      fonts.removeEventListener('loadingdone', refresh);
      observer.disconnect();
    };
  }, [open, chart]);
  const lines = useMemo(() => stageRows(chart, space.width, space.font, keyShift, true), [chart, space, keyShift]);
  let active = 0;
  for (let i = 0; i < lines.length; i++) {
    if (displayStart(lines[i]) <= tick) active = i;
    else break;
  }
  const current = (cue ?? chordCue(chords, tick, endTick, ppq, keyShift, meters)).current;
  const started = tick < endTick && lines.length > 0 && displayStart(lines[active]) <= tick && (events.length > 0 || lines[active].kind === 'instrumental');

  useEffect(() => {
    if (!open) return;
    setFollow(hasChords);
    setGroupsOpen(false);
  }, [open, hasChords]);

  useEffect(() => {
    if (!open) return;
    userScrolling.current = false;
    setFollow(hasChords);
    setGroupsOpen(false);
    const scroller = scrollRef.current;
    if (scroller) {
      ignoreScrollUntil.current = performance.now() + 200;
      scroller.scrollTop = 0;
    }
  }, [songId, open, hasChords]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (groupsOpen) { setGroupsOpen(false); return; }
        onClose();
      }
      if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); onTogglePlay(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, groupsOpen, onClose, onTogglePlay]);

  useEffect(() => {
    if (!open || !follow || !started || userScrolling.current) return;
    const scroller = scrollRef.current;
    const el = lineRefs.current[active];
    if (!scroller || !el) return;
    const scrollerRect = scroller.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const targetTop = scrollerRect.top + scrollerRect.height * 0.32;
    const delta = elRect.top - targetTop;
    if (Math.abs(delta) < 12) return;
    ignoreScrollUntil.current = performance.now() + 120;
    scroller.scrollTop += delta;
  }, [open, follow, active, started]);

  if (!open) return null;

  return (
    <div className="songbook-overlay" role="dialog" aria-modal="true" aria-label="เนื้อและคอร์ดเต็มจอ">
      <header className="sb-toolbar">
        <div className="sb-title">
          <strong>{title}</strong>
          {artist ? <span>{artist}</span> : null}
        </div>
        <div className="sb-controls" role="toolbar" aria-label="ควบคุมโหมดเนื้อคอร์ด">
          <button type="button" className="sb-btn primary" onClick={onTogglePlay} aria-label={playing ? 'พัก' : 'เล่น'}>
            {playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
          </button>
          <button type="button" className={`sb-btn${muted ? ' on' : ''}`} onClick={onToggleMute} aria-label={muted ? 'เปิดเสียง' : 'ปิดเสียง'} aria-pressed={muted}>
            {muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
          </button>
          <div className="sb-group-wrap">
            <button
              type="button"
              className={`sb-btn${groupsOpen || mutedGroupCount ? ' on' : ''}`}
              onClick={() => setGroupsOpen((v) => !v)}
              aria-label="กลุ่มเสียงแทร็ก"
              aria-expanded={groupsOpen}
            >
              <SlidersHorizontal size={18} />
              <ChevronDown size={12} className="sb-caret" />
            </button>
            {groupsOpen && (
              <div className="sb-group-menu" role="menu" aria-label="กลุ่มเสียงแทร็ก">
                <p className="sb-group-head">กลุ่มเสียง</p>
                {GROUP_OPTS.map(({ key, label, icon: Icon }) => {
                  const off = groupMute[key];
                  return (
                    <button
                      key={key}
                      type="button"
                      role="menuitemcheckbox"
                      aria-checked={!off}
                      className={`sb-group-item${off ? ' off' : ''}`}
                      onClick={() => onToggleGroup(key)}
                    >
                      <Icon size={16} />
                      <span>{label}</span>
                      <em>{off ? 'ปิด' : 'เปิด'}</em>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <button
            type="button"
            className={`sb-btn${follow ? ' on' : ''}`}
            onClick={() => { userScrolling.current = false; setFollow(true); }}
            aria-label="ตามเพลง"
            aria-pressed={follow}
            disabled={!hasChords && !events.length}
          >
            <Crosshair size={18} />
          </button>
          <button type="button" className="sb-btn" onClick={onClose} aria-label="ปิด">
            <X size={18} />
          </button>
        </div>
      </header>
      {cue && onChord && (cue.shape || cue.next || box) && <div className="sb-cues">
        <ChordPreview cue={cue} select={onChord} />{box}
      </div>}

      <div
        className="sb-scroll"
        ref={scrollRef}
        onScroll={() => {
          if (performance.now() < ignoreScrollUntil.current) return;
          if (!follow) return;
          userScrolling.current = true;
          setFollow(false);
        }}
        onClick={() => { if (groupsOpen) setGroupsOpen(false); }}
      >
        <div className="sb-sheet">
          {lines.map((line, idx) => {
            const isActive = started && idx === active;
            return <SheetRow key={idx} idx={idx} line={line} lineRefs={lineRefs}
              isActive={isActive} done={started && idx < active} tick={isActive ? tick : 0}
              current={isActive ? current?.symbol : undefined} keyShift={keyShift}
              onChord={onChord} seek={seek} />;
          })}
          <div className="sb-end-pad" aria-hidden="true" />
        </div>
      </div>
    </div>
  );
}

// The playback clock changes every frame. Inactive rows only need to render
// on layout, key or active-line transitions.
const SheetRow = memo(function SheetRow({idx,line,lineRefs,isActive,done,tick,current,keyShift,onChord,seek}: {
  idx:number; line:SongbookLine; lineRefs:{current:(HTMLDivElement | null)[]};
  isActive:boolean; done:boolean; tick:number; current?:string; keyShift:number;
  onChord?:Props['onChord']; seek:(tick:number)=>void;
}) {
  return (
    <div
      className={`sb-line${isActive ? ' active' : ''}${done ? ' past' : ''}${line.kind === 'instrumental' ? ' instrumental' : ''}`}
      ref={(node) => { lineRefs.current[idx] = node; }}
    >
      <button className="sb-seek" type="button" aria-label={`เล่นจากบรรทัด ${idx+1}`} onClick={() => {
        seek(line.start);
      }} />
      {line.kind === 'instrumental' ? (
        <div className="sb-chart">
          {line.label && <span className="sb-section">{line.label}</span>}
          <span className="sb-chart-chords">
            {line.chords.map((c, i) => {
              const next = line.chords[i + 1];
              const now = isActive && c.symbol === current && c.tick <= tick && (!next || next.tick > tick);
              return (
                <span key={i} className={`sb-step${now ? ' now' : ''}`}>
                  <b>{transposeChord(c.symbol, keyShift)}</b>
                  {c.barEnd && <span className="sb-slash">/</span>}
                </span>
              );
            })}
          </span>
        </div>
      ) : (
        <div className={`sb-lyric${isActive ? ' singing' : done ? ' past' : ' waiting'}`}>
          <LyricRow line={line} prefix="sb" tick={tick} active={isActive} done={done}
            current={current} shift={keyShift} onChord={onChord} />
        </div>
      )}
    </div>
  );
});

export function SongbookOpenButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="heart lg" onClick={onClick} disabled={disabled} aria-label="ดูเนื้อและคอร์ดเต็มจอ" title="เนื้อ + คอร์ดเต็มจอ">
      <Maximize2 size={18} />
    </button>
  );
}
