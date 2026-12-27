// node scripts/check-upgrade.mjs. Only a fresh headless Chrome profile on loopback.
// Build the previous storage code from Git in memory; never change the checkout.
import {build} from 'vite';
import {execFileSync,spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,relative,dirname} from 'node:path';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import tone from '@tonejs/midi';

const audio=process.argv.includes('--audio') ? await import('./playback-fixture.mjs') : null;
const previous='75085366c1059b97040bf3702dd07274ec205d19';
const midi=new tone.Midi(), track=midi.addTrack();
if(audio)for(let i=0;i<720;i++)track.addNote({midi:60,ticks:i*240,durationTicks:160,velocity:.85});
else for(const pitch of [60,64,67])track.addNote({midi:pitch,ticks:0,durationTicks:1920,velocity:.7});

async function bundle(old) {
  const boot=`
    import * as sql from '/src/lib/sqlite.ts';
    import * as store from '/src/lib/db.ts';
    import * as fs from '/src/lib/fsAccess.ts';
    import * as rec from '/src/lib/recommend.ts';
    import {createElement} from 'react';
    import {createRoot} from 'react-dom/client';
    import App from '/src/App.tsx';
    const old=${old};
    const check=(value,msg)=>{if(!value)throw new Error(msg)};
    const wait=n=>new Promise(resolve=>setTimeout(resolve,n));
    const q=sel=>document.querySelector(sel);
    const nativeFetch=window.fetch.bind(window);
    const send=msg=>nativeFetch('/done',{method:'POST',body:msg});
    const ids=['qa-id-91','qa-id-92','qa-id-93'], artist='ศิลปินจำลองเก้าสอง';
    const names=['คำค้นทดลองเก้าอี้','คำค้นทดลองน้ำผึ้ง','คำค้นทดลองใบไม้'];
    async function verify(){
      check(await sql.countSongs()===3,'song count');
      check((await sql.getSong(ids[0])).favorite,'favorite lost');
      check((await sql.playlistIdsForSong(ids[0])).length===1,'playlist lost');
      check((await sql.listChords(ids[0])).some(c=>c.id==='manual-qa' && c.symbol==='E/G#' && c.source==='manual'),'manual chord lost');
      check((await sql.listChords(ids[1])).some(c=>c.source==='import' && c.symbol==='D/F#'),'import lost');
    }
    async function run(){
      await sql.openLibraryDb();
      if(old){
        check(await sql.countSongs()===0,'expected empty disposable origin');
        const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle('synthetic',{create:true});
        await fs.persistDirectoryRoot('fixture',dir);
        await sql.insertRoot({id:'fixture',kind:'directory',name:'synthetic',createdAt:1});
        for(const [i,id] of ids.entries()){
          const name=id+'.emk';
          const out=await (await dir.getFileHandle(name,{create:true})).createWritable();
          const data=new Uint8Array(${JSON.stringify([...midi.toArray()])});
          await out.write(data);await out.close();
          await sql.insertSongsSkipExisting([{id,rootId:'fixture',fileName:name,fileCode:id,
            title:names[i],artist,relativePath:name,folderPath:'',size:data.length,lastModified:1,
            decodeStatus:'metadata-only',importedAt:1}]);
          await sql.updateSong(id,{favorite:i===0,titleManual:true,artistManual:true});
        }
        const pl=await sql.createPlaylist('QA');
        await sql.setSongInPlaylist(pl.id,ids[0],true);
        await sql.putChord({id:'manual-qa',songId:ids[0],source:'manual',tick:0,symbol:'E/G#'});
        await sql.putChord({id:'import-qa',songId:ids[1],source:'import',tick:0,symbol:'D/F#'});
        await store.saveSoundFont('silent-test.sf2',new ArrayBuffer(8));
        rec.noteSongPlayed(await sql.getSong(ids[2]));
        await verify();
        await sql.exportLibraryDbBytes();
        return 'PASS old seed';
      }
      await verify();
      check(rec.loadRecommendProfile().plays[ids[2]]===1,'old profile lost');
      const row=await store.getRootHandle('fixture');
      check(await row.handle.queryPermission({mode:'read'})==='granted','OPFS permission');
      let requests=0, opens=0, attempts=0;
      const proto=FileSystemHandle.prototype, request=proto.requestPermission;
      proto.requestPermission=function(...args){requests++;return request.apply(this,args)};
      const get=FileSystemFileHandle.prototype.getFile;
      FileSystemFileHandle.prototype.getFile=function(){if(this.name.endsWith('.emk'))opens++;return get.call(this)};
      createRoot(q('#app')).render(createElement(App));
      await wait(650);
      check(q('.search input') && q('.side-recs'),'cold start UI');
      // Simulate offline after loading the app. Fail on ANY outgoing API call,
      // including WebSocket handshakes, regardless of encoding or payload.
      const deny=()=>{attempts++;throw new Error('offline')};
      window.fetch=deny; navigator.sendBeacon=deny;
      XMLHttpRequest.prototype.send=deny;
      WebSocket.prototype.send=deny;
      window.WebSocket=class{constructor(){deny()}};
      window.EventSource=class{constructor(){deny()}};
      window.dispatchEvent(new Event('offline'));
      const input=q('.search input');
      function search(term){
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,term);
        input.dispatchEvent(new Event('input',{bubbles:true}));
      }
      const counts=()=>JSON.parse(localStorage.getItem('emk-local-discovery-v1')||'{}');
      search(artist.slice(0,4));await wait(90);search(artist);await wait(1300);
      check(counts().artists?.[artist]===1,'artist search count');
      search('');await wait(250);
      for(const [i,id] of ids.entries()){
        search(names[i]);await wait(i===0?1300:450);
        const hit=q('.search-hit .rec-hit');
        check(hit?.textContent.includes(names[i]),'search result '+i);
        hit.click();await wait(500);
        if(i) {q('[aria-label=เพลงถัดไป]').click();await wait(450)}
        check(!q('.root-access') && opens===i+1,'open count '+opens+' at '+i);
        check(counts().searches?.[id]===1 && counts().choices?.[id]===1,'duplicate choice '+i);
        if(!i){
          q('.play').click();await wait(400);
          check(window.qaPlaying && rec.loadRecommendProfile().plays[id]===1,'play count');
          q('.play').click();await wait(120);
          check(!window.qaPlaying,'pause');
          check(q('.side-recs .rec-hit'),'offline recommendations');
        }
      }
      check(requests===0,'unexpected permissions');
      check(!localStorage.getItem('emk-local-discovery-v1').includes(names[0]),'raw title stored');
      check(counts().artists[artist]===4,'extra search from render');
      window.confirm=()=>true;q('.clear-history').click();await wait(250);
      check(!localStorage.getItem('emk-local-discovery-v1') && !rec.loadRecommendProfile().lastSongId,'history not cleared');
      await verify();
      // Reimport an existing path with a new title while the old snapshot is queued.
      await sql.updateSong(ids[0],{titleManual:false});
      const file=await row.handle.getFileHandle(ids[0]+'.emk');
      const out=await file.createWritable();
      await out.write(new Uint8Array([1,2,3]));await out.close();
      window.showDirectoryPicker=async()=>row.handle;
      q('.menu-anchor .round-dark').click();await wait(90);
      Array.from(document.querySelectorAll('[role=menuitem]')).find(el=>el.textContent.includes('นำเข้าโฟลเดอร์')).click();
      await wait(550);
      document.querySelectorAll('.nav-item')[1].click();await wait(180);
      const queued=[...document.querySelectorAll('.queue-list .song-text b')].map(t=>t.textContent);
      check(queued.length===3 && queued[0]===ids[0],'queue reimport '+queued.length);
      const sample=await rec.buildRecommendations({});
      const all=[...sample.upNext,...sample.forYou,...sample.fresh];
      check(all.filter(t=>t.id===ids[0]).length===1 && all.find(t=>t.id===ids[0]).title===ids[0],'reimport suggestions');
      check(requests===0,'reimport prompted');
      await verify();await sql.exportLibraryDbBytes();
      check(!attempts,'unexpected outbound requests '+attempts);
      return 'PASS same URL after browser restart, OPFS/IndexedDB, three switches, zero prompts, offline search/play/recs, no requests, exact counts, clear preserves data, same ID reimport queue + recommendations';
    }
    run().then(send,e=>send('FAIL '+e.message));
  `;
  const result=await build({logLevel:'error',publicDir:false,
    build:{write:false,rollupOptions:{input:'qa-entry',output:{entryFileNames:'qa.js'}}},
    plugins:[{name:'synthetic-upgrade',enforce:'pre',
      resolveId(id){if(id==='qa-entry'||id==='@karaplay/file-coder')return '\0'+id;},
      load(id){
        if(id==='\0qa-entry')return audio?audio.instrument(boot):boot;
        if(id==='\0@karaplay/file-coder')return 'export const decodeEmkClient=midi=>({midi}), parseSongInfoClient=()=>({})';
        if(audio && /\/src\/lib\/(emk|audio)\.ts$/.test(id)){
          const code=old?execFileSync('git',['show',previous+':src/lib/'+id.split('/').at(-1)],{encoding:'utf8',windowsHide:true}):readFileSync(id,'utf8');
          if(id.endsWith('audio.ts'))return code.replace('this.synth.connect(this.masterGain);',
            'this.synth.connect(this.masterGain);await window.capture(this.context,this.masterGain);')
            .replaceAll('await this.synth.soundBankManager.addSoundBank','window.countBank();await this.synth.soundBankManager.addSoundBank');
          return code.replace("base.decodeStatus = 'decoded';",`
            base.lyricEvents=Array.from({length:180},(_,lineIndex)=>Array.from('เก้าอี้ น้ำผึ้ง ใบไม้', (text,i)=>({
              tick:lineIndex*960+i*40,text,lineIndex
            }))).flat();
            base.decodeStatus='decoded';`);
        }
        if(id.endsWith('/src/lib/audio.ts'))return `export class AudioPlayer {
          currentTime=0;clear(){window.qaPlaying=false} destroy(){} unlock(){} setTempo(){} setMasterMute(){} setChannelGain(){}
          play(){window.qaPlaying=true} pause(){window.qaPlaying=false} seek(t){this.currentTime=t}
          loadAndPlay(){this.isLoaded=true;this.play()}
        }`;
        const path=relative(process.cwd(),id).replaceAll('\\','/');
        if(old && /^src\/.*\.tsx?$/.test(path))return execFileSync('git',['show',previous+':'+path],{encoding:'utf8',windowsHide:true});
      }}]});
  const files=new Map(result.output.map(o=>['/'+o.fileName,o.code??o.source]));
  if(audio){
    const path='/vendor/spessasynth_processor.min.js';
    // Test-only timestamp at the actual worklet note dispatch. No vendor changes on disk.
    const worklet=readFileSync('public'+path,'utf8');
    const dispatch='this.synth.noteOn(n,e.data[0],o)';
    assert.ok(worklet.includes(dispatch));
    files.set(path,worklet.replace(dispatch,'globalThis.qaNote?.(currentFrame/sampleRate),'+dispatch));
    files.set('/probe.js',audio.processor);
  }
  return files;
}

