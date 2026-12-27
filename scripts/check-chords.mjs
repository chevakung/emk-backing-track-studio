// Run with node scripts/check-chords.mjs. In-memory MIDI only, no browser storage.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSync } from 'esbuild';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import tone from '@tonejs/midi';

const { outputFiles } = buildSync({
  stdin: {
    contents: `export * from './src/lib/chords';
      export * from './src/lib/emk';
      export * from './src/lib/chordCue';
      export * from './src/lib/guitar';
      export * from './src/components/ChordBox';
      export * from './src/lib/trackRouting';
      export * from './src/lib/timing';
      export * from './src/lib/songbookLines';
      export * from './src/lib/sqlite';
      export * from './src/components/ChordAnalysisDialog';
      export * from './src/components/KaraokeStage';
      export * from './src/components/SongbookOverlay';`,
    resolveDir: process.cwd()
  },
  bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external', jsx: 'automatic'
});
const compiled = { exports: {} };
const require = createRequire(import.meta.url);
new Function('module', 'require', outputFiles[0].text)(compiled, id =>
  // Substitute only the external container decoder. No real EMK files are opened.
  id === '@karaplay/file-coder' ? { decodeEmkClient: midi => ({ midi }) } :
  id === '@sqlite.org/sqlite-wasm' ? require(id).default : require(id));
const api = compiled.exports;

const C = [60, 64, 67], G = [55, 59, 62], Am = [57, 60, 64];
const tempos = [{ tick: 0, bpm: 120 }, { tick: 480, bpm: 60 }];
function fixture(parts, map = [], signature = [4, 4]) {
  const midi = new tone.Midi();
  midi.header.tempos = map.map(({ tick, bpm }) => ({ ticks: tick, bpm }));
  midi.header.timeSignatures = [{ ticks: 0, timeSignature: signature }];
  midi.header.update();
  for (const [notes, ticks = 0, durationTicks = 480, channel = 0] of parts) {
    const track = midi.addTrack();
    track.channel = channel;
    for (const pitch of notes) track.addNote({ midi: pitch, ticks, durationTicks, velocity: 0.8 });
  }
  return midi.toArray().buffer;
}
function chart(...args) {
  return api.analyzeChords(fixture(...args), 'synthetic').map(c => [c.tick, c.symbol]);
}

test('lookahead ignores repeats, seeks backwards, handles pause and stops at song end', () => {
  const rows = cues([0, 'C'], [480, 'C'], [960, 'G'], [1920,'Am'], [3840,'D']);
  const at = (sec, shift = 0) => api.chordCue(rows, api.secondsToTicks(sec, 480, tempos), 3840, 480, shift);
  assert.equal(at(0).beats, 2);
  assert.equal(at(0).next, 'G');
  assert.equal(at(1).beats, 0.5);
  assert.equal(at(1.5).next, 'Am');
  assert.equal(at(1.5).shape, 'G');
  assert.deepEqual(at(1.5), at(1.5));
  assert.equal(at(0, 4 - 2).shape, 'D');
  assert.equal(at(0, 4 - 2).next, 'A');
  assert.equal(at(3.5).next, undefined);
  assert.deepEqual(at(7.5), {});
  assert.equal(api.chordCue(rows.slice(2), 0, 3840, 480, 0).shape, undefined);
  const meter = [{tick:0, numerator:6, denominator:8}];
  assert.equal(api.chordCue(cues([0,'C'],[1440,'F']),0,2880,480,0,meter).beats,2);
  for (const rate of [.75, 1, 1.5]) assert.equal(at((1.5/rate)*rate).shape,'G');
});
test('guitar diagrams have complete pitches, playable frets, correct bass and fingers', () => {
  const pcs = ['C','C#','D','Eb','E','F','F#','G','Ab','A','Bb','B'];
  const qualities = { '':[0,4,7], m:[0,3,7], '7':[0,4,7,10], m7:[0,3,7,10],
    maj7:[0,4,7,11], sus2:[0,2,7], sus4:[0,5,7] };
  const verify = (symbol, root, intervals, bass) => {
    const grip = api.gripFor(symbol);
    assert.ok(grip, symbol);
    const pitches = [];
    grip.frets.forEach((f,i) => {
      if (f>=0) pitches.push([40,45,50,55,59,64][i] + f);
      if (f>0) assert.ok(f >= grip.first && f < grip.first+4 && grip.fingers[i]>=1 && grip.fingers[i]<=4);
      else assert.equal(grip.fingers[i], 0);
    });
    assert.equal(Math.min(...pitches)%12, bass, symbol);
    assert.deepEqual(new Set(pitches.map(n=>(n+12-root)%12)),new Set(intervals),symbol);
  };
  pcs.forEach((name,i)=>Object.entries(qualities).forEach(([q,intervals])=>verify(name+q,i,intervals,i)));
  for (const symbol of ['C/E','C/G','G/B','D/F#']) {
    const [name,bass] = symbol.split('/');
    verify(symbol,pcs.indexOf(name),qualities[''],pcs.indexOf(bass));
  }
  assert.equal(api.gripFor('F').contacts[0].high,5);
  assert.equal(api.gripFor('C13'),undefined);
  assert.equal(api.gripFor('D/A'),undefined);
  assert.match(renderToStaticMarkup(createElement(api.ChordBox,{shape:'C13'})),/ยังไม่มีรูปจับคอร์ดนี้/);
  assert.deepEqual(api.gripFor(api.transposeChord('C/E',4-2)),api.gripFor('D/F#'));
});

