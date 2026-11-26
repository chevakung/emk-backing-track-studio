# Cursor Agent — Next implementation tasks

Read README.md and the source before editing. Do not rewrite the architecture without explaining why.

## Task 1 — Real EMK validation
- Add anonymized sample EMK fixtures supplied by the project owner.
- Verify `decodeEmkClient` return values for MIDI, lyric, cursor and songInfo.
- Verify metadata title/artist field names and Thai encoding.
- Add tests for successful decode, malformed file, unsupported variant and duplicate file code.
- Do not invent missing metadata.

## Task 2 — Lyrics/Cursor timeline
- Inspect the actual LYR/CUR binary formats and library support.
- Create a normalized timeline in MIDI ticks.
- Preserve line, word and syllable timing when available.
- Add tests that compare known lyric positions with playback time.

## Task 3 — Audio routing
- Inspect SpessaSynth MIDI track/channel APIs.
- Implement track-aware routing or safe channel remapping.
- Do not claim independent track mute/solo if tracks share a channel.
- Implement group gain, mute, solo and master gain with deterministic solo priority.

## Task 4 — Chord engine
- Improve chord candidate scoring using beat/bar segmentation, bass note/root detection and chord duration.
- Display confidence and alternatives.
- Add manual chord editor with tick/time/lyric anchor.
- Keep imported/manual chords when rerunning analysis unless the user explicitly chooses replace.

## Task 5 — Playback controls
- Implement non-destructive MIDI transpose before loading the sequence.
- Preserve drum channels by default.
- Ensure tempo change, seek and loop use the same timeline as lyrics/chords.
- Persist per-song key, tempo, mixer and SoundFont settings.

## Rules
- TypeScript strict mode.
- Keep EMK decoder behind an adapter.
- Keep binary file processing outside React render functions.
- Add tests for every parser and data transformation.
- No mock song metadata in production library.
