import type { TempoPoint } from '../types';

/** Convert playback seconds to MIDI ticks using the song's tempo map. */
export function secondsToTicks(seconds: number, ppq: number, tempoMap: TempoPoint[] | undefined, fallbackBpm = 120): number {
  const map = tempoMap?.length ? tempoMap : [{ tick: 0, bpm: fallbackBpm || 120 }];
  let elapsed = 0;
  let tick = 0;
  // MIDI defaults to 120 BPM until the first explicit tempo event.
  let bpm = map[0].tick > 0 ? 120 : map[0].bpm || 120;
  for (const point of map) {
    if (point.tick > tick) {
      const segment = ((point.tick - tick) / ppq) * (60 / bpm);
      if (elapsed + segment >= seconds) break;
      elapsed += segment;
      tick = point.tick;
    }
    bpm = point.bpm || bpm;
  }
  return tick + (seconds - elapsed) * (bpm / 60) * ppq;
}

/** Inverse of {@link secondsToTicks}. */
export function ticksToSeconds(targetTick: number, ppq: number, tempoMap: TempoPoint[] | undefined, fallbackBpm = 120): number {
  const map = tempoMap?.length ? tempoMap : [{ tick: 0, bpm: fallbackBpm || 120 }];
  let seconds = 0;
  let tick = 0;
  // MIDI defaults to 120 BPM until the first explicit tempo event.
  let bpm = map[0].tick > 0 ? 120 : map[0].bpm || 120;
  for (const point of map) {
    if (point.tick >= targetTick) break;
    if (point.tick > tick) {
      seconds += ((point.tick - tick) / ppq) * (60 / bpm);
      tick = point.tick;
    }
    bpm = point.bpm || bpm;
  }
  return seconds + ((targetTick - tick) / ppq) * (60 / bpm);
}
