import { parseMidi, writeMidi } from 'midi-file';
import type { MidiData, MidiEvent } from 'midi-file';

/**
 * Re-route a MIDI file so every mixer track plays on its own synthesizer channel.
 *
 * Karaoke MIDIs often put several tracks on one MIDI channel, so a per-channel fader
 * would move all of them together. Here each track (same split rule as @tonejs/midi:
 * one track per [program, channel] inside each file track) gets a private channel;
 * when the 16 channels of a port run out, further tracks go to extra MIDI ports
 * (channel = port * 16 + n), which the synthesizer exposes as channels 16, 17, ...
 *
 * Notes go only to their own track's channel. Every other channel message (program,
 * controllers, pitch bend) is copied to all channels that came from the same original
 * channel, so the song sounds exactly as before.
 */

export interface RoutedMidi {
  bytes: ArrayBuffer;
  /**
   * Mixer key -> synthesizer channel.
   * A normal track uses its index ("3"); a drum piece uses "drum:kick", "drum:snare", ...
   */
  trackChannels: Map<string, number>;
  /** Channels that must be switched to a drum kit (pieces split off channel 10). */
  drumChannels: number[];
  /** Track indices that still share a channel because no free channel was left. */
  sharedTracks: number[];
  channelCount: number;
}

/** Pieces of a drum kit, in mixer order. Only pieces a song actually plays are shown. */
export const DRUM_CATEGORIES: { id: string; name: string; notes: number[] }[] = [
  { id: 'kick', name: 'Kick', notes: [35, 36] },
  { id: 'snare', name: 'Snare', notes: [37, 38, 39, 40] },
  { id: 'hihat', name: 'Hi-Hat', notes: [42, 44, 46] },
  { id: 'tom', name: 'Tom', notes: [41, 43, 45, 47, 48, 50] },
  { id: 'cymbal', name: 'Cymbal', notes: [49, 51, 52, 53, 55, 57, 59] },
  { id: 'other', name: 'Percussion', notes: [] }
];

const CATEGORY_BY_NOTE = new Map<number, string>(DRUM_CATEGORIES.flatMap((c) => c.notes.map((n) => [n, c.id] as const)));

/** GM drum-map piece for a note; anything outside the groups above is "อื่น ๆ". */
export function drumCategoryOf(note: number): string {
  return CATEGORY_BY_NOTE.get(note) ?? 'other';
}

const MAX_PORTS = 4;
const DRUM_CHANNEL = 9;

type ChannelEvent = MidiEvent & { channel: number };
interface Timed {
  abs: number;
  order: number;
  event: MidiEvent;
}
interface Unit {
  channel?: number;
  hasNotes: boolean;
  events: Timed[];
}

const hasChannel = (e: MidiEvent): e is ChannelEvent => typeof (e as { channel?: number }).channel === 'number';
const isNote = (e: MidiEvent) => e.type === 'noteOn' || e.type === 'noteOff' || e.type === 'noteAftertouch';

/** Same grouping as @tonejs/midi `splitTracks`, so indices line up with the mixer's track rows. */
function splitUnits(data: MidiData): Unit[] {
  const units: Unit[] = [];
  let order = 0;
  for (const track of data.tracks) {
    const defaultUnit = units.length;
    const unitByKey = new Map<string, number>();
    const currentProgram: number[] = Array(16).fill(0);
    let abs = 0;
    for (const event of track) {
      abs += event.deltaTime;
      let target = defaultUnit;
      if (hasChannel(event)) {
        if (event.type === 'programChange') currentProgram[event.channel] = event.programNumber;
        const key = `${currentProgram[event.channel]} ${event.channel}`;
        const known = unitByKey.get(key);
        if (known !== undefined) target = known;
        else {
          target = defaultUnit + unitByKey.size;
          unitByKey.set(key, target);
        }
      }
      if (!units[target]) units.push({ hasNotes: false, events: [] });
      const unit = units[target];
      if (hasChannel(event)) {
        unit.channel = event.channel;
        if (event.type === 'noteOn') unit.hasNotes = true;
      }
      unit.events.push({ abs, order: order++, event });
    }
  }
  return units;
}

const GM_DEFAULT_VOLUME = 100;

