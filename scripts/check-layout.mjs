// Run with Node and a local Chromium browser (CHROME_PATH). No app data or network.
import { buildSync } from 'esbuild';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
assert.ok(existsSync(chrome), 'Set CHROME_PATH to your Chrome executable');
const code = buildSync({
  write: false, bundle: true, jsx: 'automatic', minify: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { KaraokeStage } from './src/components/KaraokeStage';
import { SongbookOverlay } from './src/components/SongbookOverlay';
const css = ${JSON.stringify(readFileSync('src/styles.css','utf8'))};
const results = [];
for (const [width,height] of [[1440,900],[390,844],[844,390]]) {
  const frame = document.createElement('iframe');
  frame.width = width; frame.height = height;
  document.body.append(frame);
  const doc = frame.contentDocument;
  doc.documentElement.dataset.theme = 'light';
  doc.head.innerHTML = '<style>' + css + '</style>';
  doc.body.innerHTML = '<div id="test"></div>';
  const root = createRoot(doc.querySelector('#test'));
  const render = tree => flushSync(() => root.render(tree));
  const errors = [];
  const texts = ['ท้อง','ฟ้า','กว้าง','ใหญ่','ยาม','เช้า','นี้',' ','แสง','สี','ทอง','ส่อง','ทั่ว','พื้น','น้ำ'];
  const events = [0,1,2].flatMap(lineIndex => texts.map((text,i) =>
    ({lineIndex, text, tick: (lineIndex * 16 + i) * 240})));
  const chords = [0,1,2].flatMap(line => [0,5,10,14].map((i,n) =>
    ({symbol:['C/E','G','Am','Fmaj7'][n],tick:(line * 16+i)*240,id:line+'-'+i})));
  const props = { events, chords, tick:240, ppq:480, endTick:11520, keyShift:0, groupMute:{} };
  const box = e => e.getBoundingClientRect();
  const all = selector => [...doc.querySelectorAll(selector)];
  const contains = (a,b) => b.top >= a.top-1 && b.left >= a.left-1 && b.right <= a.right+1 && b.bottom <= a.bottom+1;
  const overlap = (a,b) => a.top < b.bottom-1 && b.top < a.bottom-1 && a.left < b.right-1 && b.left < a.right-1;
  const stage = data => <div className="app mobile-play"><header className="topbar"></header>
    <div className="shell"><aside className="sidebar"/><main className="player">
    <section className="stage-card"><div className="stage-top"/><div className="stage">
    <button className="stage-nav"/><div className="stage-lyrics"><KaraokeStage {...data}/></div>
    <button className="stage-nav"/></div></section><section className="transport-card">Playback</section>
    </main></div><nav className="mobile-tab-bar"><button>เล่นเพลง</button></nav></div>;
  for (const prefix of ['k','sb']) {
    render(prefix === 'k' ? stage(props) : <SongbookOverlay open {...props}/>);
    const region = box(doc.querySelector(prefix === 'k' ? '.stage-lyrics' : '.sb-scroll'));
    const bottom = prefix === 'k' && width <= 900 ? box(doc.querySelector('.mobile-tab-bar')).top : height;
    if(prefix==='sb') {
      if(all('.sb-text').map(t=>t.textContent).join('')!==texts.join('').repeat(3))errors.push('lost lyric text');
      const labels=all('.sb-chord').map(t=>t.textContent).filter((s,i,a)=>s!==a[i-1]);
      if(labels.join('|')!==chords.map(c=>c.symbol).join('|'))errors.push('lost cue after wrap');
    }
    const rows = all('.'+prefix+(prefix==='k'?'-row':'-line')).slice(0,2);
    if (rows.length !== 2) errors.push(prefix+' rows');
    for (const row of rows) {
      const rect = box(row);
      if (rect.bottom > bottom+1 || !contains(region, rect)) errors.push(prefix+' row clipped '+[rect.left,rect.right,rect.bottom,bottom,region.right]);
      const lyrics = [...row.querySelectorAll('.'+prefix+'-text')];
      const labels = [...row.querySelectorAll('.'+prefix+'-chord')];
      const text = lyrics.map(t=>t.textContent).join('');
      if (!text || !texts.join('').includes(text) || !labels.length) errors.push(prefix+' missing');
      for (const el of labels) {
        if (!contains(rect, box(el)) || !contains(region, box(el))) errors.push(prefix+' chord clipped');
        if (lyrics.some(t => overlap(box(t),box(el))) || labels.some(t=>t!==el && overlap(box(t),box(el)))) errors.push(prefix+' collision');
      }
      if (lyrics.some(t=>!contains(rect,box(t)))) errors.push(prefix+' text clipped');
    }
  }
  const visited = new Set();
  for (const event of events.slice(0,texts.length)) {
    render(stage({...props,tick:event.tick}));
    const active = all('.k-row.singing .k-text').map(t=>t.textContent).join('');
    if (!active.includes(event.text)) errors.push('timing');
    for (const label of all('.k-row.singing .k-chord')) visited.add(label.textContent);
  }
  if (visited.size!==4) errors.push('lost chord');
  render(stage({...props,events:[],chords: Array.from({length:16}, (_,i)=>({tick:i*960,symbol:i%2?'Fmaj7':'C/E',id:String(i)})), endTick:15360}));
  for (const el of all('.k-step')) if (!contains(box(el.closest('.k-row')),box(el))) errors.push('instrument clipped');
  // Verify held shapes on forced visual wraps and across a short breath. The
  // carried label must not rewind a row, duplicate a change, or move a seek.
  const longEvents=Array.from({length:42},(_,i)=>({lineIndex:0,text:'ทดสอบ',tick:i*120}));
  const held={...props,events:longEvents,chords:[{id:'inv',symbol:'D/F#',tick:0}],endTick:5400};
  for (const prefix of ['k','sb']) {
    let seek=-1;
    const show=data=>render(prefix==='k'?stage(data):<SongbookOverlay open {...data} onSeekPlay={t=>seek=t}/>);
    show({...held,tick:0});
    const selector=prefix==='k'?'.k-row':'.sb-line';
    const wrapped=all(selector);
    if(wrapped.length<2) errors.push(prefix+' no wrap');
    for(const row of wrapped){
      const first=row.querySelector('.'+prefix+'-syl');
      const label=first?.querySelector('.'+prefix+'-chord');
      if(label?.textContent!=='D/F#' || !contains(box(row),box(label)))errors.push(prefix+' missing carry');
    }
    if(prefix==='sb' && wrapped.length>1){
      wrapped[1].querySelector('.sb-seek').click();
      if(seek!==wrapped[0].querySelector('.sb-text').textContent.length/'ทดสอบ'.length*120)errors.push('seek changed by carry');
    }
    const thai = 'เก้าอี้  น้ำผึ้ง ใบไม้ ปู่ย่า';
    const thaiEvents=Array.from(thai,(text,i)=>({text,lineIndex:0,tick:i*80}));
    const sample={...props,events:thaiEvents,endTick:thaiEvents.length*80,
      chords:[{id:'first',tick:0,symbol:'D/F#'},{id:'second',tick:320,symbol:'Cmaj7'}]};
    show({...sample,tick:160});
    const thaiRows=all('.'+prefix+'-text');
    const joined=thaiRows.map(n=>n.textContent).join('');
    if(joined!==thai || thaiRows.some(el=>el.childNodes.length!==1))errors.push(prefix+' Thai source');
    for(const el of thaiRows){
      const node=el.closest(selector);
      const plain=el.cloneNode(true);
      plain.style.cssText='position:absolute;white-space:pre;width:max-content';
      el.parentElement.append(plain);
      if(Math.abs(box(plain).width-box(el).width)>1 || !contains(box(node),box(el)))errors.push(prefix+' spacing '+[box(plain).width,box(el).width,box(node).width]);
      plain.remove();
      if(/^[ะาำๅัิ-ฺ็-๎]|[เแโใไ]$/.test(el.textContent))errors.push(prefix+' split vowel');
      const labels=[...node.querySelectorAll('.'+prefix+'-chord')];
      for(const label of labels){
        if(!contains(box(node),box(label)) || overlap(box(label),box(el)) ||
          labels.some(other=>other!==label && overlap(box(other),box(label))))errors.push(prefix+' overlay collision');
      }
    }
    const wipe=()=>parseFloat(all('.'+prefix+'-text')[0].style.getPropertyValue('--wipe'));
    const before=wipe();
    show({...sample,tick:480});
    if(!(wipe()>before))errors.push(prefix+' wipe timing');
    show({...sample,tick:160});
    if(wipe()!==before)errors.push(prefix+' backward timing');
    const gap={...props,events:[[0,0],[480,0],[1920,1],[2400,1]].map(([tick,lineIndex])=>({tick,lineIndex,text:'ทดสอบ'})),
      chords:[{tick:0,symbol:'C',id:'a'},{tick:1440,symbol:'G',id:'b'},{tick:2400,symbol:'Am',id:'c'}],endTick:2880};
    for(const tick of [0,1440,1920,2400,1919,1439]){
      show({...gap,tick});
      const active=all('.'+prefix+'-chord.hit');
      if(active.length!==1 || active[0]?.textContent!==(tick<1440?'C':tick<2400?'G':'Am'))errors.push(prefix+' wrong highlight');
      if(all(selector+'.instrumental').length || all('.'+prefix+'-chord').filter(el=>el.textContent==='G').length!==1)errors.push(prefix+' phrase');
    }
    const fill={...props,events:[1440,3840].map((tick,lineIndex)=>({tick,lineIndex,text:'เก้าอี้  น้ำผึ้ง'})),
      chords:['C','D/F#','G','Am'].map((symbol,i)=>({id:String(i),symbol,tick:[0,1920,2880,3840][i]})),endTick:4320};
    for(const tick of [1440,1920,2880,3839,1920]){
      show({...fill,tick});
      const tail=doc.querySelector('.lyric-tail');
      if(!tail || tail.textContent!=='D/F#G/' || all(selector+'.instrumental').length){errors.push(prefix+' missing fill');continue;}
      const row=tail.closest(selector);
      const text=row.querySelector('.'+prefix+'-text');
      if(!text || overlap(box(text),box(tail)) || !contains(box(row),box(tail)) || tail.scrollWidth>tail.clientWidth+1)
        errors.push(prefix+' fill clipped');
      const hits=all('.'+prefix+'-chord.hit, .lyric-tail .hit');
      if(hits.length!==1 || hits[0].textContent!==(tick<1920?'C':tick<2880?'D/F#':'G'))errors.push(prefix+' fill timing');
    }
  }
  results.push({width,height,errors:[...new Set(errors)]});
  root.unmount();
  frame.remove();
}
document.body.textContent = JSON.stringify(results);
` }
}).outputFiles[0].text;
const base = resolve(tmpdir());
const folder = mkdtempSync(join(base, 'emk-viewport-'));
try {
  const path = join(folder, 'check.html');
  writeFileSync(path, '<!doctype html><meta charset="utf-8"><body><script>' + code.replaceAll('</script', '<\\/script') + '</script>');
  const run = spawnSync(chrome, ['--headless', '--no-first-run', '--disable-background-networking',
    '--disable-extensions', '--disable-sync', '--user-data-dir='+folder, '--dump-dom', pathToFileURL(path).href],
    { windowsHide: true, encoding: 'utf8', timeout: 30000, maxBuffer: 5000000 });
  const result = run.stdout?.match(/<body>(\[.*?\])<\/body>/)?.[1];
  assert.ok(result, run.error?.message || run.stderr.slice(-500) || 'Missing browser result');
  console.log(result);
  assert.ok(JSON.parse(result).every(x=>!x.errors.length));
} finally {
  if (dirname(folder) === base && folder.startsWith(join(base,'emk-viewport-'))) {
    rmSync(folder, {recursive: true, force: true, maxRetries: 3});
  }
}
