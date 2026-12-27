// Browser integration check. Application uses synthetic storage, songs and a silent synth.
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import tone from '@tonejs/midi';

const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
assert.ok(existsSync(chrome));
const midi = new tone.Midi();
const backing = midi.addTrack();
const C = [60,64,67], G = [55,59,62];
[C,[...C,70],C,[...C,71]].forEach((notes,i)=>notes.forEach(pitch=>
  backing.addNote({midi:pitch,ticks:i*480,durationTicks:480,velocity:.8})));
[G,[57,60,64],[53,57,60],[44,56,59,64],[42,54,57,62]].forEach((notes,i)=>notes.forEach(pitch=>
  backing.addNote({midi:pitch,ticks:(i+1)*1920,durationTicks:1920,velocity:.8})));
const mocks = `
const midiBuffer = new Uint8Array(${JSON.stringify([...midi.toArray()])}).buffer;
const song = { id:'mock', title:'ทดสอบกีตาร์', artist:'เพลงจำลอง', fileName:'test.emk',
  ppq:480, duration:12, tempo:120, key:'C', decodeStatus:'decoded', lyricLines:[],
  lyricEvents:[
    ['ท้อง','ฟ้า','กว้าง','ใหญ่',' ','แสง','สี','ทอง','ส่อง','ทั่ว','น้ำ'],
    ['ดีด','สาย','เบา','เบา',' ','ฟัง','เสียง','เพลง','ยาม','เช้า'],
    ['ลม','โชย','ผ่าน','มา',' ','พา','ใจ','ให้','สุข','สันต์']
  ].slice(0,2).flatMap((words,lineIndex) => words.map((text,i)=>
    ({lineIndex, text, tick:lineIndex*3840+(i<5?i*400:1920+(i-5)*300)}))) };
const tracks = ['Guitar','Drums','Bass','Keys','Keys'].map((family,i)=>({
  id:'t'+i, songId:song.id, family, name:family+i, trackIndex:i, channels:[i===4?8:i], baseVolume:100,
  volume:80, solo:false, muted:i===4, drumCategory:i===1?'kick':undefined
}));
const groups=tracks.slice(0,4).map(t=>({id:t.family,name:t.family,songId:song.id,volume:100,baseVolume:100,
  muted:false,solo:false,trackIds:tracks.filter(b=>b.family===t.family).map(b=>b.id)}));
const gains = window.gains ??= {};
class AudioPlayer {
  currentTime=0; clear() {window.playing=false} destroy(){} unlock(){} setTempo(){} setMasterMute(){}
  play() {window.playing=true} pause() {window.playing=false} seek(t) {this.currentTime=t}
  loadAndPlay() {this.isLoaded=true; this.play()} setChannelGain(i,g) {gains[i]=g}
}
let rows = ['Dm','F','G'].map((symbol,i)=>({symbol,tick:[240,5760,1920][i],id:'stored'+i,version:3,
  source:['auto','manual','import'][i],songId:song.id}));
const planChordAnalysis = (current,generated,mode) => {
  const protectedRows=current.filter(c=>c.source!=='auto');
  return {protectedRows,inserts:generated.filter(c=>mode==='all'||!protectedRows.some(u=>u.tick===c.tick))};
};
const hooks = {
  AudioPlayer, openLibraryDb:async()=>{}, resolveSongFile:async()=>({}), updateSong:async()=>{}, noteSongPlayed:()=>{}, warmPersistedRootPermissions:async()=>{}, DRUM_CATEGORIES:[], supportsDirectoryPicker:()=>true, routeMidi:()=>({bytes:new ArrayBuffer(1),
    sharedTracks:[], trackChannels:new Map(tracks.map((t,i)=>[i===1?'drum:kick':String(i),i]))}),
  getLibraryCounts:()=>({all:1,favorites:0,recent:1,playlisted:1}),
  listPlaylists:()=>[{id:'pl',name:'เล่นกีตาร์',count:1}],
  searchSongs:()=>[song], buildRecommendations:()=>({upNext:[],forYou:[song]}),
  loadSoundFont:()=>({data:new ArrayBuffer(8), name:'test.sf2'}),
  decodeEmk:()=>({song,tracks,midiBuffer}), applyDecodeToSong:()=>song,
  listChords:()=>rows.slice(),planChordAnalysis,
  saveChordAnalysis:(id,generated,mode,current,confirm,eligible)=>{
    if(id!==song.id || !current() || mode!=='keep' || (eligible && !eligible(rows))) return false;
    const {protectedRows,inserts}=planChordAnalysis(rows,generated,mode);
    rows=[...protectedRows,...inserts];
    window.saved=rows;
    return true;
  },
  listTracks:()=>tracks.slice(), listGroups:()=>groups.slice(),
  putTrack:t=>{tracks[tracks.findIndex(a=>a.id===t.id)]=t}, putGroup:g=>{groups[groups.findIndex(a=>a.id===g.id)]=g}
};
module.exports=new Proxy(hooks,{get(obj,k){return k==='__esModule'?false:obj[k]??(()=>{})}});
`;
const code = (await build({
  write:false,bundle:true,minify:true,jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},
  plugins:[{name:'fixtures',setup(b){
    b.onResolve({filter:/\/lib\/(audio|db|sqlite|library|emk|fsAccess|studioBackup|recommend|trackRouting)$/},
      ()=>({path:'fixture.cjs',namespace:'test'}));
    b.onLoad({filter:/.*/,namespace:'test'},()=>({contents:mocks}));
  }}],
  stdin:{loader:'tsx',resolveDir:process.cwd(),contents:`
import {createRoot} from 'react-dom/client';
import App from './src/App';
import {applyTheme,loadTheme} from './src/lib/theme';
applyTheme(loadTheme());
const issues=[];
const q=s=>document.querySelector(s);
const all=s=>[...document.querySelectorAll(s)];
const check=(value,msg)=>{if(!value) issues.push(msg)};
const sleep=(n=80)=>new Promise(r=>setTimeout(r,n));
const box=e=>e.getBoundingClientRect();
const tap=async e=>{e.dispatchEvent(new PointerEvent('pointerdown',{pointerType:'touch',bubbles:true}));e.click();await sleep()};
async function test(){
  createRoot(q('#app')).render(<App/>);
  await sleep(250);
  if(innerWidth<=900)await tap(all('.mobile-tab-bar button')[1]);
  await tap(all('.nav-item')[2]);
  check(q('.side-pl-main')?.textContent.includes('เล่นกีตาร์'),'playlist');
  let searchFocused=false;
  q('.search input').addEventListener('focus',()=>{searchFocused=true});
  window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyK',ctrlKey:true,bubbles:true}));
  await sleep();
  const input=q('.search input');
  check(searchFocused || input===document.activeElement,'keyboard search');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'ทดสอบ');
  input.dispatchEvent(new Event('input',{bubbles:true}));
  await sleep(350);
  check(q('.search-hit .rec-hit')?.textContent.includes('ทดสอบ'),'search results');
  await tap(q('.search-hit .rec-hit'));
  await sleep(180);
  check(window.saved?.length===6 && window.saved.some(c=>c.id==='stored1') &&
    window.saved.some(c=>c.id==='stored2') && !window.saved.some(c=>c.id==='stored0'),'automatic refresh');
  check(q('.k-row.singing') && all('.k-row').length===2,'lyrics');
  check(document.documentElement.dataset.theme==='light','light');
  check(document.documentElement.scrollWidth<=innerWidth,'page overflow');
  const mixer=q('.mixer-expand');
  check(mixer.ariaExpanded==='false','collapsed');
  const buttons=all('.quick-mute');
  check(buttons.length===5 && buttons.every(b=>box(b).height>=44 && box(b).width>=44),'touch targets');
  await tap(q('.play'));
  const original=JSON.stringify(window.gains);
  check(window.playing && window.gains[0]===.8 && window.gains[4]===0,'playback');
  await tap(mixer);
  await tap(all('#mixer-details [role=tab]')[1]);
  check(all('.mix-card').length===5 && q('.mix-card input').value==='80','track controls');
  await tap(mixer);
  check(window.playing && JSON.stringify(window.gains)===original,'expand keeps playing and gains');
  await tap(buttons[0]);
  check(buttons[0].ariaPressed==='true' && window.gains[0]===0 && window.gains[2]===.8,'mute guitar');
  await tap(buttons[0]);
  check(window.gains[0]===.8,'unmute guitar');
  await tap(buttons[3]);
  check(window.gains[4]===.8 && buttons[3].ariaPressed==='false','guide');
  await tap(buttons[3]);
  await tap(q('.play'));
  check(!window.playing,'pause');
  check(q('.chord-preview strong')?.textContent==='C' && q('.chord-preview').textContent.includes('4 จังหวะ'),'cue');
  await tap(q('.k-row.singing .k-chord'));
  check(q('.chord-box strong')?.textContent==='C' && q('.guitar-grid'),'chord box');
  check(!window.playing,'diagram does not start playback');
  check(!q('.chord-box') || box(q('.stage-lyrics')).right <= box(q('.chord-box')).left ||
    box(q('.stage-lyrics')).bottom <= box(q('.chord-box')).top,'box overlap');
  await tap(q('.stage-actions button'));
  check(q('.sb-scroll') && q('.sb-cues .guitar-grid'),'songbook');
  await tap(all('.sb-chord')[1]);
  check(!window.playing && q('.sb-cues .chord-box strong')?.textContent==='G','songbook tap');
  await tap(q('.sb-controls > button:last-child'));
  await tap(q('.k-row.singing .k-chord'));
  const set=all('.pills button');
  await tap(set[1]);
  check(q('.chord-box strong')?.textContent===q('.chord-preview strong')?.textContent &&
    q('.chord-box strong')?.textContent!=='C' && q('.guitar-grid'),'transpose');
  await tap(set[3]);
  check(q('.chord-box strong')?.textContent==='C' && q('.guitar-grid'),'capo');
  await tap(set[2]); await tap(set[0]);
  const scrub=async value=>{
    const slider=q('.slider.progress');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(slider,String(value));
    slider.dispatchEvent(new Event('input',{bubbles:true}));
    await sleep();
  };
  await scrub(3);
  check(q('.chord-preview strong')?.textContent==='G' && q('.chord-preview').textContent.includes('2 จังหวะ'),'seek');
  await tap(set[5]);
  check(q('.chord-preview').textContent.includes('2 จังหวะ'),'tempo preserves beat');
  await tap(set[4]);
  await scrub(8);
  check(q('.k-step b.now')?.textContent==='E/G#' && q('.chord-preview strong')?.textContent==='E/G#' &&
    all('.chord-preview strong')[1]?.textContent==='D/F#','instrumental current');
  await tap(q('.chord-preview button'));
  check(q('.chord-box strong')?.textContent==='E/G#' && q('.guitar-grid'),'inversion chart');
  await tap(q('.stage-actions button'));
  check(q('.sb-step.now b')?.textContent==='E/G#' && all('.sb-slash').length===2,'songbook bars');
  await scrub(10);
  check(q('.sb-step.now b')?.textContent==='D/F#' && q('.k-step b.now')?.textContent==='D/F#' &&
    q('.sb-cues strong')?.textContent==='D/F#','same timeline');
  await tap(q('.sb-controls > button:last-child'));
  await scrub(12);
  check(!q('.k-step b.now'),'no stale ending');
  check(!q('.chord-preview'),'end');
  await scrub(0);
  await tap(q('.chord-preview button'));
  check(q('.chord-preview strong')?.textContent==='C' && q('.k-row.waiting .k-chord'),'return to start with visible next chord');
  for (const el of all('.k-text,.k-chord')) {
    const r=box(el), line=box(el.closest('.k-line'));
    check(r.right<=line.right+1 && r.left>=line.left-1,'lyric clipping '+[r.right,line.right]);
  }
  check(document.documentElement.scrollWidth<=innerWidth,'overflow with diagram');
  if(innerWidth===844)check(box(buttons[0]).bottom<=box(q('.mobile-tab-bar')).top,'tabs cover mixer');
  const expandChart=q('section.card:not(.mixer-card) > .card-head');
  await tap(expandChart);
  await tap(all('.chord-tools button')[1]);
  const detail=q('.chord-analysis input[type=checkbox]');
  check(!detail.checked && q('.chord-analysis input[value=keep]').checked,'songbook keep default');
  const preview=q('.chord-analysis [role=status]').textContent;
  await tap(detail);
  check(detail.checked && preview!==q('.chord-analysis [role=status]').textContent,'detailed preview');
  await tap(q('.chord-analysis .dialog-actions button'));
  check(!q('.chord-analysis') && window.saved.length===6 && all('.chord-list li').length===6,'cancel detailed');
  await tap(expandChart);
  input.blur();
  scrollTo(0,0);
  if(innerWidth<=900)check(box(q('.stage-lyrics')).bottom<=box(q('.mobile-tab-bar')).top,'tabs cover stage');
}
test().catch(e=>issues.push(e.message)).finally(()=>{
  parent.postMessage({width:innerWidth,height:innerHeight,issues},'*');
});
` }
})).outputFiles[0].text;
const base=resolve(tmpdir()), dir=mkdtempSync(join(base,'emk-player-'));
try {
  const path=join(dir,'player.html');
  const frames=[[1440,900],[390,844],[844,390]].map(([w,h])=>
    '<iframe width="'+w+'" height="'+h+'" src="scene.html"></iframe>').join('');
  writeFileSync(join(dir,'scene.html'), '<!doctype html><meta charset="utf-8"><style>'+readFileSync('src/styles.css','utf8')+'</style><body><div id="app"></div><script>'+code.replaceAll('</script','<\\/script')+'</script>');
  writeFileSync(path, '<!doctype html><style>body{margin:0;background:#bbb}iframe{border:0;vertical-align:top}</style><body><pre hidden id="results"></pre><script>onmessage=e=>document.querySelector("#results").textContent+=JSON.stringify(e.data)+";"</script>'+frames);
  const args=['--headless','--no-first-run','--disable-background-networking','--disable-sync','--disable-extensions',
    '--user-data-dir='+dir,'--window-size=1440,1750','--virtual-time-budget=10000','--dump-dom',pathToFileURL(path).href];
  const run=spawnSync(chrome,args,{windowsHide:true,encoding:'utf8',timeout:30000});
  const results=run.stdout?.match(/<pre [^>]*id="results">(.*?)<\/pre>/)?.[1];
  console.log(results || run.stdout?.slice(-420) || run.stderr?.slice(-500));
  assert.equal(results?.match(/"issues":\[\]/g)?.length,3);
  if (process.argv.includes('--screenshot')) {
    for (const [name, w, h] of [['Desktop',1440,900],['Portrait',390,844],['Landscape',844,390]]) {
      const file = resolve('node_modules/.tmp/EMK-'+name+'.png');
      // Chrome enforces a minimum outer window width. Keep the actual app viewport exact.
      const scene = join(dir, name+'.html');
      writeFileSync(scene,'<!doctype html><style>body{margin:0;overflow:hidden}iframe{border:none}</style><iframe width="'+w+'" height="'+h+'" src="scene.html"></iframe>');
      const capture = spawnSync(chrome, [...args.slice(0,5), '--hide-scrollbars', '--window-size='+w+','+h,
        '--virtual-time-budget=10000','--screenshot='+file,pathToFileURL(scene).href],
        {windowsHide:true, encoding:'utf8', timeout:30000});
      assert.equal(capture.status,0,capture.stderr?.slice(-300));
      const bytes = readFileSync(file);
      console.log(name,bytes.readUInt32BE(16),bytes.readUInt32BE(20),bytes.length);
    }
  }
} finally {
  if(dirname(dir)===base && dir.startsWith(join(base,'emk-player-'))) rmSync(dir,{recursive:true,force:true,maxRetries:4});
}
