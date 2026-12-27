// node scripts/check-folder.mjs [10000..100000] [--bench]
// Real folder import, SQLite WASM and backup code. All storage and files are synthetic.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const size = Number(process.argv[2] ?? 10000);
assert.ok(Number.isInteger(size) && size >= 10000 && size <= 100000);
assert.equal(globalThis.navigator?.storage, undefined);
const { outputFiles } = await build({
  stdin: { contents: `export * from './src/lib/library';
    export * from './src/lib/sqlite';
    export * from './src/lib/studioBackup';
    export * from './src/lib/recommend';
    export {clearRootSession,resolveSongFile,sessionFolder,useSessionFolder} from './src/lib/fsAccess';`, resolveDir: process.cwd() },
  bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external',
  plugins: [{ name: 'synthetic', setup(b) {
    b.onLoad({ filter: /[\\/]db\.ts$/ }, () => ({ contents: `
      const handles = new Map();
      export const saveRootHandle = (id, kind, handle) => handles.set(id, {id, kind, handle});
      export const getRootHandle = id => handles.get(id);
      export const listRootHandles = () => [...handles.values()];
      export const deleteRootHandle = id => handles.delete(id);` }));
    b.onLoad({ filter: /[\\/]emk\.ts$/ }, () => ({ contents:
      'export const peekEmkInfo = async file => file.metadata();' }));
  }}]
});
const compiled = { exports: {} };
const require = createRequire(import.meta.url);
new Function('module', 'require', outputFiles[0].text)(compiled, id =>
  id === '@sqlite.org/sqlite-wasm' ? require(id).default : require(id));
