// Dev helper: node scripts/inspect-emk.cjs <file.emk> [...]
// Prints MIDI timing facts and LYR/CUR cursor statistics for an EMK file.
const fs = require('fs');
const path = require('path');
const { decodeEmkServer } = require('@karaplay/file-coder');
const { Midi } = require('@tonejs/midi');

for (const file of process.argv.slice(2)) {
  const out = { file: path.basename(file) };
  try {
    const decoded = decodeEmkServer(fs.readFileSync(file));
    const midi = new Midi(decoded.midi);
    const ppq = midi.header.ppq;
    const tempos = midi.header.tempos.map((t) => ({ bpm: Math.round(t.bpm * 100) / 100, ticks: t.ticks }));
    const text = new TextDecoder('windows-874').decode(decoded.lyric);
    const lines = text.split(/\r?\n/);
    const body = lines.slice(4).filter((l) => l.trim().length > 0);
    const codePoints = body.reduce((n, l) => n + Array.from('/' + l.replace(/\r$/, '')).length, 0);
    const cur = decoded.cursor;
    const values = [];
    for (let i = 0; i + 1 < cur.length; i += 2) values.push(cur.readUInt16LE(i));
    let wraps = 0;
    for (let i = 1; i < values.length; i++) if (values[i] < values[i - 1]) wraps++;
    const max = values.reduce((a, b) => Math.max(a, b), 0);
    const firstNote = Math.min(...midi.tracks.flatMap((t) => (t.notes.length ? [t.notes[0].ticks] : [])));
    const lastTick = Math.max(...midi.tracks.map((t) => t.durationTicks || 0));
    Object.assign(out, {
      isZxio: !!decoded.isZxioFormat,
      ppq,
      tempos: tempos.slice(0, 4),
      tempoCount: tempos.length,
      durationSec: Math.round(midi.duration * 10) / 10,
      midiLastTick: lastTick,
      midiLastBeat: Math.round((lastTick / ppq) * 10) / 10,
      firstNoteTick: firstNote,
      headerLines: lines.slice(0, 4),
      bodyLineCount: body.length,
      bodyCodePoints: codePoints,
      cursorBytes: cur.length,
      cursorValues: values.length,
      cursorHead: values.slice(0, 24),
      cursorTail: values.slice(-8),
      cursorMax: max,
      cursorDecreases: wraps,
      // hypotheses for "beat of the last lyric"
      lastBeat_if_unit24: Math.round((max / 24) * 10) / 10,
      lastBeat_if_rawTicks: Math.round((max / ppq) * 10) / 10
    });
  } catch (e) {
    out.error = e.message;
  }
  console.log(JSON.stringify(out));
}
