# EMK Backing Track Studio — MVP starter

A local-first browser application for organizing EMK files, extracting song metadata, managing chord maps, and preparing guitar backing tracks.

## Included in this starter

- Import multiple `.emk` files or an entire folder (`webkitdirectory`).
- Store original EMK blobs locally in IndexedDB using Dexie.
- Duplicate policy: the normalized filename without `.emk` is the **file code**. If a new import has the same file code, it replaces the existing song record and track rows. Existing chord edits are preserved for that song ID.
- EMK decode adapter using `@karaplay/file-coder` (`decodeEmkClient`, `parseSongInfoClient`).
- Read title and artist from EMK song-info payload; parse embedded MIDI for tempo, duration, tracks, channels and estimated key.
- Track Mixer controls and auto-created Group Mixer categories.
- Chord suggestions from MIDI note activity, manual chord editing, and CSV/JSON chord import.
- Key transpose display, tempo playback-rate control, and SoundFont upload.
- Browser MIDI playback adapter using `spessasynth_lib`.
- Dark studio UI assets (SVG mark, responsive CSS interface).

## Requirements

- Node.js 20+ recommended
- Chrome or Edge current version
- A SoundFont `.sf2` or `.sf3` file that you are licensed to use

## Run locally

```bash
npm install
npm run dev
```

Open the local URL printed by Vite (normally `http://localhost:5173`).

Build:

```bash
npm run build
npm run preview
```

The `postinstall` script copies the SpessaSynth AudioWorklet processor from `node_modules/spessasynth_lib/dist/` to `public/vendor/`.

## Importing a song folder

1. Click **Import Folder**.
2. Select a folder containing `.emk` files (subfolders are included by browsers that support directory selection).
3. The app decodes each EMK in the browser and stores the original file locally.
4. Search by title, artist, file code or key.

No song files are uploaded to a server.

## Duplicate / overwrite rule

The file code is the uppercase filename without the `.emk` extension. Example:

- `AB12345.emk` → `AB12345`
- Importing another `AB12345.emk` overwrites the existing record.

If your actual source uses a separate internal song ID inside the EMK metadata, update `fileCode` derivation in `src/lib/emk.ts` after validating that ID from real samples.

## Chord workflow

- **Analyze MIDI** creates chord suggestions from MIDI pitch-class activity.
- Review the suggestions; auto-analysis is heuristic and may misidentify inversions, passing chords, extensions, or dense arrangements.
- Use **Add chord** to enter a manual chord at a MIDI tick.
- Import a JSON array such as:

```json
[
  { "tick": 0, "symbol": "G" },
  { "tick": 1920, "symbol": "D" },
  { "tick": 3840, "symbol": "Em" }
]
```

Or CSV with header `tick,symbol`.

## Important technical limitations to validate with real EMK samples

1. `@karaplay/file-coder` exposes EMK decoding, but the exact payload shape and metadata fields must be checked against your real files and package version. The adapter is isolated in `src/lib/emk.ts` for this reason.
2. The first version reads the raw LYR payload as text for preview. Accurate syllable-by-syllable lyric cursor timing requires a dedicated LYR/CUR parser and validation against real EMK samples. The preview is not yet a verified synchronized karaoke lyric renderer.
3. The chord analyzer is a first-pass heuristic over MIDI notes. It is not a trained AI model and should be reviewed by a musician.
4. MIDI track and MIDI channel are different concepts. The current mixer maps detected track channels to channel CC7 volume controls. If multiple tracks share a channel, channel-level changes can affect them together. True independent per-track mixing requires track-aware event routing or pre-rendered stems.
5. Non-destructive MIDI transpose is applied by rewriting the in-memory MIDI sequence before playback; validate octave limits, drum preservation and program-specific behavior with real files before live performance.
6. Group controls are stored in the local database. Group-to-track gain application and solo arbitration need to be completed and validated for shared-channel songs.
7. SoundFont files are user-provided. No third-party SoundFont is bundled in this project.

## Data storage

- IndexedDB database: `emk-backing-track-studio`
- Tables: `songs`, `chords`, `tracks`, `groups`
- Original EMK data is kept as a Blob in the browser database.
- Clearing browser site data may remove the local library. Export/backup support should be added before production use.

## Suggested next Cursor tasks

1. Add a real EMK sample fixture and write decoder integration tests for metadata, MIDI, LYR and CUR.
2. Implement LYR/CUR parsing and a shared tick-based timeline.
3. Add track-aware MIDI routing to make Track and Group Mixer truly independent when MIDI channels are shared.
4. Implement non-destructive MIDI transpose and persist tempo/key settings per song.
5. Add a backup/restore feature for the local library.
6. Add integration tests for SpessaSynth worklet loading, SoundFont loading, pause, seek and playback.

## References

- `@karaplay/file-coder`: https://www.npmjs.com/package/@karaplay/file-coder
- `spessasynth_lib`: https://www.npmjs.com/package/spessasynth_lib
- SpessaSynth browser playback guide: https://spessasus.github.io/spessasynth_lib/getting-started/simple-example/
