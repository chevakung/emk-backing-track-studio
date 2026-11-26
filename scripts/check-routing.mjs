// Dev check: node scripts/check-routing.mjs  (needs: npx tsc src/lib/trackRouting.ts --outDir .tmp-routing ...)
// Verifies that routing keeps every note (same tick/pitch/velocity) and reports channel sharing before/after.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { decodeEmkServer } = require('@karaplay/file-coder');
const { Midi } = require('@tonejs/midi');
const { parseMidi } = require('midi-file');
const { routeMidi } = await import('../.tmp-routing/trackRouting.js');

const dir = 'node_modules/@karaplay/file-coder/songs/emk';
const noteKeys = (bytes) => {
  const out = [];
  for (const track of parseMidi(bytes).tracks) {
    let abs = 0;
    for (const e of track) {
      abs += e.deltaTime;
      if (e.type === 'noteOn') out.push(`${abs}:${e.noteNumber}:${e.velocity}`);
    }
  }
  return out.sort();
};
for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.emk'))) {
  try {
    const decoded = decodeEmkServer(fs.readFileSync(path.join(dir, name)));
    const src = new Uint8Array(decoded.midi);
    const tone = new Midi(src);
    const withNotes = tone.tracks.map((t, i) => ({ i, ch: t.channel, n: t.notes.length })).filter((t) => t.n > 0);
    const sharedBefore = withNotes.length - new Set(withNotes.map((t) => t.ch)).size;
    const routed = routeMidi(src.buffer.slice(src.byteOffset, src.byteOffset + src.byteLength), 0);
    const outBytes = new Uint8Array(routed.bytes);
    const a = noteKeys(src);
    const b = noteKeys(outBytes);
    const sameNotes = a.length === b.length && a.every((v, i) => v === b[i]);
    const mapped = withNotes.every((t) => routed.trackChannels.has(t.i)) && routed.trackChannels.size === withNotes.length;
    const unique = new Set(routed.trackChannels.values()).size;
    const reparsed = new Midi(outBytes);
    console.log(
      name.padEnd(24),
      `tracks=${withNotes.length}`,
      `sharedBefore=${sharedBefore}`,
      `uniqueChannelsAfter=${unique}`,
      `stillShared=${routed.sharedTracks.length}`,
      `channels=${routed.channelCount}`,
      `notesIdentical=${sameNotes}`,
      `indexMapOk=${mapped}`,
      `duration ${tone.duration.toFixed(2)} -> ${reparsed.duration.toFixed(2)}`
    );
  } catch (e) {
    console.log(name.padEnd(24), 'ERROR', e?.message ?? e);
  }
}
