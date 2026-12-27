import type { CSSProperties } from 'react';
import type { LyricLine, Syllable } from '../lib/songbookLines';
import { transposeChord } from '../lib/chords';

const words = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('th', { granularity: 'word' }) : null;
const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('th', { granularity: 'grapheme' }) : null;

type Placed = Syllable & { left?: number; from?: number; to?: number };

// A timed segment isn't necessarily a word or even a complete Thai glyph.
// Measure the joined text. Only wrap at grapheme edges, preferring word boundaries.
export function wrapLyrics(line: LyricLine, ctx: CanvasRenderingContext2D, width: number,
  font: number, shift: number, songbook: boolean, widths: Map<string,number>): LyricLine[] {
  const text = line.syllables.map(s => s.text).join('');
  const breaks = new Set<number>();
  if (words) for (const word of words.segment(text)) breaks.add(word.index);
  const safe = new Set<number>();
  const add = (i: number) => {
    // ICU separates some Thai spacing vowels from their consonant.
    if (i && (/[เแโใไ]/.test(text[i-1]) || /[ะาำๅ\p{M}]/u.test(text[i]))) return;
    safe.add(i);
  };
  if (graphemes) for (const g of graphemes.segment(text)) add(g.index);
  else {
    let i = 0;
    for (const ch of text) { add(i); i += ch.length; }
  }

  const lyricFont = `700 ${font}px "IBM Plex Sans Thai", sans-serif`;
  const chordFont = `800 ${font * (songbook ? .78 : .82)}px Manrope, sans-serif`;
  const measure = (value: string) => {
    const known = widths.get(value);
    if (known !== undefined) return known;
    ctx.font = lyricFont;
    const size = ctx.measureText(value).width;
    if (widths.size < 8192) widths.set(value,size);
    return size;
  };
  const labelWidth = (symbol: string) => {
    ctx.font = chordFont;
    return ctx.measureText(transposeChord(symbol, shift)).width + font * .62;
  };
  const tailWidth = Math.min(width * .47, (line.tail ?? []).reduce(
    (sum,c) => sum + labelWidth(c.symbol) + (c.barEnd ? font*.65 : 0), line.tail ? font*.65 : 0));
  const spans: Syllable[] = [];
  const offsets: number[] = [];
  let offset = 0;
  for (const s of line.syllables) {
    // Only subdivide an oversized single timed run. Preserve the source interval.
    const length = measure(s.text);
    if (length > width - tailWidth) {
      let begin = 0, start = s.start;
      for (let i=1; i<s.text.length; i++) {
        if (!safe.has(offset+i)) continue;
        const end = s.start + (s.end-s.start) * measure(s.text.slice(0,i)) / length;
        offsets.push(offset+begin);
        spans.push({ ...(begin ? {} : s), start, end, text:s.text.slice(begin,i) });
        begin = i;
        start = end;
      }
      offsets.push(offset+begin);
      spans.push({ ...(begin ? {} : s), start, end:s.end, text:s.text.slice(begin) });
    } else {
      offsets.push(offset);
      spans.push(s);
    }
    offset += s.text.length;
  }
  offsets.push(text.length);

  const rows: LyricLine[] = [];
  let held: Syllable | undefined;
  for (let first = 0; first < spans.length;) {
    const head = spans[first];
    const carry = (!head.chord || (head.chordTick ?? 0) > head.start) && held && (held.chordTick ?? Infinity) <= head.start ? held : undefined;
    let labels = carry ? labelWidth(carry.chord!) : 0;
    let preferred = first, allowed = first, end = spans.length;
    for (let i=first; i<spans.length; i++) {
      const s = spans[i], at = offsets[i];
      const before = text.slice(offsets[first], at);
      if (i > first && safe.has(at) && before.trim() && s.text.trim()) {
        allowed = i;
        if (breaks.has(at) || /\s$/.test(before)) preferred = i;
      }
      if (s.chord) labels += labelWidth(s.chord);
      const available = width - (i === spans.length - 1 ? tailWidth : 0);
      if (allowed > first && (measure(before + s.text) > available || labels > available)) {
        end = preferred > first ? preferred : allowed;
        break;
      }
    }

    const part: Placed[] = spans.slice(first,end).map(s=>({...s}));
    if (carry) {
      const { chord, chordId, chordTick, chordEnd } = carry;
      if (head.chord) part.unshift({text:'',start:head.start,end:head.start});
      Object.assign(part[0], {chord, chordId, chordTick, chordEnd});
    }
    const rowText = text.slice(offsets[first],offsets[end]);
    const total = Math.max(1,measure(rowText));
    const tail = end === spans.length ? line.tail : undefined;
    const available = width - (tail ? tailWidth : 0);
    let right = -available/2;
    const buttons: {s:Placed; size:number}[] = [];
    let prefix = '';
    for(const s of part) {
      const x = measure(prefix);
      s.from = x / total;
      prefix += s.text;
      s.to = measure(prefix) / total;
      if (!s.chord) continue;
      held = s;
      const size = labelWidth(s.chord);
      s.left = Math.max(right,x-total/2);
      right = s.left + size;
      buttons.push({s,size});
    }
    // Pack only the chord layer, keeping every character in its natural position.
    let limit = available/2;
    for (const {s,size} of buttons.reverse()) {
      s.left = Math.min(s.left!,limit-size);
      limit = s.left;
    }
    rows.push({ ...line, tail, tailWidth:tail ? tailWidth : 0, start:head.start, end:spans[end]?.start ?? line.end,
      previewTick:first ? Math.min(head.start,head.chordTick ?? Infinity) : line.previewTick, syllables:part });
    first=end;
  }
  return rows;
}

export function LyricRow({line,prefix,tick,active,done,current,shift,onChord}:{
  line:LyricLine; prefix:'k'|'sb'; tick:number; active:boolean; done:boolean; current?:string;
  shift:number; onChord?:(symbol:string)=>void;
}) {
  const spans: Placed[] = line.syllables;
  let wipe = done ? 1 : 0;
  if(active) for (const s of spans) {
    if (tick < s.start) break;
    if (!s.text) continue;
    const progress = Math.min(1,(tick-s.start)/Math.max(1,s.end-s.start));
    wipe = (s.from ?? 0) + ((s.to ?? 1)-(s.from ?? 0))*progress;
  }
  const body = <span className={prefix+'-syl'}>
    {spans.map((s,i)=>s.chord && (
      <button type="button" key={i} onClick={()=>onChord?.(s.chord!)}
        style={{left:`calc(50% + ${s.left ?? 0}px)`}}
        className={prefix+'-chord'+(active && s.chord===current && (s.chordTick ?? s.start)<=tick && tick<(s.chordEnd ?? Infinity) ? ' hit' : '')}>
        {transposeChord(s.chord,shift)}
      </button>
    ))}
    <span className={prefix+'-text'} style={{'--wipe':`${(wipe*100).toFixed(2)}%`} as CSSProperties}>
      {spans.map(s=>s.text).join('')}
    </span>
  </span>;
  if (!line.tail) return body;
  return <span className="lyric-unit">
    {body}
    <span className="lyric-tail" style={{width:line.tailWidth}}>
      {line.tail.map((c,i) => {
        const next = line.tail?.[i+1];
        const hit = active && current===c.symbol && c.tick<=tick && (!next || tick<next.tick);
        return <button type="button" key={c.tick} className={hit?'hit':''} onClick={()=>onChord?.(c.symbol)}>
          {transposeChord(c.symbol,shift)}
        </button>;
      })}
      {line.tail.at(-1)?.barEnd && <span>/</span>}
    </span>
  </span>;
}