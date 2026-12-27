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
      export * from './src/lib/lyrics';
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
  verify('E/G#',4,qualities[''],8);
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
  assert.deepEqual(lines.filter(l => l.kind === 'instrumental').map(l => l.label), ['Intro', 'Solo', 'Outro']);
  assert.deepEqual(lines.filter(l => l.kind === 'lyric').map(l => l.syllables[0].chord), ['G', 'C']);
});

const C7 = [...C,70], Cmaj7 = [...C,71], Csus = [60,65,67], Dm = [62,65,69];
test('a 4/4 strum keeps its shape through transient sevenths and a suspension', () => {
  for (const sequence of [[C,C7,C,Cmaj7],[Cmaj7,C,Csus,C],[C,Csus,C,C7]]) {
    assert.deepEqual(chart(sequence.map((chord,i)=>[chord,i*480])), [[0,'C']]);
  }
});
test('a half-beat fill between strums is not a new harmony', () => {
  const parts = [[C,0,720],[Dm,720,240],[C,960,480],[C7,1440,240],[C,1680,240]];
  assert.deepEqual(chart(parts, tempos), [[0,'C']]);
});
test('alternating bass under repeated upper triads is not a new minor seventh', () => {
  const parts = [36,45,36,45].flatMap((bass,i)=>[[C,i*480], [[bass],i*480,480,1]]);
  assert.deepEqual(chart(parts),[[0,'C']]);
});
test('broken accompaniment with passing notes does not oscillate between relative chords', () => {
  const parts = [48,64,67,64,45,60,64,67,48,64,67,64,45,60,64,67]
    .map((note,i)=>[[note],i*120,120]);
  assert.deepEqual(chart(parts),[[0,'C']]);
});
test('meter-aware smoothing keeps structural changes with transient colors', () => {
  assert.deepEqual(chart([[C],[C7,480],[G,960],[[...G,65],1440]],tempos),[[0,'C'],[960,'G']]);
  assert.deepEqual(chart([[C],[Csus,480],[C,960],[G,1440,1440]],[],[3,4]),[[0,'C'],[1440,'G']]);
  assert.deepEqual(chart([[C,0,360],[C7,360,360],[G,720,720]],[],[6,8]),[[0,'C'],[720,'G']]);
  assert.deepEqual(chart([[C,0,960],[C7,960,960],[G,1920,1920]]),[[0,'C'],[960,'C7'],[1920,'G']]);
});
test('sustained accompaniment wins over simultaneous moving upper notes', () => {
  const parts = [[C,0,960],[G,960,960],[[71],0,480],[[76],480,480],[[72],960,480],[[69],1440,480]];
  assert.deepEqual(chart(parts),[[0,'C'],[960,'G']]);
  assert.deepEqual(chart([[C,0,1920],[[67,71,74],480,480],[[62,65,69],960,480],[[67,71,74],1440,480]]),[[0,'C']]);
  assert.deepEqual(chart([[C,0,1920],[[55],0,1920],[[57,60,64],480,240],[[62,65,69],1440,240]]),[[0,'C']]);
});
test('alternating short seventh types resolve to their common major triad', () => {
  assert.deepEqual(chart([C7,Cmaj7,C7,Cmaj7].map((c,i)=>[c,i*480])),[[0,'C']]);
});
test('well-supported fast bass and block changes remain playable at their real ticks', () => {
  const chords = [[36,...C],[43,...G],[45,...Am],[41,57,60,65]];
  assert.deepEqual(chart(chords.map((c,i)=>[c,i*480])),[[0,'C'],[480,'G'],[960,'Am'],[1440,'F']]);
});
test('highlight and current cue agree across instrumental repeats, lyrics, seeks and end', () => {
  const chords = cues([0,'C'],[960,'G'],[3840,'Am'],[4430,'F']);
  const events = [3840,4440,4800].map(tick=>({tick,lineIndex:0,text:'la'}));
  for (const tick of [0,959,960,1919,1920,3839,3840,4430,4429,5279,5280]) {
    const cue=api.chordCue(chords,tick,5280,480,2);
    for (const view of [api.KaraokeStage,api.SongbookOverlay]) {
      const html = renderToStaticMarkup(createElement(view, {open:true,events,chords,tick,ppq:480,endTick:5280,keyShift:2,groupMute:{}}));
      const hits=[...html.matchAll(/(?:<b class="now">|sb-step now"><b>|-chord hit">)([^<]+)/g)].map(m=>m[1]);
      assert.deepEqual(hits,cue.shape?[cue.shape]:[],view.name+' tick '+tick);
    }
  }
});
test('the held tail of a lyric does not add a phantom measure to the instrumental chart', () => {
  const events = [0,1200].map(tick=>({tick,lineIndex:0,text:'la'}));
  const lines = api.buildSongbookLines(events,cues([0,'C'],[1920,'G'],[3840,'Am']),480,5760);
  assert.equal(chartText(lines),'G / Am /');
  assert.equal(lines[1].start,1920);
  const fill=api.buildSongbookLines([...events,{tick:3840,lineIndex:1,text:'la'}],
    cues([0,'C'],[1920,'G'],[3840,'Am']),480,4320);
  assert.equal(fill.length,2);
  assert.equal(fill[0].tail[0].symbol,'G');
  assert.equal(fill[1].syllables[0].chord,'Am');
});
test('Thai CUR positions survive combining marks, leading and trailing vowels and real spaces', () => {
  const text='เก้าอี้  น้ำผึ้ง ปู่ย่า';
  const bytes=Uint8Array.from(Array.from('\n\n\n\n'+text,c=>c===' '||c==='\n'?c.charCodeAt(0):c.charCodeAt(0)-0xe00+0xa0));
  const cur=new Uint16Array(Array.from({length:text.length+1},(_,i)=>i));
  const result=api.buildLyricTimeline(bytes,new Uint8Array(cur.buffer),480);
  assert.equal(result.events.map(e=>e.text).join(''),text);
  assert.equal(result.events.at(-1).tick,text.length*20);
  assert.equal(result.events.find(e=>e.text.startsWith('ป')).tick,(text.indexOf('ป')+1)*20);
});
test('held shapes follow each lyric line without adding cues or changing source ticks', () => {
  const events=[0,480,960,1440].map((tick,i)=>({tick,lineIndex:i,text:'la'}));
  const chords=cues([0,'C'],[480,'C'],[1440,'G']);
  const original=structuredClone(chords);
  const lines=api.buildSongbookLines(events,chords,480,1920);
  assert.deepEqual(lines.map(l=>l.syllables[0].chord),['C','C','C','G']);
  assert.deepEqual(lines.map(l=>l.syllables[0].chordTick),[0,480,480,1440]);
  assert.deepEqual(lines.map(l=>l.start),[0,480,960,1440]);
  assert.deepEqual(chords,original);
  assert.equal(api.chordCue(chords,960,1920,480,0).next,'G');
});
test('short vocal break and early pickup show the next lyric with its actual chord', () => {
  const events=[[240,0],[720,0],[2160,1],[2640,1],[3120,1]].map(([tick,lineIndex])=>({tick,lineIndex,text:'la'}));
  const chords=cues([0,'C'],[1680,'D/F#'],[2620,'G']);
  const lines=api.buildSongbookLines(events,chords,480,3600);
  assert.deepEqual(lines.map(l=>l.kind),['lyric','lyric']);
  assert.deepEqual(lines.map(l=>l.start),[240,2160]);
  assert.deepEqual(lines[1].syllables.map(s=>[s.chord,s.chordTick]),[['D/F#',1680],['G',2620],[undefined,undefined]]);
  assert.equal(lines[1].syllables[0].chordId,chords[1].id);
  for (const view of [api.KaraokeStage,api.SongbookOverlay]) {
    for(const tick of [1680,2160,2620,2619,2160,1679,0]) {
      const html=renderToStaticMarkup(createElement(view,{open:true,events,chords,tick,ppq:480,endTick:3600,keyShift:2,groupMute:{}}));
      assert.deepEqual([...html.matchAll(/-chord hit">([^<]+)/g)].map(m=>m[1]),[api.chordCue(chords,tick,3600,480,2).shape]);
    }
  }
});
test('boundary change supersedes the one-bar fill at the next vocal', () => {
  const events=[0,2400,2880].map((tick,lineIndex)=>({tick,lineIndex,text:'la'}));
  const lines=api.buildSongbookLines(events,cues([0,'C'],[480,'G'],[2400,'F']),480,3360);
  assert.deepEqual(lines.map(l=>l.kind),['lyric','lyric','lyric']);
  assert.deepEqual(lines[0].tail.map(c=>[c.symbol,c.tick,c.barEnd]),[['G',480,true]]);
  for(const line of lines.slice(1)) assert.deepEqual(line.syllables.map(s=>[s.chord,s.chordTick]),[['F',2400]]);
});
test('one bar stays attached to vocals, a pickup belongs to the next line and longer solos keep bars', () => {
  for(const beats of [3,4]){
    const bar=beats*480;
    const meter=[{tick:0,numerator:beats,denominator:4}];
    const events=[bar-480,2*bar].map((tick,lineIndex)=>({tick,lineIndex,text:'เก้าอี้'}));
    const chords=cues([0,'C'],[bar,'G'],[bar+480,'Am'],[2*bar-240,'E/G#']);
    const original=structuredClone(chords);
    const lines=api.buildSongbookLines(events,chords,480,2*bar+480,meter);
    assert.equal(lines.length,2);
    assert.deepEqual(lines[0].tail.map(c=>[c.symbol,c.tick]),[['G',bar],['Am',bar+480]]);
    assert.equal(lines[1].syllables[0].chord,'E/G#');
    assert.equal(lines[1].start,bar*2);
    assert.equal(api.displayStart(lines[1]),bar*2-240);
    assert.deepEqual(chords,original);
    events[1].tick=4*bar;
    const solo=api.buildSongbookLines(events,cues([0,'C'],[bar,'G'],[3*bar,'Am']),480,4*bar+480,meter);
    assert.equal(chartText(solo),'G / G / Am /');
    assert.equal(solo.at(-1).syllables[0].chord,'Am');
  }
});
test('optional detail retains deliberate variations without altering the default', () => {
  const data=fixture([[C],[C7,480],[C,960,960]]);
  assert.deepEqual(api.analyzeChords(data,'test','detailed').map(c=>c.symbol),['C','C7','C']);
  assert.deepEqual(api.analyzeChords(data,'test').map(c=>c.symbol),['C']);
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
  const inversion = [[C, 0, 960], [[40], 0, 960]];
  assert.deepEqual(chart(inversion), [[0, 'C/E']]);
  assert.deepEqual(api.analyzeChords(fixture(inversion),'test','detailed').map(c=>c.symbol),['C/E']);
  assert.deepEqual(chart([[C, 0, 1920], [[36]], [[40], 480], [[43], 960], [[36], 1440]]), [[0, 'C']]);
});
test('both modes retain stable inversions, leaving MIDI and chord quality intact', () => {
  const data = fixture([[[44,56,59,64],0,960],[[42,54,57,62],960,960],
    [[43,55,59,64],1920,960],[[44,56,59,62,64],2880,960]]);
  const bytes = data.slice(0);
  assert.deepEqual(api.analyzeChords(data,'test').map(c=>c.symbol), ['E/G#','D/F#','Em/G','E7/G#']);
  assert.deepEqual(api.analyzeChords(data,'test','detailed').map(c=>c.symbol),['E/G#','D/F#','Em/G','E7/G#']);
  assert.deepEqual(data,bytes);
});
test('sustained low thirds need no octave double and appear in current, next and songbook', () => {
  const data=fixture([[[44,59,64],0,960],[[42,57,62],960,960]]);
  const rows=api.analyzeChords(data,'test');
  assert.equal(chartText(api.buildSongbookLines([],rows,480,1920)),'E/G# D/F# /');
  const cue=api.chordCue(rows,0,1920,480,0);
  assert.deepEqual([cue.shape,cue.next,cue.beats],['E/G#','D/F#',2]);
  assert.equal(api.chordCue(rows,960,1920,480,2).shape,'E/G#');
  assert.equal(api.chordCue(rows,0,1920,480,-2).shape,'D/F#');
});
test('passing bass and walking notes cannot borrow a long duration from a sustained triad', () => {
  assert.deepEqual(chart([[[56,59,64],0,1920],[[44],0,480],[[47],480,480],[[40],960,960]]),[[0,'E']]);
  assert.deepEqual(chart([[[42,54,57,62],0,480],[[38,54,57,62],480,1440]]),[[0,'D']]);
});
test('bass changes under reattacked chords make no extra cue, slash or countdown', () => {
  const parts=[40,44,47,40].map((bass,i)=>[[bass,56,59,64],i*960,960]);
  const rows=api.analyzeChords(fixture(parts),'test');
  assert.deepEqual(rows.map(c=>[c.tick,c.symbol]),[[0,'E']]);
  assert.equal(chartText(api.buildSongbookLines([],rows,480,3840)),'E / E /');
  for (const tick of [0,720,960,1920,2880]) {
    const cue = api.chordCue(rows,tick,3840,480,0);
    assert.equal(cue.shape,'E');
    assert.equal(cue.next,undefined);
  }
});
test('manual and imported slash chords survive analysis, display, transposition and bar lines', () => {
  const custom=[{tick:0,id:'m',symbol:'E/G#',source:'manual'},{tick:1920,id:'i',symbol:'D/F#',source:'import'}];
  const generated=api.analyzeChords(fixture([[[44,56,59,64],0,1920],[[42,54,57,62],1920,1920]]),'test');
  const {inserts,protectedRows}=api.planChordAnalysis(custom,generated,'keep');
  assert.deepEqual(inserts,[]);
  const rows=api.chordsForDisplay([...generated,...protectedRows]);
  assert.deepEqual(rows,custom);
  assert.equal(chartText(api.buildSongbookLines([],rows,480,3840)),'E/G# / D/F# /');
  assert.equal(api.chordCue(rows,0,3840,480,2).next,'E/G#');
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
    title: 'เพลงทดสอบ', current: original, generated: analyzed, detailed: false, onDetail() {}, onApply() {}, onCancel() {}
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

test('stale mixed caches refresh once and preserve manual/import rows in SQLite', () =>
  withTestSongs(async before => {
    assert.ok(api.CHORD_ANALYSIS_VERSION > 3);
    assert.ok(api.needsChordAnalysis([]));
    assert.ok(api.needsChordAnalysis([{source:'auto', version:3},...before]));
    assert.equal(api.needsChordAnalysis(before.filter(c=>c.source!=='auto')), false);
    const refresh = () => api.saveChordAnalysis(target,analyzed,'keep',()=>true,()=>assert.fail(),api.needsChordAnalysis);
    assert.equal(await refresh(), true);
    const after = await api.listChords(target);
    assert.deepEqual(after.filter(c=>c.source!=='auto'),before.filter(c=>c.source!=='auto'));
    assert.deepEqual(after.filter(c=>c.source==='auto'),[analyzed[2]]);
    assert.equal(await refresh(), false);
    assert.deepEqual(await api.listChords(target),after);
  }));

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