function cues(...pairs) {
  return pairs.map(([tick, symbol], i) => ({ tick, symbol, id: String(i) }));
}
function chartText(lines) {
  return lines.filter(l => l.kind === 'instrumental').flatMap(l =>
    l.chords.flatMap(c => c.barEnd ? [c.symbol, '/'] : [c.symbol])).join(' ');
}
test('both guitar views separate bars, not half-bar changes or slash basses', () => {
  for (const bass of ['C', 'C/E']) {
    const chords = cues([0, bass], [960, 'G'], [1920, 'Am']);
    for (const view of [api.KaraokeStage, api.SongbookOverlay]) {
      const html = renderToStaticMarkup(createElement(view, { open: true, events: [], chords,
        tick: 1150, ppq: 480, endTick: 3840, keyShift: 0, groupMute: {} }));
      const tokens = [...html.matchAll(/<b[^>]*>([^<]+)<\/b>|class="(?:sb|k)-slash">(\/)/g)].map(m => m[1] ?? m[2]);
      assert.equal(tokens.join(' '), bass + ' G / Am /');
      assert.doesNotMatch(html, /class="(?:k|sb)-section"/);
    }
  }
});
test('3/4 and 6/8 MIDI with a tempo change repeat held shapes on bar lines', async () => {
  for (const sig of [[3, 4], [6, 8]]) {
    const data = fixture([[C, 0, 2880]], tempos, sig);
    const { song } = await api.decodeEmk(new File([data], 'meter.emk'));
    const lines = api.buildSongbookLines([], cues([0, 'C']), song.ppq, song.endTick, song.meterMap);
    assert.equal(chartText(lines), 'C / C /');
    assert.equal(lines[0].chords[1].tick, 1440);
    assert.equal(api.ticksToSeconds(1440, song.ppq, song.tempoMap), 2.5);
  }
});
test('meter change resets the grid and unfinished last bar stays open', () => {
  const meters = [{ tick: 1920, numerator: 3, denominator: 4 }];
  const lines = api.buildSongbookLines([], cues([0, 'D']), 480, 3600, meters);
  assert.equal(chartText(lines), 'D / D / D');
  assert.deepEqual(lines[0].chords.map(c => c.tick), [0, 1920, 3360]);
});
test('unlabeled gap and explicit sections retain sung lines and their chords', () => {
  const events = [[0, 'Intro'], [1920, 'มา'], [4320, 'ไป'], [4800, 'Solo'], [6720, 'Outro']]
    .map(([tick, text], lineIndex) => ({ tick, text, lineIndex }));
  const lines = api.buildSongbookLines(events, cues([0, 'D'], [1920, 'G'], [4320, 'C']), 480, 8640);
  assert.deepEqual(lines.filter(l => l.kind === 'instrumental').map(l => l.label), ['Intro', '', 'Solo', 'Outro']);
  assert.deepEqual(lines.filter(l => l.kind === 'lyric').map(l => l.syllables[0].chord), ['G', 'C']);
});

