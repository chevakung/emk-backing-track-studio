import type { chordCue } from '../lib/chordCue';

export function ChordPreview({ cue, select }: { cue: ReturnType<typeof chordCue>; select: (symbol: string) => void }) {
  if (!cue.shape && !cue.next) return null;
  return (
    <div className="chord-preview" aria-label="คอร์ดสำหรับเล่นกีตาร์">
      {cue.current && <button type="button" onClick={() => select(cue.current!.symbol)}>
        <small>ตอนนี้</small><strong>{cue.shape}</strong>
      </button>}
      {cue.next && <>
        <span aria-hidden="true">→</span>
        <button type="button" onClick={() => select(cue.nextSymbol!)}>
          <small>ถัดไป{cue.beats ? ` · ${cue.beats} จังหวะ` : ''}</small><strong>{cue.next}</strong>
        </button>
      </>}
    </div>
  );
}
