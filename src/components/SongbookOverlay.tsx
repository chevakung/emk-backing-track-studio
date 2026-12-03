import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { ChevronDown, Crosshair, Drum, Guitar, Maximize2, Music4, Pause, Play, SlidersHorizontal, Volume2, VolumeX, X } from 'lucide-react';
import { transposeChord } from '../lib/chords';
import { isDecorativeLyricLine } from '../lib/lyrics';
import { buildSongbookLines } from '../lib/songbookLines';
import type { ChordRecord, LyricEvent } from '../types';

export type SongbookMuteKey = 'drums' | 'bass' | 'guitar' | 'other';

interface Props {
  open: boolean;
  /** When the queue advances, reset scroll/follow to the intro of this song. */
  songId: string;
  title: string;
  artist?: string;
  events: LyricEvent[];
  chords: ChordRecord[];
  tick: number;
  ppq: number;
  endTick: number;
  keyShift: number;
  fallbackLines?: string[];
  playing: boolean;
  muted: boolean;
  /** Live group mutes (true = silenced). */
  groupMute: Record<SongbookMuteKey, boolean>;
  onClose: () => void;
  onTogglePlay: () => void;
  onToggleMute: () => void;
  onToggleGroup: (key: SongbookMuteKey) => void;
  /** Seek to tick and start playback. */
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
  onSeekPlay
}: Props) {
  const hasChords = chords.length > 0;
  const [follow, setFollow] = useState(hasChords);
  const [groupsOpen, setGroupsOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const ignoreScrollUntil = useRef(0);
  const userScrolling = useRef(false);
  const mutedGroupCount = GROUP_OPTS.filter((g) => groupMute[g.key]).length;

  const lines = useMemo(() => {
    const built = buildSongbookLines(events, chords, ppq, endTick);
    if (built.length) return built;
    return (fallbackLines ?? [])
      .filter((l) => !isDecorativeLyricLine(l))
      .map((text, i) => ({
        kind: 'lyric' as const,
        start: i,
        end: i + 1,
        syllables: [{ text, start: i, end: i + 1, chord: undefined as string | undefined }]
      }));
  }, [events, chords, ppq, endTick, fallbackLines]);

  let active = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].start <= tick) active = i;
    else break;
  }
  const started = lines.length > 0 && lines[active].start <= tick && events.length > 0;

  useEffect(() => {
    if (!open) return;
    setFollow(hasChords);
    setGroupsOpen(false);
  }, [open, hasChords]);

  // Next queue song (or any song swap): jump back to intro and resume follow.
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
      if (e.key === ' ') { e.preventDefault(); onTogglePlay(); }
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
              aria-haspopup="menu"
              title="เปิด/ปิดกลุ่มเสียง"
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
            title="เลื่อนตามไฮไลต์"
            disabled={!hasChords && !events.length}
          >
            <Crosshair size={18} />
          </button>
          <button type="button" className="sb-btn" onClick={onClose} aria-label="ปิด">
            <X size={18} />
          </button>
        </div>
      </header>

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
            const done = started && idx < active;
            return (
              <button
                type="button"
                key={idx}
                className={`sb-line${isActive ? ' active' : ''}${done ? ' past' : ''}${line.kind === 'instrumental' ? ' instrumental' : ''}`}
                ref={(node) => { lineRefs.current[idx] = node; }}
                onClick={() => {
                  userScrolling.current = false;
                  setFollow(true);
                  onSeekPlay(line.start);
                }}
              >
                {line.kind === 'instrumental' ? (
                  <div className="sb-chart">
                    <span className="sb-section">{line.label}</span>
                    <span className="sb-chart-chords">
                      {line.chords.map((c, i) => {
                        const next = line.chords[i + 1];
                        const now = isActive && c.tick <= tick && (!next || next.tick > tick);
                        return (
                          <span key={i} className={`sb-step${now ? ' now' : ''}`}>
                            {i > 0 ? <span className="sb-slash">|</span> : null}
                            <b>{transposeChord(c.symbol, keyShift)}</b>
                          </span>
                        );
                      })}
                    </span>
                  </div>
                ) : (
                  <div className={`sb-lyric${isActive ? ' singing' : done ? ' past' : ' waiting'}`}>
                    {line.syllables.map((s, i) => {
                      const span = Math.max(1, s.end - s.start);
                      const wipe = done ? 1 : isActive ? Math.max(0, Math.min(1, (tick - s.start) / span)) : 0;
                      return (
                        <span className="sb-syl" key={i}>
                          {s.chord ? (
                            <i className={`sb-chord${isActive && s.start <= tick ? ' hit' : ''}`}>
                              {transposeChord(s.chord, keyShift)}
                            </i>
                          ) : null}
                          <span
                            className="sb-text"
                            style={{ '--wipe': `${(wipe * 100).toFixed(1)}%` } as CSSProperties}
                          >
                            {s.text}
                          </span>
                        </span>
                      );
                    })}
                  </div>
                )}
              </button>
            );
          })}
          {!lines.length && <p className="sb-empty">ไม่มีเนื้อเพลงในไฟล์นี้</p>}
        </div>
      </div>
    </div>
  );
}

/** Compact trigger for the stage toolbar. */
export function SongbookOpenButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="heart lg" onClick={onClick} disabled={disabled} aria-label="ดูเนื้อและคอร์ดเต็มจอ" title="เนื้อ + คอร์ดเต็มจอ">
      <Maximize2 size={18} />
    </button>
  );
}