test('all twelve major and minor triads', () => {
  const roots = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  roots.forEach((name, i) => {
    for (const [third, suffix] of [[4, ''], [3, 'm']]) {
      assert.deepEqual(chart([[[48 + i, 60 + i + third, 67 + i]]]), [[0, name + suffix]]);
    }
  });
});
test('a release alone cannot change a held seventh or create a new cue', () => {
  assert.deepEqual(chart([[[48, 64, 67, 71], 0, 630]]), [[0, 'Cmaj7']]);
  assert.deepEqual(chart([[C, 0, 1920], [[45], 480, 480]]), [[0, 'C']]);
});
test('equally strong major and minor thirds are ambiguous', () => {
  assert.deepEqual(chart([[[48, 63, 64, 67]]]), []);
});
test('synthetic decoder payload through EMK adapter, playback routing and guitar chart', async () => {
  const payload = fixture([[C, 0, 960], [G, 960, 960]], tempos);
  const result = await api.decodeEmk(new File([payload], 'synthetic.emk'));
  assert.equal(result.song.decodeStatus, 'decoded', result.song.decodeMessage);
  const { ppq, tempoMap } = result.song;
  const cues = api.analyzeChords(result.midiBuffer, result.song.id);
  assert.equal(api.ticksToSeconds(cues[1].tick, ppq, tempoMap), 1.5);
  const shifted = api.routeMidi(result.midiBuffer, 4, []);
  const midi = new tone.Midi(shifted.bytes);
  assert.deepEqual(midi.tracks.flatMap(t => t.notes.map(n => n.midi)).sort(), [...C, ...G].map(n => n + 4).sort());
  assert.deepEqual(cues.map(c => api.transposeChord(c.symbol, 4 - 2)), ['D', 'A']);
});

test('major, minor, inversion, dominant seventh', () => {
  for (const [notes, name] of [[C, 'C'], [Am, 'Am'], [[40, 55, 60], 'C'], [[43, 59, 62, 65], 'G7']]) {
    assert.deepEqual(chart([[notes]]), [[0, name]]);
  }
});
test('changes within a bar', () => {
  assert.deepEqual(chart([[C, 0, 960], [G, 960, 960]]), [[0, 'C'], [960, 'G']]);
});
test('tempo change inside a bar', () => {
  assert.deepEqual(chart([[C, 0, 1920], [Am, 1920, 1920]], tempos), [[0, 'C'], [1920, 'Am']]);
  assert.equal(api.ticksToSeconds(1920, 480, tempos), 3.5);
  assert.equal(api.secondsToTicks(3.5, 480, tempos), 1920);
});
test('3/4 and silent pickup', () => {
  assert.deepEqual(chart([[C, 480, 960], [G, 1440, 1440]], [], [3, 4]), [[480, 'C'], [1440, 'G']]);
});
test('drums and guide melody do not add extensions', () => {
  assert.deepEqual(chart([[C], [[71], 0, 480, 8], [[35, 38, 42], 0, 480, 9]]), [[0, 'C']]);
});
test('sustained common tone, passing note and bass', () => {
  assert.deepEqual(chart([[[60], 0, 1920], [[36, 64, 67], 0, 960], [[41, 65, 69], 960, 960], [[71], 0, 60]]),
    [[0, 'C'], [960, 'F']]);
});
test('no invented triad for bass-only or drums', () => {
  assert.deepEqual(chart([[[40]], [[36, 38], 0, 480, 9]]), []);
});
test('slash bass transposes with key minus capo, including reverse edit', () => {
  const shape = api.transposeChord('Cmaj7/E', 4 - 2);
  assert.equal(shape, 'Dmaj7/F#');
  assert.equal(api.transposeChord(shape, -2), 'Cmaj7/E');
  assert.equal(api.transposeChord('Bb6/9', 2), 'C6/9');
});
test('lyric layout retains the actual chord tick between syllables', () => {
  const events = [0, 720].map(tick => ({ lineIndex: 0, text: 'test', tick }));
  const [line] = api.buildSongbookLines(events, [{ tick: 480, symbol: 'G', id: 'g' }], 480, 1200);
  assert.equal(line.syllables.find(s => s.chord === 'G')?.chordTick, 480);
});

