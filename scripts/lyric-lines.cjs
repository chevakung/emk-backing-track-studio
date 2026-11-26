// Dev helper: node scripts/lyric-lines.cjs <file.emk> — prints each lyric line with its start beat.
const fs = require('fs');
const { decodeEmkServer } = require('@karaplay/file-coder');

for (const file of process.argv.slice(2)) {
  const d = decodeEmkServer(fs.readFileSync(file));
  const lines = new TextDecoder('windows-874').decode(d.lyric).split(/\r?\n/);
  const cur = d.cursor;
  let i = 0;
  console.log('==', file, lines.slice(0, 4).join(' | '));
  for (const raw of lines.slice(4)) {
    const line = raw.replace(/\r$/, '');
    if (!line.trim()) continue;
    const n = Array.from('/' + line).length;
    const first = cur.readUInt16LE(i * 2);
    i += n;
    console.log(String((first / 24).toFixed(1)).padStart(7), line);
  }
}