const api = compiled.exports;
let stored, backup, picked, reads = 0, opens = 0, progress = 0, inflight = 0, peak = 0;
const writable = write => ({ createWritable: async () => ({ write, close() {} }) });
Object.defineProperty(navigator, 'storage', { value: { getDirectory: async () => ({
  getFileHandle: async () => ({
    ...writable(bytes => { stored = bytes.slice(); }),
    getFile: async () => ({ arrayBuffer: () => stored?.slice().buffer })
  })
}) } });
globalThis.window = {
  clearTimeout() {}, setTimeout() { return 0; },
  showDirectoryPicker: async () => picked,
  showSaveFilePicker: async () => writable(bytes => { backup = bytes.slice(); }),
  showOpenFilePicker: async () => [{ getFile: async () => new File([backup], 'test.emkstudio') }]
};
globalThis.document = { documentElement: { setAttribute() {} } };
const memory = new Map();
globalThis.localStorage = { getItem: key => memory.get(key) ?? null, setItem: (key,val)=>memory.set(key,val), removeItem:key=>memory.delete(key) };
const waitIO = () => new Promise(resolve => setImmediate(resolve));
function folder(count) {
  const changes = new Map();
  return {
    kind: 'directory', name: 'Mock', changes,
    async isSameEntry(entry) { return entry === this; },
    async *entries() {
      yield ['skip.txt', { kind: 'file' }];
      for (let i = 0; i < count; i++) {
        const name = 'S' + String(i).padStart(6, '0') + '.EMK';
        const rev = changes.get(i) ?? 1;
        yield [name, { kind: 'file', async getFile() {
          opens++;
          await waitIO();
          return { name, size: 30000 + i, lastModified: rev, async metadata() {
            reads++; peak = Math.max(peak, ++inflight);
            await waitIO(); inflight--;
            return { title: 'เพลง ' + i + '-' + rev, artist: 'วง ' + (i % 100), year: 2020 + rev };
          } };
        } }];
      }
    }
  };
}
await api.openLibraryDb();
assert.equal((await api.buildRecommendations({})).fresh.length,0);
async function run(label) {
  reads = opens = progress = peak = 0;
  const start = performance.now();
  const result = await api.addDirectoryToLibrary({ onProgress: () => progress++ });
  const scanMs = Math.round(performance.now() - start);
  const startFlush = performance.now();
  await api.flushLibraryDb();
  console.log({ label, scanMs, flushMs: Math.round(performance.now() - startFlush),
    opens, reads, peak, progress, added: result.added, updated: result.updated, bytes: stored.length });
  return result;
}
picked = folder(size);
const first = await run('fresh');
assert.equal(first.added, size);
assert.equal(await api.countSongs(), size);
assert.equal(reads, size);
const original = (await api.searchSongs('S000000'))[0];
assert.equal(original.title, 'เพลง 0-1');
if (process.argv.includes('--bench')) process.exit(0);
assert.ok(peak >= 1 && peak <= 4 && progress < size / 4);
const cold = await api.buildRecommendations({});
assert.equal(cold.fresh.length,5);
assert.ok(new Set(cold.fresh.map(t=>t.artist)).size>=4);
const [seed,freq,matched,next,queued,playlistSong] = (await api.searchSongs("",1,6));
const playlist = await api.createPlaylist('synthetic');
await api.setSongInPlaylist(playlist.id, original.id, true);
await api.putChord({ id: 'cue', songId: original.id, source: 'manual', symbol: 'C/E', tick: 0 });
await api.updateSong(original.id, { title: 'ชื่อตั้งเอง', titleManual: true, favorite: true });
await api.setSongInPlaylist(playlist.id,playlistSong.id,true);
await api.updateSong(playlistSong.id,{year:undefined,artist:'',tempo:0,key:'—'});
for(let i=0;i<4;i++) {
  api.noteDiscovery(matched,'title');
  api.noteDiscovery(matched,'artist');
  api.noteDiscovery(queued,'choice');
  api.noteSongPlayed(freq);
}
api.recordPlayPair(seed.id,next.id,2);
const startRank = performance.now();
const rec = await api.buildRecommendations({currentId:seed.id,excludeIds:[queued.id]});
const ms = performance.now()-startRank;
const results = [...rec.upNext,...rec.forYou,...rec.fresh].map(t=>t.id);
assert.ok(results.length>=10 && results.length<=15);
assert.ok([rec.upNext,rec.forYou,rec.fresh].every(g=>g.length<=5));
assert.equal(new Set(results).size,results.length);
assert.ok(!results.includes(seed.id) && !results.includes(queued.id));
assert.equal(rec.upNext[0].id,next.id);
assert.equal(rec.reasons.get(freq.id),'เล่นบ่อยของคุณ');
assert.equal(rec.reasons.get(matched.id),'ค้นหาบ่อย');
assert.ok(results.includes(original.id));
assert.ok(results.includes(playlistSong.id));
assert.ok(!rec.reasons.get(playlistSong.id).includes('ปี'));
assert.equal(reads,size);
assert.equal(opens,size);
console.log('PASS recommendations: empty, cold, artist diversity, history, favorite, playlist, missing fields, queue, no extra file reads', size, Math.round(ms),'ms');
api.clearRecommendationHistory();
assert.equal(api.loadRecommendProfile().lastSongId,undefined);
assert.ok(!memory.has('emk-local-discovery-v1'));
const cleared=await api.buildRecommendations({});
assert.ok(cleared.forYou.some(t=>t.id===original.id));
assert.ok(cleared.forYou.some(t=>t.id===playlistSong.id));
assert.ok(![...cleared.reasons.values()].some(x=>/ค้นหา|เล่นบ่อย/.test(x)));
assert.equal((await api.listChords(original.id))[0].symbol,'C/E');
const repeat = await run('unchanged');
assert.equal(repeat.root.id, first.root.id);
assert.equal(repeat.added + repeat.updated, 0);
assert.equal(reads, 0);
picked.changes.set(0, 2);
picked.changes.set(1, 2);
const signal = { cancelled: false };
await assert.rejects(api.addDirectoryToLibrary({ signal, onProgress: () => { signal.cancelled = true; } }), /cancelled/);
assert.equal((await api.getSong(original.id)).lastModified, 1);
assert.equal(await api.countSongs(), size);
const changed = await run('two modified');
assert.equal(changed.updated, 2);
assert.equal(reads, 2);
assert.equal(await api.countSongs(), size);
async function verify() {
  const song = await api.getSong(original.id);
  assert.equal(song.title, 'ชื่อตั้งเอง');
  assert.equal(song.favorite, true);
  assert.equal(song.year, 2022);
  assert.equal(song.lastModified, 2);
  const replaced = (await api.searchSongs('S000001'))[0];
  assert.equal(replaced.title, 'เพลง 1-2');
  const summary = await api.recommendationSongs([replaced.id,replaced.id]);
  assert.equal(summary.length,1);
  assert.equal(summary[0].title,'เพลง 1-2');
  const refreshed = await api.buildRecommendations({excludeIds:[replaced.id]});
  assert.ok(![...refreshed.upNext,...refreshed.forYou,...refreshed.fresh].some(t=>t.id===replaced.id));
  assert.equal((await api.listChords(song.id))[0].symbol, 'C/E');
  assert.deepEqual(await api.playlistIdsForSong(song.id), [playlist.id]);
}
await verify();
const parent = picked;
picked = folder(2);
const sameName = await run('different folder, same name');
assert.notEqual(sameName.root.id, first.root.id);
assert.equal(await api.countSongs(), size + 2);
picked = parent;
await api.exportStudioBackup();
const saved = backup.length;
await api.clearAllLibrary();
assert.equal(await api.countSongs(), 0);
reads = opens = 0;
const restored = await api.importStudioBackup({ onRootPrompt: root => {
  picked = root.id === first.root.id ? parent : folder(2);
} });
assert.equal(restored.rootsRebound, 2);
assert.equal(opens + reads, 0);
assert.equal(await api.countSongs(), size + 2);
assert.equal((await api.getSong(original.id)).title, 'ชื่อตั้งเอง');
assert.equal((await api.listChords(original.id))[0].symbol, 'C/E');
assert.deepEqual(await api.playlistIdsForSong(original.id), [playlist.id]);
assert.equal(await api.rootKind(first.root.id),'directory');
delete window.showDirectoryPicker;
const sample = Object.assign(new File(['test'],'sample.emk'),{
  webkitRelativePath:'Mock/sub/sample.emk',metadata:()=>({title:'Synthetic'})
});
const session = api.sessionFolder([sample]);
const attached = await api.addDirectoryToLibrary({session});
assert.equal(attached.added,1);
assert.equal(await api.resolveSongFile(attached.root.id,'sub/sample.emk'),sample);
api.clearRootSession();
await assert.rejects(api.resolveSongFile(attached.root.id,'sub/sample.emk'),/MISSING_ROOT/);
api.useSessionFolder(attached.root.id,session,'sub/sample.emk');
assert.equal(await api.resolveSongFile(attached.root.id,'sub/sample.emk'),sample);
assert.equal(await api.countSongs(),size+3);
assert.deepEqual(await api.playlistIdsForSong(original.id),[playlist.id]);
assert.equal((await api.getSong(original.id)).favorite,true);
assert.equal((await api.listChords(original.id))[0].symbol,'C/E');
console.log('PASS: fallback folder import + reconnect without picker');
console.log('PASS: stable IDs, cancellation, edits, playlists, separate roots and backup round trip', { saved, opens, reads });