/**
 * Volume (CC7, 0-127) the file's author gave each mixer track: the last CC7 on the track's
 * channel before its first note. Keys are mixer track indices (same as @tonejs/midi `midi.tracks`).
 */
export function readTrackVolumes(source: ArrayBuffer): Map<number, number> {
  const data = parseMidi(new Uint8Array(source));
  const units = splitUnits(data);
  const indexShift = data.header.format === 1 && units.length > 0 && !units[0].hasNotes ? 1 : 0;

  const byChannel = new Map<number, Timed[]>();
  for (const unit of units) {
    for (const item of unit.events) {
      const e = item.event;
      if (hasChannel(e) && e.type === 'controller' && e.controllerType === 7) {
        const list = byChannel.get(e.channel);
        if (list) list.push(item);
        else byChannel.set(e.channel, [item]);
      }
    }
  }
  for (const list of byChannel.values()) list.sort((a, b) => a.abs - b.abs || a.order - b.order);

  const result = new Map<number, number>();
  units.forEach((unit, i) => {
    const trackIndex = i - indexShift;
    if (trackIndex < 0 || !unit.hasNotes || unit.channel === undefined) return;
    const firstNote = Math.min(...unit.events.filter((x) => x.event.type === 'noteOn').map((x) => x.abs));
    const list = byChannel.get(unit.channel) ?? [];
    let value: number | undefined;
    for (const item of list) {
      if (item.abs > firstNote) break;
      value = (item.event as { value: number }).value;
    }
    value ??= list.length ? (list[0].event as { value: number }).value : GM_DEFAULT_VOLUME;
    result.set(trackIndex, Math.max(0, Math.min(127, Math.round(value))));
  });
  return result;
}

function findFreeChannel(taken: Set<number>): number {
  for (let port = 0; port < MAX_PORTS; port++) {
    for (let n = 0; n < 16; n++) {
      const candidate = port * 16 + n;
      if (!taken.has(candidate)) return candidate;
    }
  }
  return -1;
}

