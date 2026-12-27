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
    export * from './src/lib/studioBackup';`, resolveDir: process.cwd() },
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
globalThis.localStorage = { getItem: () => null, setItem() {} };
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
const playlist = await api.createPlaylist('synthetic');
await api.setSongInPlaylist(playlist.id, original.id, true);
await api.putChord({ id: 'cue', songId: original.id, source: 'manual', symbol: 'C/E', tick: 0 });
await api.updateSong(original.id, { title: 'ชื่อตั้งเอง', titleManual: true, favorite: true });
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
  assert.equal((await api.searchSongs('S000001'))[0].title, 'เพลง 1-2');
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
console.log('PASS: stable IDs, cancellation, edits, playlists, separate roots and backup round trip', { saved, opens, reads });