let assets, held, outcome, suspicious=false;
const server=createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; connect-src 'self'");
  const url=req.url;
  if(url==='/done' && req.method==='POST'){
    let report='';
    for await(const bytes of req)report+=bytes;
    outcome=report;
    res.end('ok');
    held?.end();
    return;
  }
  if(req.method!=='GET'||url.includes('?'))suspicious=true;
  if(url==='/'){
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.end('<!doctype html><meta charset="utf-8"><div id="app"></div><img hidden src="/hold"><script type="module" src="/qa.js"></script>');
  } else if(url==='/hold'){held=res;if(outcome)held.end();}
  else if(assets.has(url)){
    res.setHeader('Content-Type',url.endsWith('.wasm')?'application/wasm':'text/javascript');
    res.end(assets.get(url));
  } else {if(url!=='/favicon.ico')suspicious=true;res.writeHead(404).end();}
});
server.on('upgrade',(_,socket)=>{suspicious=true;socket.destroy()});
const base=tmpdir(), dir=mkdtempSync(join(base,'emk-upgrade-'));
try {
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/';
  for(const old of [true,false]){
    assets=await bundle(old);held=undefined;outcome='';
    const chrome=spawn(process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',
      ['--headless','--disable-sync','--disable-extensions','--disable-background-networking','--no-first-run',
       '--mute-audio','--autoplay-policy=no-user-gesture-required','--user-data-dir='+(audio?join(dir,old?'old':'new'):dir),'--window-size=1440,900','--dump-dom',url],
      {windowsHide:true,stdio:['ignore','ignore','pipe']});
    let errors='';
    chrome.stderr.on('data',s=>errors=(errors+s).slice(-2000));
    const timer=setTimeout(()=>{held?.end();chrome.kill()},audio?45000:30000);
    await once(chrome,'close');clearTimeout(timer);
    if(!outcome)console.error(errors.slice(-550));
    console.log(outcome);
    assert.ok(outcome.startsWith('PASS') && !suspicious);
  }
} finally {
  server.closeAllConnections();server.close();
  if(dirname(dir)===base && dir.startsWith(join(base,'emk-upgrade-')))rmSync(dir,{recursive:true,force:true,maxRetries:4,retryDelay:200});
}