export function routeMidi(source: ArrayBuffer, transpose = 0, drumTrackIndexes: number[] = []): RoutedMidi {
  const data = parseMidi(new Uint8Array(source));
  const units = splitUnits(data);
  // @tonejs/midi drops the first track of a format-1 file when it has no notes.
  const indexShift = data.header.format === 1 && units.length > 0 && !units[0].hasNotes ? 1 : 0;

  const slots = units
    .map((unit, i) => ({ unit, trackIndex: i - indexShift }))
    .filter((s) => s.unit.hasNotes && s.unit.channel !== undefined && s.trackIndex >= 0);
  const drumTracks = new Set(drumTrackIndexes);
  const isDrum = (s: (typeof slots)[number]) => drumTracks.has(s.trackIndex) || (drumTracks.size === 0 && s.unit.channel === DRUM_CHANNEL);
  const melodic = slots.filter((s) => !isDrum(s));
  const drumSlots = slots.filter(isDrum);

  // Which drum pieces this song actually plays.
  const usedCategories = new Set<string>();
  for (const { unit } of drumSlots) {
    for (const item of unit.events) {
      if (item.event.type === 'noteOn') usedCategories.add(drumCategoryOf((item.event as { noteNumber: number }).noteNumber));
    }
  }

  const taken = new Set<number>();
  const assigned = new Map<Unit, number>();
  const categoryChannel = new Map<string, number>();
  const sharedTracks: number[] = [];

  // Melodic tracks keep the channel the file gave them. Channel 10 stays free for the drums.
  for (const { unit } of melodic) {
    const ch = unit.channel!;
    if (ch === DRUM_CHANNEL || taken.has(ch)) continue;
    taken.add(ch);
    assigned.set(unit, ch);
  }
  // The first piece keeps the real drum channel; every other piece gets a free one and is switched to drums.
  for (const category of DRUM_CATEGORIES) {
    if (!usedCategories.has(category.id)) continue;
    const prefer = categoryChannel.size === 0 ? DRUM_CHANNEL : findFreeChannel(taken);
    const found = prefer >= 0 && !taken.has(prefer) ? prefer : findFreeChannel(taken);
    if (found < 0) sharedTracks.push(-1);
    const channel = found >= 0 ? found : DRUM_CHANNEL;
    taken.add(channel);
    categoryChannel.set(category.id, channel);
  }
  // Melodic tracks that shared a channel, or sat on the drum channel, move to a free one.
  for (const { unit, trackIndex } of melodic) {
    if (assigned.has(unit)) continue;
    const found = findFreeChannel(taken);
    if (found < 0) sharedTracks.push(trackIndex);
    const channel = found >= 0 ? found : unit.channel!;
    taken.add(channel);
    assigned.set(unit, channel);
  }

  const outputsByOriginal = new Map<number, number[]>();
  for (const [unit, out] of assigned) {
    const list = outputsByOriginal.get(unit.channel!) ?? [];
    if (!list.includes(out)) list.push(out);
    outputsByOriginal.set(unit.channel!, list);
  }
  // Kit, volume and controllers of the original drum channel apply to every piece.
  for (const { unit } of drumSlots) {
    const list = outputsByOriginal.get(unit.channel!) ?? [];
    for (const channel of categoryChannel.values()) if (!list.includes(channel)) list.push(channel);
    outputsByOriginal.set(unit.channel!, list);
  }

  // ---- distribute events ----
  const conductor: Timed[] = [];
  const perChannel = new Map<number, Timed[]>();
  const push = (out: number, item: Timed) => {
    const list = perChannel.get(out);
    if (list) list.push(item);
    else perChannel.set(out, [item]);
  };

  for (const unit of units) {
    const own = assigned.get(unit);
    for (const item of unit.events) {
      const event = item.event;
      if (event.type === 'endOfTrack' || event.type === 'portPrefix' || event.type === 'channelPrefix') continue;
      if (!hasChannel(event)) {
        conductor.push(item);
        continue;
      }
      if (isNote(event)) {
        const note = event as ChannelEvent & { noteNumber: number };
        // Drum notes go to their piece's channel instead of the track's shared one.
        const out = drumSlots.some((s) => s.unit === unit) ? categoryChannel.get(drumCategoryOf(note.noteNumber)) : own;
        if (out === undefined) continue;
        let next = { ...note, channel: out % 16 };
        if (transpose !== 0 && !drumSlots.some((s) => s.unit === unit)) {
          next = { ...next, noteNumber: Math.max(0, Math.min(127, next.noteNumber + transpose)) };
        }
        push(out, { ...item, event: next as MidiEvent });
        continue;
      }
      for (const out of outputsByOriginal.get(event.channel) ?? []) {
        push(out, { ...item, event: { ...event, channel: out % 16 } as MidiEvent });
      }
    }
  }

  // ---- write a format-1 file: conductor track + one track per synthesizer channel ----
  const toTrack = (items: Timed[], head: MidiEvent[] = []): MidiEvent[] => {
    // Same tick: setup messages before notes; otherwise keep original order.
    const sorted = [...items].sort(
      (a, b) => a.abs - b.abs || Number(isNote(a.event)) - Number(isNote(b.event)) || a.order - b.order
    );
    const track: MidiEvent[] = [...head];
    let last = 0;
    for (const item of sorted) {
      const copy = { ...item.event, deltaTime: item.abs - last } as MidiEvent;
      delete (copy as { running?: boolean }).running;
      track.push(copy);
      last = item.abs;
    }
    track.push({ deltaTime: 0, meta: true, type: 'endOfTrack' });
    return track;
  };

  const tracks: MidiEvent[][] = [toTrack(conductor)];
  for (const out of [...perChannel.keys()].sort((a, b) => a - b)) {
    tracks.push(
      toTrack(perChannel.get(out)!, [{ deltaTime: 0, meta: true, type: 'portPrefix', port: Math.floor(out / 16) }])
    );
  }

  const encoded = Uint8Array.from(
    writeMidi({ header: { ...data.header, format: 1, numTracks: tracks.length }, tracks })
  );

  const trackChannels = new Map<string, number>();
  for (const { unit, trackIndex } of melodic) trackChannels.set(String(trackIndex), assigned.get(unit)!);
  for (const [category, channel] of categoryChannel) trackChannels.set(`drum:${category}`, channel);
  const highest = Math.max(15, ...taken);

  return {
    bytes: encoded.buffer as ArrayBuffer,
    trackChannels,
    drumChannels: [...categoryChannel.values()],
    sharedTracks,
    channelCount: (Math.floor(highest / 16) + 1) * 16
  };
}
