# Architecture Notes

## Current runtime

- Vite + React + TypeScript client application.
- Dexie/IndexedDB stores original EMK blobs, decoded metadata, track rows, chord events and groups.
- EMK decoder is isolated in `src/lib/emk.ts`.
- MIDI parsing and chord suggestions use `@tonejs/midi`.
- Playback adapter uses `spessasynth_lib` WorkletSynthesizer + Sequencer.
- Worklet asset is copied into `public/vendor` by `scripts/copy-worklet.mjs` after install.

## Data path

`File/Folder Import -> SHA-256 + fileCode -> EMK Decoder -> MIDI Parse -> Song/Track Records -> IndexedDB`

`Stored MIDI -> SpessaSynth Sequencer -> SoundFont -> Browser Audio Output`

`Stored MIDI -> Chord Analysis -> chordEvents -> Chord Map UI`

## Duplicate identity

The current implementation treats the normalized filename without `.emk` as the unique file code. The checksum is stored for audit and future content deduplication. A duplicate file code overwrites the song and track metadata while preserving the song ID and existing chord edits.

## Planned next architecture increment

The next major task is a canonical tick-based lyric/cursor timeline. Keep the decoder's raw LYR/CUR payloads until the exact layout is validated. Do not infer per-syllable timings from plain lyric text.

For independent per-track mixing, the next increment must inspect `Sequencer.getMIDI()` and implement a track-aware event routing/remapping strategy. Channel CC7 alone is not sufficient when two tracks share a MIDI channel.
