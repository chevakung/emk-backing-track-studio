import { ChevronDown, ChevronRight, SlidersHorizontal, Volume2, VolumeX } from 'lucide-react';
import type { TrackMix } from '../types';

export type LiveMuteKey = 'drums' | 'bass' | 'guitar' | 'other';
export const isMelodyGuideTrack = (t: TrackMix) => !t.drumCategory && t.channels.includes(8);

export function liveBucket(track: TrackMix): LiveMuteKey | 'melody' {
  if (isMelodyGuideTrack(track)) return 'melody';
  if (track.family === 'Drums') return 'drums';
  if (track.family === 'Bass') return 'bass';
  if (track.family === 'Guitar') return 'guitar';
  return 'other';
}

const labels = { guitar: 'กีตาร์', bass: 'เบส', drums: 'กลอง', melody: 'เมโลดี้', other: 'อื่น ๆ' };

interface Props {
  tracks: TrackMix[];
  live: Record<LiveMuteKey, boolean>;
  expanded: boolean;
  onExpand: () => void;
  onLive: (key: LiveMuteKey) => void;
  onGuide: (muted: boolean) => void;
}

export function MixerStrip({ tracks, live, expanded, onExpand, onLive, onGuide }: Props) {
  const available = new Set(tracks.map(liveBucket));
  const mutedGuide = tracks.filter(isMelodyGuideTrack).every(t => t.muted);
  return (
    <section className="quick-mixer" aria-label="มิกเซอร์ด่วน">
      <button type="button" className="mixer-expand" aria-expanded={expanded}
        aria-controls="mixer-details" onClick={onExpand}>
        <SlidersHorizontal size={17} /> มิกเซอร์
        {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
      </button>
      <div className="quick-mute-row">
        {(Object.keys(labels) as (keyof typeof labels)[]).filter(k => available.has(k)).map(key => {
          const off = key === 'melody' ? mutedGuide : live[key];
          const label = labels[key];
          const scope = key === 'melody' ? 'เพลงนี้' : 'ล็อกทุกเพลง';
          return (
            <button type="button" key={key} className={off ? 'quick-mute off' : 'quick-mute'}
              aria-pressed={off} aria-label={`ปิดเสียง${label} (${scope})`}
              title={`${off ? 'เปิด' : 'ปิด'}เสียง${label} (${scope})`}
              onClick={() => key === 'melody' ? onGuide(!off) : onLive(key)}>
              {off ? <VolumeX size={17} /> : <Volume2 size={17} />}
              <span>{label}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
