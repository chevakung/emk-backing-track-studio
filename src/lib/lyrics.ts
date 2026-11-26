import type { LyricEvent } from '../types';

export const LYRIC_SYNC_VERSION = 7;

/** CUR timestamps are in 1/24 of a beat, independent of the MIDI's PPQ. */
export const CURSOR_UNITS_PER_BEAT = 24;

export interface LyricTimeline {
  title: string;
  artist: string;
  lyricsText: string;
  lines: string[];
  events: LyricEvent[];
  warnings: string[];
  syncVersion: number;
}

// Thai vowels/tone marks that sit above or below the previous consonant: keep them in the same glyph.
const COMBINING = /[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E\u0300-\u036F]/;

/**
 * Build a syllable timeline (in ticks of the song's own MIDI) from EMK LYR + CUR.
 *
 * LYR: TIS-620 text; line 0 = title, line 1 = artist, lyrics start at line 4.
 * CUR: one little-endian uint16 per code point of "/" + line, an absolute time in 1/24 beat.
 *
 * Parsed here directly (TextDecoder + DataView) because the file-coder helpers for this
 * depend on iconv-lite, which throws in the browser.
 */
export function buildLyricTimeline(
  lyricBytes: Uint8Array,
  cursorBytes: Uint8Array,
  ticksPerBeat: number
): LyricTimeline {
  const text = new TextDecoder('windows-874').decode(lyricBytes);
  const rawLines = text.split(/\r?\n/);
  const title = (rawLines[0] ?? '').trim();
  const artist = (rawLines[1] ?? '').trim();
  const body = rawLines.slice(4).filter((l) => l.length > 0);

  const view = new DataView(cursorBytes.buffer, cursorBytes.byteOffset, cursorBytes.byteLength);
  const valueCount = Math.floor(cursorBytes.byteLength / 2);
  const scale = ticksPerBeat / CURSOR_UNITS_PER_BEAT;
  const warnings: string[] = [];
  const events: LyricEvent[] = [];
  let cursor = 0;
  let previous = 0;
  let clamped = 0;

  outer: for (let lineIndex = 0; lineIndex < body.length; lineIndex++) {
    const codePoints = Array.from('/' + body[lineIndex]);
    let lineStart = true;
    for (let i = 0; i < codePoints.length; i++) {
      if (cursor >= valueCount) {
        warnings.push(`ข้อมูลจังหวะ CUR หมดที่บรรทัด ${lineIndex + 1} จาก ${body.length}`);
        break outer;
      }
      let value = view.getUint16(cursor * 2, true);
      cursor++;
      if (value < previous) {
        value = previous;
        clamped++;
      }
      previous = value;
      if (i === 0) continue; // the leading "/" only marks the line break
      const ch = codePoints[i];
      const last = events[events.length - 1];
      if (!lineStart && last && COMBINING.test(ch)) {
        last.text += ch;
        continue;
      }
      events.push({ tick: Math.round(value * scale), text: ch, lineIndex, isLineStart: lineStart });
      lineStart = false;
    }
  }
  if (clamped) warnings.push(`ค่าเวลา CUR ย้อนหลัง ${clamped} จุด (ปรับให้เรียงแล้ว)`);
  if (!events.length) warnings.push('ไม่สามารถสร้าง CUR timeline ได้');

  return {
    title,
    artist,
    lyricsText: body.join('\n'),
    lines: body,
    events,
    warnings,
    syncVersion: LYRIC_SYNC_VERSION
  };
}

export function fallbackLinesFromRaw(raw: string): string[] {
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const body =
    lines.length > 4
      ? lines.slice(4).filter((l) => !/^เพลง\s*:/.test(l) && !/^ศิลปิน\s*:/.test(l))
      : lines.filter((l) => l.length > 1);
  return body.filter((l) => !/^-+$/.test(l));
}

export function isDecorativeLyricLine(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  if (/^-+.*-+$/.test(t)) return true;
  if (/^[.\s>]+$/.test(t)) return true;
  if (/สังคมคนรักมิดี้/i.test(t)) return true;
  if (/^(เพลง|ศิลปิน|คำร้อง|ทำนอง|เรียบเรียง)\s*:/.test(t)) return true;
  if (/^VIP$/i.test(t)) return true;
  return false;
}
