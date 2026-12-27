// No browser, IndexedDB, storage or disk access. Each restore intentionally clones the grant.
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: ['src/lib/fsAccess.ts'], bundle: true, write: false, format: 'cjs',
  plugins: [{ name:'fake-handles', setup(b) {
    b.onLoad({filter:/[\\/]db\.ts$/},()=>({contents:`
      export const getRootHandle = id => store.get(id);
      export const saveRootHandle = (id, kind, h) => store.save(id, kind, h);
      export const deleteRootHandle = id => store.remove(id);
    `}));
  }}]
});
const saved = new Map();
const counts = { restores:0, requests:0, reads:0, writes:0 };
let latest;
function directory(label, state='prompt') {
  return {
    label, state, answer:'granted', kind:'directory', name:'EMK',
    async queryPermission({mode}) {
      if (mode==='readwrite') return 'denied';
      return this.state;
    },
    async requestPermission({mode}) {
      assert.equal(mode, 'read');
      counts.requests++;
      await new Promise(resolve=>setImmediate(resolve));
      this.state=this.answer;
      return this.answer;
    },
    async getDirectoryHandle() { return this; },
    async getFileHandle(name) {
      if (this.state!=='granted' || this.revoked) throw new DOMException('revoked','NotAllowedError');
      if (name==='missing.emk') throw new DOMException('missing','NotFoundError');
      return { getFile:async()=>{counts.reads++;return new File([label],name);},
        requestPermission:()=>assert.fail('child request') };
    },
    removeEntry(){counts.writes++;assert.fail('unexpected write');}
  };
}
const store={
  save(id,kind,h){saved.set(id,{kind, label:h.label});},
  get(id){
    counts.restores++;
    const row=saved.get(id);
    if (!row) return;
    latest=directory(row.label);
    return {id,kind:row.kind,handle:latest};
  },
  remove(id){saved.delete(id);}
};
const mod={exports:{}};
new Function('module','store',outputFiles[0].text)(mod,store);
const api=mod.exports;
globalThis.window={};
Object.defineProperty(navigator,'userActivation',{value:{isActive:false}});
const read = (name='x.emk')=>api.resolveSongFile('a','sub/'+name);
const many = ()=>Promise.all(Array.from({length:5},(_,i)=>read(i+'.emk')));
const live=directory('original','granted');
await api.persistDirectoryRoot('a',live);
await many();
assert.deepEqual(counts,{restores:0,requests:0,reads:5,writes:0});
assert.equal(await api.reconnectRoot('a'),false);
navigator.userActivation.isActive=true;
assert.equal(await api.reconnectRoot('a'),true);
assert.equal(counts.requests,0);
await assert.rejects(api.deleteSongFile('a','sub/x.emk'));
assert.equal(counts.writes,0);
api.clearRootSession();
await Promise.all(Array.from({length:5},()=>assert.rejects(read(),/READ_PROMPT/)));
assert.equal(counts.restores,1);
assert.equal(counts.requests,0);
navigator.userActivation.isActive=false;
assert.equal(await api.reconnectRoot('a'),false);
navigator.userActivation.isActive=true;
assert.deepEqual(await Promise.all([api.reconnectRoot('a'),api.reconnectRoot('a')]),[true,true]);
await many();
assert.equal(counts.restores,1);
assert.equal(counts.requests,1);
console.log('PASS reload + 5 tracks, 1 restore, 1 explicit prompt, 0 child requests');
latest.state='prompt';
await assert.rejects(read(),/READ_PROMPT/);
latest.answer='denied';
assert.equal(await api.reconnectRoot('a'),false);
await assert.rejects(read(),/READ_DENIED/);
assert.equal(await api.reconnectRoot('a'),false);
latest.state='prompt';
assert.equal(await api.reconnectRoot('a'),false);
assert.equal(counts.requests,2);
latest.state='granted';
latest.revoked=true;
await assert.rejects(read(),/READ_RESELECT/);
assert.equal(counts.requests,2);
assert.equal(api.supportsDirectoryPicker(),false);
window.showDirectoryPicker=async()=>{throw new DOMException('cancelled','AbortError')};
assert.equal(await api.repickRoot('a','directory','sub/x.emk'),false);
const replacement=directory('new','granted');
window.showDirectoryPicker=async options=>{assert.equal(options.mode,'read');return replacement;};
await assert.rejects(api.repickRoot('a','directory','sub/missing.emk'),/MISSING_PATH/);
assert.equal(saved.get('a').label,'original');
assert.ok(await api.repickRoot('a','directory','sub/x.emk'));
assert.equal(await (await read()).text(),'new');
replacement.state='prompt';
const stale=api.reconnectRoot('a');
await Promise.resolve();
await api.persistDirectoryRoot('a',directory('changed','granted'));
assert.equal(await stale,false);
assert.equal(await (await read()).text(),'changed');
console.log('PASS revoked, denied, cancelled, wrong folder, changed folder, stale request');
const files=['x','y'].map(s=>Object.assign(new File([s],s+'.emk'),{webkitRelativePath:'EMK/sub/'+s+'.emk'}));
const folder=api.sessionFolder(files);
assert.throws(()=>api.useSessionFolder('a',folder,'wrong.emk'));
api.useSessionFolder('a',folder,'sub/x.emk');
assert.equal(await read(),files[0]);
assert.equal(await read('y.emk'),files[1]);
await assert.rejects(api.deleteSongFile('a','sub/x.emk'));
await api.removePersistedRoot('a');
await assert.rejects(read(),/MISSING_ROOT/);
await api.persistLooseFileRoot('a',{kind:'file',getFile:async()=>files[0]});
assert.equal(await read(),files[0]);
const denied=directory('unsupported');
delete denied.queryPermission;
await api.persistDirectoryRoot('a',denied);
const before=counts.requests;
await assert.rejects(read(),/READ_RESELECT/);
assert.equal(await api.reconnectRoot('a'),false);
assert.equal(counts.requests,before);
console.log('PASS session File references, removal, loose file and unsupported permission APIs');