test('clear sevenths and suspensions, no added 6 or 9 from passing melody', () => {
  for (const [notes, symbol] of [[[48, 64, 67, 71], 'Cmaj7'], [[48, 65, 67], 'Csus4'],
    [[45, 60, 64, 67], 'Am7'], [[48, 62, 67], 'Csus2']]) {
    assert.deepEqual(chart([[notes]]), [[0, symbol]]);
  }
  assert.deepEqual(chart([[C, 0, 1920], [[69], 480], [[74], 960], [[71], 1440, 180]]), [[0, 'C']]);
});
test('stable inverted bass beneath a full chord, not a walking bass', () => {
  assert.deepEqual(chart([[C, 0, 960], [[40], 0, 960]]), [[0, 'C/E']]);
  assert.deepEqual(chart([[C, 0, 1920], [[36]], [[40], 480], [[43], 960], [[36], 1440]]), [[0, 'C']]);
});
test('arpeggiated accompaniment across two beats', () => {
  assert.deepEqual(chart([[[48], 0, 240], [[64], 240, 240], [[67], 480, 240], [[64], 720, 240]]), [[0, 'C']]);
});
test('distinct offbeat and compound meter changes', () => {
  assert.deepEqual(chart([[C, 0, 240], [G, 240, 720]]), [[0, 'C'], [240, 'G']]);
  assert.deepEqual(chart([[C, 0, 720], [G, 720, 720]], [], [6, 8]), [[0, 'C'], [720, 'G']]);
});
test('JSON seconds vs explicit ticks, CSV, invalid input, delayed tempo event', () => {
  const song = { id: 'synthetic', ppq: 240, tempo: 120, tempoMap: tempos };
  const rows = api.parseChordImport('[{"time":2,"chord":"G"},{"tick":800,"symbol":"C"}]', true, song);
  assert.deepEqual(rows.map(r => [r.tick, r.source]), [[720, 'import'], [800, 'import']]);
  assert.equal(api.parseChordImport('tick,symbol\n200,D', false, song)[0].tick, 200);
  for (const invalid of ['[]', '[{"tick":-1,"symbol":"C"}]', '{}']) {
    assert.throws(() => api.parseChordImport(invalid, true, song));
  }
  assert.equal(api.secondsToTicks(1.5, 480, tempos.slice(1)), 960);
  assert.equal(api.ticksToSeconds(960, 480, tempos.slice(1)), 1.5);
});
test('both views keep adjacent lyric cues and highlight only the sounding chord', () => {
  const events = [0, 480, 960].map((tick, i) => ({ tick, lineIndex: 0, text: ['มา', 'ไป', 'กัน'][i] }));
  const chords = [{ tick: 0, id: '1', symbol: 'C' }, { tick: 460, id: '2', symbol: 'G' }];
  const [line] = api.buildSongbookLines(events, chords, 480, 1440);
  assert.deepEqual(line.syllables.map(s => s.chord), ['C', 'G', undefined]);
  for (const view of [api.KaraokeStage, api.SongbookOverlay]) {
    for (const [tick, chord] of [[459, 'D'], [460, 'A']]) {
      const html = renderToStaticMarkup(createElement(view, {
        open: true, events, chords, tick, ppq: 480, endTick: 1440, keyShift: 2, groupMute: {}
      }));
      assert.deepEqual([...html.matchAll(/-chord hit">([^<]+)/g)].map(m => m[1]), [chord]);
    }
  }
});
test('manual and imported rows take precedence at the same tick', () => {
  const rows = ['manual', 'auto', 'import'].map(source => ({ tick: 0, source }));
  assert.equal(api.chordsForDisplay(rows)[0].source, 'manual');
  assert.deepEqual(api.chordsForDisplay(rows.slice(1)), [rows[2]]);
});
const target = 'selected-song';
const other = 'other-song';
const original = [
  { songId: target, id: 'manual', tick: 0, source: 'manual', symbol: 'D/F#' },
  { songId: target, id: 'old', tick: 240, source: 'auto', symbol: 'E', version: 2 },
  { songId: target, id: 'imported', tick: 480, source: 'import', symbol: 'Bm7' }
];
const analyzed = api.analyzeChords(fixture([[C], [G, 480], [Am, 960]]), target);

test('Thai dialog previews the selected song with keep selected by default', () => {
  const html = renderToStaticMarkup(createElement(api.ChordAnalysisDialog, {
    title: 'เพลงทดสอบ', current: original, generated: analyzed, onApply() {}, onCancel() {}
  }));
  assert.match(html, /เพลงทดสอบ/);
  assert.match(html, /<input(?=[^>]*value="keep")(?=[^>]*checked)[^>]*>/);
  assert.doesNotMatch(html, /<input(?=[^>]*value="all")(?=[^>]*checked)[^>]*>/);
  for (const label of ['เก็บคอร์ดที่แก้เองและนำเข้าไว้', 'วิเคราะห์ใหม่ทั้งหมด', 'ยกเลิก', 'บันทึกผล',
    'ใช้คอร์ดอัตโนมัติชุดใหม่ 1 ตัว', 'เก็บคอร์ดของคุณ 2 ตัว']) assert.ok(html.includes(label), label);
});

async function withTestSongs(check) {
  assert.equal(globalThis.navigator?.storage, undefined);
  await api.openLibraryDb();
  globalThis.window = { clearTimeout() {}, setTimeout() { return 0; } };
  try {
    const second = original.map(c => ({ ...c, songId: other, id: other + c.id }));
    await api.replaceChords(target, original, () => true);
    await api.replaceChords(other, second, () => true);
    const untouched = await api.listChords(other);
    await check(await api.listChords(target));
    assert.deepEqual(await api.listChords(other), untouched);
  } finally { delete globalThis.window; }
}

test('keep updates only auto rows and skips collisions with manual and imported ticks', () =>
  withTestSongs(async before => {
    assert.equal(await api.saveChordAnalysis(target, analyzed, 'keep', () => true, () => assert.fail()), true);
    const rows = await api.listChords(target);
    assert.deepEqual(rows.filter(c => c.source !== 'auto'), before.filter(c => c.source !== 'auto'));
    assert.deepEqual(rows.map(c => [c.tick, c.symbol]), [[0, 'D/F#'], [480, 'Bm7'], [960, 'Am']]);
    assert.deepEqual(rows.filter(c => c.source === 'auto'), [analyzed[2]]);
  }));

test('all requires explicit confirmation with counts and replaces just the selected song', () =>
  withTestSongs(async () => {
    let confirmed = 0;
    assert.equal(await api.saveChordAnalysis(target, analyzed, 'all', () => true, counts => {
      assert.deepEqual(counts, { total: 3, manual: 1, imported: 1 });
      confirmed++;
      return true;
    }), true);
    assert.equal(confirmed, 1);
    assert.deepEqual(await api.listChords(target), analyzed);
  }));

test('cancel preview or decline final confirmation leaves both songs untouched', () =>
  withTestSongs(async before => {
    for (const mode of ['keep', 'all']) {
      api.planChordAnalysis(before, analyzed, mode);
      assert.deepEqual(await api.listChords(target), before);
    }
    let asked = false;
    assert.equal(await api.saveChordAnalysis(target, analyzed, 'all', () => true, () => { asked = true; return false; }), false);
    assert.ok(asked);
    assert.deepEqual(await api.listChords(target), before);
  }));

test('song change, empty result and mixed song IDs cannot overwrite either song', () =>
  withTestSongs(async before => {
    for (const mode of ['keep', 'all']) {
      for (const [data, selected] of [[analyzed, false], [[], true], [[...analyzed, { ...analyzed[0], songId: other }], true]]) {
        assert.equal(await api.saveChordAnalysis(target, data, mode, () => selected, () => assert.fail()), false);
        assert.deepEqual(await api.listChords(target), before);
      }
    }
  }));

test('keep rechecks edits made after preview and rolls back an insert failure', () =>
  withTestSongs(async before => {
    const invalid = [{ ...analyzed[2], id: 'manual' }];
    await assert.rejects(api.saveChordAnalysis(target, invalid, 'keep', () => true, () => assert.fail()));
    assert.deepEqual(await api.listChords(target), before);
    api.planChordAnalysis(before, analyzed, 'keep');
    await api.putChord({ ...original[0], id: 'new-manual', tick: 960, symbol: 'F' });
    await api.saveChordAnalysis(target, analyzed, 'keep', () => true, () => assert.fail());
    assert.deepEqual((await api.listChords(target)).map(c => c.symbol), ['D/F#', 'Bm7', 'F']);
  }));

test('SQLite in memory protects user rows on refresh, cancellation and empty results', async () => {
  // Node has no browser OPFS. Never run the persistence timer.
  assert.equal(globalThis.navigator?.storage, undefined);
  await api.openLibraryDb();
  globalThis.window = { clearTimeout() {}, setTimeout() { return 0; } };
  try {
    const songId = 'synthetic';
    const auto = [{ id: 'a', songId, source: 'auto', tick: 0, symbol: 'C' }];
    assert.equal(await api.replaceChords(songId, auto), true);
    for (const source of ['manual', 'import']) {
      await api.putChord({ ...auto[0], id: 'user', tick: 480, source, symbol: 'G' });
      assert.equal(await api.replaceChords(songId, auto), false);
      assert.equal(await api.replaceChords(songId, auto, () => false), false);
      assert.equal(await api.replaceChords(songId, [], () => true), false);
      assert.equal((await api.listChords(songId))[1].source, source);
      assert.equal(await api.replaceChords(songId, auto, () => true), true);
    }
  } finally { delete globalThis.window; }
});
