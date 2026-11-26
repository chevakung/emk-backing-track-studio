import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CSSProperties } from 'react';
import {
  AudioLines, Check, ChevronDown, ChevronRight, Disc3, FileUp, FolderOpen, Guitar,
  MoreHorizontal, Music2, Package, PackageOpen, Pause, Pencil, Play, Plus, Save, Search, Sparkles,
  SkipBack, SkipForward, Square, Trash2, Volume2, VolumeX, X
} from 'lucide-react';
import { loadSoundFont, saveSoundFont } from './lib/db';
import { decodeEmk } from './lib/emk';
import { analyzeChords, CHORD_ANALYSIS_VERSION, transposeChord } from './lib/chords';
import { AudioPlayer } from './lib/audio';
import { secondsToTicks, ticksToSeconds } from './lib/timing';
import { DRUM_CATEGORIES, routeMidi } from './lib/trackRouting';
import { resolveSongFile } from './lib/fsAccess';
import {
  addDirectoryToLibrary,
  addFilesToLibrary,
  applyDecodeToSong,
  editSongDetails,
  enrichPendingTitles,
  exportSongPack,
  importSongPacks,
  removeSongFromLibrary,
  supportsDirectoryPicker,
  supportsOpenFilePicker,
  wipeLibrary
} from './lib/library';
import {
  countSongs,
  deleteChord as dbDeleteChord,
  listChords,
  listGroups,
  listTracks,
  openLibraryDb,
  putChord,
  putGroup,
  putTrack,
  replaceChords,
  replaceGroups,
  replaceTracks,
  searchSongs,
  updateSong
} from './lib/sqlite';
import { KaraokeStage } from './components/KaraokeStage';
import type { ChordRecord, GroupMix, SongRecord, TrackMix } from './types';

const player = new AudioPlayer();
const fmt = (s: number) => `${Math.floor(s / 60).toString().padStart(2, '0')}:${Math.floor(s % 60).toString().padStart(2, '0')}`;
const uid = () => crypto.randomUUID();
const PAGE_SIZE = 80;

const FAMILY_LABEL: Record<string, string> = {
  Guitar: 'กีตาร์', Keys: 'คีย์บอร์ด', Bass: 'เบส', Drums: 'กลอง', Strings: 'เครื่องสาย',
  Brass: 'เครื่องเป่า', Synth: 'ซินธ์', Organ: 'ออร์แกน', Other: 'อื่น ๆ'
};
const familyLabel = (name: string) => FAMILY_LABEL[name] ?? name;
const trackLabel = (t: TrackMix) => t.name.trim() || `Track ${t.trackIndex + 1}`;
const MAX_VOLUME = 127;

function buildGroups(songId: string, trackRows: TrackMix[], old: GroupMix[]): GroupMix[] {
  return [...new Set(trackRows.map((t) => t.family))].map((name) => {
    const id = `${songId}-${name}`;
    const prev = old.find((g) => g.id === id);
    const members = trackRows.filter((t) => t.family === name);
    const baseVolume = Math.max(1, ...members.map((t) => t.baseVolume ?? 100));
    return {
      id, songId, name, trackIds: members.map((t) => t.id), baseVolume,
      volume: prev?.volume ?? baseVolume, muted: prev?.muted ?? false, solo: prev?.solo ?? false
    };
  });
}
const relativeGain = (volume: number, base?: number) => volume / Math.max(1, base ?? 100);
function trackRowId(songId: string, track: TrackMix) {
  return track.drumCategory ? `${songId}-drum-${track.drumCategory}` : `${songId}-t${track.trackIndex}`;
}
function drumTrackIndexes(rows: TrackMix[]): number[] {
  return [...new Set(rows.flatMap((t) => (t.drumCategory ? t.sourceTrackIndexes ?? [t.trackIndex] : [])))];
}
function groupOf(track: TrackMix, groupRows: GroupMix[]) {
  return groupRows.find((g) => (g.trackIds ? g.trackIds.includes(track.id) : g.name === track.family));
}
function openFilePicker(input: HTMLInputElement | null) {
  if (!input) return;
  const withPicker = input as HTMLInputElement & { showPicker?: () => void };
  if (typeof withPicker.showPicker === 'function') {
    try { withPicker.showPicker(); return; } catch { /* fall through */ }
  }
  input.click();
}

export default function App() {
  const [songs, setSongs] = useState<SongRecord[]>([]);
  /** Songs matching the current search (for paging). */
  const [songTotal, setSongTotal] = useState(0);
  /** All songs in the library, ignoring search — keeps the search box visible when a query matches nothing. */
  const [libraryCount, setLibraryCount] = useState(0);
  const [page, setPage] = useState(0);
  const [tracks, setTracks] = useState<TrackMix[]>([]);
  const [groups, setGroups] = useState<GroupMix[]>([]);
  const [chords, setChords] = useState<ChordRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeSong, setActiveSong] = useState<SongRecord | null>(null);
  const [query, setQuery] = useState('');
  const [keyShift, setKeyShift] = useState(0);
  const [tempo, setTempo] = useState(100);
  const [playing, setPlaying] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [position, setPosition] = useState(0);
  const [analyzingChords, setAnalyzingChords] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<{ done: number; total: number; name: string; scanning?: boolean } | null>(null);
  const importRunRef = useRef(0);
  const cancelSignal = useRef({ cancelled: false });
  const [notice, setNotice] = useState('');
  const [soundFont, setSoundFont] = useState<ArrayBuffer | undefined>();
  const [soundFontName, setSoundFontName] = useState('');
  const [menu, setMenu] = useState<string | null>(null);
  /** Fixed coords so song-row menus aren't clipped by the scrollable list. */
  const [menuPos, setMenuPos] = useState<{ top?: number; bottom?: number; right: number } | null>(null);
  const [mixerOpen, setMixerOpen] = useState(true);
  const [chordsOpen, setChordsOpen] = useState(false);
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set());
  const [chordInput, setChordInput] = useState('');
  const [chordTick, setChordTick] = useState('0');
  const [editingChord, setEditingChord] = useState<string | null>(null);
  const [showChordForm, setShowChordForm] = useState(false);
  const [clearConfirm, setClearConfirm] = useState(false);
  const [editSong, setEditSong] = useState<SongRecord | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editArtist, setEditArtist] = useState('');
  const [editKey, setEditKey] = useState('');
  const [booting, setBooting] = useState(true);
  const [fsOk, setFsOk] = useState(true);
  const sfRef = useRef<HTMLInputElement>(null);
  const chordImportRef = useRef<HTMLInputElement>(null);
  const routingRef = useRef<{ songId: string; trackChannels: Map<string, number> } | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  const midiSessionRef = useRef<{ songId: string; buffer: ArrayBuffer } | null>(null);
  selectedIdRef.current = selectedId;

  const activeTracks = tracks.filter((t) => t.songId === selectedId).sort((a, b) => a.trackIndex - b.trackIndex);
  const activeGroups = groups.filter((g) => g.songId === selectedId);
  const activeChords = useMemo(() => chords.filter((c) => c.songId === selectedId).sort((a, b) => a.tick - b.tick), [chords, selectedId]);
  const duration = activeSong?.duration ?? 0;
  const lyricEvents = useMemo(() => [...(activeSong?.lyricEvents ?? [])].sort((a, b) => a.tick - b.tick), [activeSong]);
  const songPpq = activeSong?.ppq || 480;
  const songTick = activeSong ? secondsToTicks(position, songPpq, activeSong.tempoMap, activeSong.tempo) : 0;
  const chordIdx = activeChords.reduce((found, c, i) => (c.tick <= songTick ? i : found), -1);
  const currentChord = activeChords[Math.max(0, chordIdx)];
  const nextChord = activeChords[chordIdx + 1];
  const pageCount = Math.max(1, Math.ceil(songTotal / PAGE_SIZE));

  async function refreshLibrary(opts?: { selectId?: string; keepPage?: boolean }) {
    const q = query;
    const [allCount, total] = await Promise.all([countSongs(''), countSongs(q)]);
    setLibraryCount(allCount);
    setSongTotal(total);
    const maxPage = Math.max(0, Math.ceil(total / PAGE_SIZE) - 1);
    const p = opts?.keepPage ? Math.min(page, maxPage) : 0;
    if (!opts?.keepPage) setPage(p);
    const rows = await searchSongs(q, p * PAGE_SIZE, PAGE_SIZE);
    setSongs(rows);
    if (opts?.selectId) {
      const pick = rows.find((s) => s.id === opts.selectId) ?? (await import('./lib/sqlite')).getSong(opts.selectId);
      const song = pick instanceof Promise ? await pick : pick;
      if (song) void selectSong(song);
    } else if (selectedIdRef.current && !rows.some((s) => s.id === selectedIdRef.current)) {
      // selection may be on another page — keep activeSong if still selected
    }
  }

  useEffect(() => {
    void (async () => {
      try {
        await openLibraryDb();
        setFsOk(supportsDirectoryPicker() || supportsOpenFilePicker());
        await refreshLibrary();
        const saved = await loadSoundFont();
        if (saved) {
          setSoundFont(saved.data.slice(0));
          setSoundFontName(saved.name);
        }
      } catch (e) {
        setNotice(e instanceof Error ? e.message : 'เปิดฐานข้อมูลไม่สำเร็จ');
      } finally {
        setBooting(false);
      }
    })();
  }, []);

  useEffect(() => {
    if (booting) return;
    const t = window.setTimeout(() => { setPage(0); void refreshLibrary(); }, 200);
    return () => window.clearTimeout(t);
  }, [query]);

  useEffect(() => {
    if (booting) return;
    void (async () => {
      const [allCount, total] = await Promise.all([countSongs(''), countSongs(query)]);
      setLibraryCount(allCount);
      setSongTotal(total);
      setSongs(await searchSongs(query, page * PAGE_SIZE, PAGE_SIZE));
    })();
  }, [page]);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      setPosition(player.currentTime);
      if (player.currentTime >= (duration || Infinity) - 0.05) { setPlaying(false); setPosition(duration); return; }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [playing, duration]);
  useEffect(() => { player.setTempo(tempo); }, [tempo]);
  useEffect(() => () => player.destroy(), []);
  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(() => setNotice(''), 5000);
    return () => window.clearTimeout(id);
  }, [notice]);
  useEffect(() => {
    const close = () => { setMenu(null); setMenuPos(null); };
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, []);

  function toggleSongMenu(songId: string, btn: HTMLElement) {
    if (menu === songId) {
      setMenu(null);
      setMenuPos(null);
      return;
    }
    const rect = btn.getBoundingClientRect();
    const menuH = 160;
    const openUp = rect.bottom + menuH + 8 > window.innerHeight;
    setMenuPos(openUp
      ? { bottom: window.innerHeight - rect.top + 6, right: Math.max(8, window.innerWidth - rect.right) }
      : { top: rect.bottom + 6, right: Math.max(8, window.innerWidth - rect.right) });
    setMenu(songId);
  }

  const importingRef = useRef(false);
  importingRef.current = importing;
  const toggleRef = useRef<() => void>(() => {});
  toggleRef.current = () => { if (playing) pauseSong(); else playSong(); };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || importingRef.current) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag && ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(tag)) return;
      e.preventDefault();
      toggleRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  async function persistSoundFont(file: File) {
    const data = await file.arrayBuffer();
    await saveSoundFont(file.name, data);
    setSoundFont(data.slice(0));
    setSoundFontName(file.name);
    setNotice(`ใช้ SoundFont: ${file.name} (จำไว้ให้แล้ว)`);
  }

  function cancelImport() {
    cancelSignal.current.cancelled = true;
    importRunRef.current += 1;
    importingRef.current = false;
    setImporting(false);
    setImportProgress(null);
    setNotice('ยกเลิกแล้ว');
  }

  async function startAddFolder() {
    if (importingRef.current) return;
    if (!supportsDirectoryPicker()) {
      setNotice('ใช้ Chrome หรือ Edge เพื่อผูกโฟลเดอร์');
      return;
    }
    cancelSignal.current = { cancelled: false };
    importingRef.current = true;
    const runId = ++importRunRef.current;
    setImporting(true);
    setImportProgress({ done: 0, total: 1, name: 'เลือกโฟลเดอร์…', scanning: true });
    setMenu(null);
    try {
      const result = await addDirectoryToLibrary({
        signal: cancelSignal.current,
        onProgress: (p) => {
          if (runId !== importRunRef.current) return;
          if (p.phase === 'scan') {
            setImportProgress({ done: p.found, total: Math.max(p.found, 1), name: `พบ ${p.found} เพลง จาก ${p.seen} ไฟล์`, scanning: true });
          } else {
            setImportProgress({ done: p.seen, total: Math.max(p.found, p.seen, 1), name: p.name, scanning: false });
          }
        }
      });
      if (runId !== importRunRef.current) return;
      await refreshLibrary();
      setNotice(`เพิ่มจากโฟลเดอร์ “${result.root.name}” · สแกน ${result.scanned} · ใหม่ ${result.added} (ข้ามซ้ำ)`);
    } catch (err) {
      if ((err as Error)?.message === 'cancelled') return;
      setNotice(err instanceof Error ? err.message : 'ผูกโฟลเดอร์ไม่สำเร็จ');
    } finally {
      if (runId === importRunRef.current) {
        importingRef.current = false;
        setImporting(false);
        setImportProgress(null);
      }
    }
  }

  async function startAddFiles() {
    if (importingRef.current) return;
    if (!supportsOpenFilePicker()) {
      setNotice('ใช้ Chrome หรือ Edge เพื่อเลือกไฟล์');
      return;
    }
    setMenu(null);
    importingRef.current = true;
    const runId = ++importRunRef.current;
    setImporting(true);
    setImportProgress({ done: 0, total: 1, name: 'เลือกไฟล์…', scanning: true });
    try {
      const result = await addFilesToLibrary({
        onProgress: (p) => {
          if (runId !== importRunRef.current) return;
          setImportProgress({ done: p.done, total: Math.max(p.total, 1), name: `อ่านชื่อ · ${p.name}`, scanning: false });
        }
      });
      if (runId !== importRunRef.current) return;
      await refreshLibrary();
      if (result.added) setNotice(`เพิ่ม ${result.added} เพลง`);
      else setNotice('ไม่ได้เพิ่มไฟล์ใหม่ (อาจซ้ำหรือยกเลิก)');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'เลือกไฟล์ไม่สำเร็จ');
    } finally {
      if (runId === importRunRef.current) {
        importingRef.current = false;
        setImporting(false);
        setImportProgress(null);
      }
    }
  }

  async function startImportPacks() {
    if (importingRef.current) return;
    if (!supportsOpenFilePicker()) {
      setNotice('ใช้ Chrome หรือ Edge เพื่อนำเข้าแพ็ก');
      return;
    }
    setMenu(null);
    importingRef.current = true;
    const runId = ++importRunRef.current;
    setImporting(true);
    setImportProgress({ done: 0, total: 1, name: 'เลือกไฟล์ .emkpack…', scanning: true });
    try {
      const result = await importSongPacks({
        preferredRootId: activeSong?.rootId,
        onProgress: (p) => {
          if (runId !== importRunRef.current) return;
          setImportProgress({ done: p.done + 1, total: Math.max(p.total, 1), name: `นำเข้า · ${p.name}`, scanning: false });
        }
      });
      if (runId !== importRunRef.current) return;
      await refreshLibrary();
      if (result.added) {
        setNotice(result.skipped
          ? `นำเข้าแพ็ก ${result.added} เพลง (ข้าม ${result.skipped})`
          : `นำเข้าแพ็ก ${result.added} เพลง · แตก .emk ไว้ในโฟลเดอร์ Imports`);
      } else {
        setNotice(result.skipped ? `นำเข้าไม่สำเร็จ ${result.skipped} ไฟล์` : 'ไม่ได้เลือกไฟล์แพ็ก');
      }
    } catch (err) {
      if ((err as Error)?.message === 'cancelled') return;
      setNotice(err instanceof Error ? err.message : 'นำเข้าแพ็กไม่สำเร็จ');
    } finally {
      if (runId === importRunRef.current) {
        importingRef.current = false;
        setImporting(false);
        setImportProgress(null);
      }
    }
  }

  async function startExportPack(songId: string) {
    setMenu(null);
    try {
      setNotice('กำลังสร้างไฟล์แพ็ก…');
      const result = await exportSongPack(songId);
      setNotice(result.saved ? `ส่งออกแล้ว · ${result.name}` : 'ยกเลิกการส่งออก');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'ส่งออกแพ็กไม่สำเร็จ');
    }
  }

  /** Fill titles for songs that were scanned as filenames only (large existing libraries). */
  async function startEnrichTitles() {
    if (importingRef.current) return;
    cancelSignal.current = { cancelled: false };
    importingRef.current = true;
    const runId = ++importRunRef.current;
    setMenu(null);
    setImporting(true);
    setImportProgress({ done: 0, total: 1, name: 'กำลังอ่านชื่อเพลงจากไฟล์…', scanning: true });
    let total = 0;
    try {
      for (;;) {
        if (cancelSignal.current.cancelled || runId !== importRunRef.current) break;
        const n = await enrichPendingTitles({
          signal: cancelSignal.current,
          limit: 40,
          onProgress: (p) => {
            if (runId !== importRunRef.current) return;
            setImportProgress({
              done: total + p.done,
              total: Math.max(total + 40, 1),
              name: `อ่านชื่อเพลง · ${p.name}`,
              scanning: true
            });
          }
        });
        total += n;
        if (n === 0) break;
        await refreshLibrary({ keepPage: true });
      }
      setNotice(total ? `อัปเดตชื่อเพลงแล้ว ${total} รายการ` : 'ไม่มีรายการที่ต้องอ่านชื่อเพิ่ม');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'อ่านชื่อเพลงไม่สำเร็จ');
    } finally {
      if (runId === importRunRef.current) {
        importingRef.current = false;
        setImporting(false);
        setImportProgress(null);
      }
    }
  }

  async function selectSong(song: SongRecord) {
    player.clear();
    setLoaded(false);
    setPlaying(false);
    setPosition(0);
    // Restore per-song playback prefs (mixer lives in tracks/groups tables).
    setKeyShift(song.keyShift ?? 0);
    setTempo(song.tempoPercent ?? 100);
    setOpenGroups(new Set());
    selectedIdRef.current = song.id;
    setSelectedId(song.id);
    setActiveSong(song);
    midiSessionRef.current = null;
    setTracks([]);
    setChords([]);
    setGroups([]);

    try {
      const file = await resolveSongFile(song.rootId, song.relativePath);
      const decoded = await decodeEmk(file, {
        songId: song.id,
        rootId: song.rootId,
        relativePath: song.relativePath,
        folderPath: song.folderPath
      });
      if (selectedIdRef.current !== song.id) return;
      if (!decoded.midiBuffer || decoded.song.decodeStatus === 'failed') {
        await applyDecodeToSong(song, decoded.song);
        setActiveSong({ ...song, ...decoded.song, title: song.titleManual ? song.title : decoded.song.title });
        setNotice(decoded.song.decodeMessage || 'ถอดรหัสไฟล์ไม่สำเร็จ');
        return;
      }
      const merged = await applyDecodeToSong(song, decoded.song);
      if (selectedIdRef.current !== song.id) return;
      // Keep saved key/tempo on the active row (applyDecode may not carry them).
      const withPrefs = { ...merged, keyShift: song.keyShift ?? 0, tempoPercent: song.tempoPercent ?? 100 };
      setActiveSong(withPrefs);
      setSongs((rows) => rows.map((s) => (s.id === withPrefs.id ? { ...s, ...withPrefs } : s)));
      midiSessionRef.current = { songId: song.id, buffer: decoded.midiBuffer };

      let trackRows = await listTracks(song.id);
      let groupRows = await listGroups(song.id);
      let chordRows = await listChords(song.id);
      const needTracks = trackRows.length === 0 || trackRows.some((t) =>
        (t.family === 'Drums' && !t.drumCategory) || t.baseVolume === undefined || !t.channels?.length
      );
      if (needTracks && decoded.tracks.length) {
        const prevById = new Map(trackRows.map((t) => [t.id, t]));
        trackRows = decoded.tracks.map((t) => {
          const id = trackRowId(song.id, t);
          const prev = prevById.get(id);
          return {
            ...t,
            songId: song.id,
            id,
            // Keep mute / solo / fader the user set last time.
            muted: prev?.muted ?? t.muted,
            solo: prev?.solo ?? t.solo,
            volume: prev?.volume ?? t.volume,
            baseVolume: t.baseVolume ?? prev?.baseVolume
          };
        });
        await replaceTracks(song.id, trackRows);
        groupRows = buildGroups(song.id, trackRows, groupRows);
        await replaceGroups(song.id, groupRows);
      }
      if (trackRows.length && groupRows.length === 0) {
        groupRows = buildGroups(song.id, trackRows, []);
        await replaceGroups(song.id, groupRows);
      }
      setTracks(trackRows);
      setGroups(groupRows);
      setChords(chordRows);
      setOpenGroups(new Set(groupRows.filter((g) => g.name === 'Drums').map((g) => g.id)));

      const outdated = chordRows.length > 0 && chordRows.every((c) => c.source === 'auto' && c.version !== CHORD_ANALYSIS_VERSION);
      if ((chordRows.length === 0 || outdated) && decoded.midiBuffer) {
        void ensureChordsForSong(song.id, decoded.midiBuffer);
      }
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'เปิดไฟล์จากโฟลเดอร์ไม่สำเร็จ');
    }
  }

  async function savePlaybackPrefs(patch: { keyShift?: number; tempoPercent?: number }) {
    if (!selectedIdRef.current) return;
    const id = selectedIdRef.current;
    await updateSong(id, patch);
    setActiveSong((s) => (s && s.id === id ? { ...s, ...patch } : s));
    setSongs((rows) => rows.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  }

  async function ensureChordsForSong(songId: string, midiBuffer: ArrayBuffer) {
    setAnalyzingChords(true);
    try {
      const generated = analyzeChords(midiBuffer, songId);
      await replaceChords(songId, generated);
      if (selectedIdRef.current === songId) setChords(generated);
      if (!generated.length) setNotice('วิเคราะห์คอร์ดไม่ได้ ลองเพิ่มคอร์ดเอง');
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'วิเคราะห์คอร์ดไม่สำเร็จ');
    } finally {
      setAnalyzingChords(false);
    }
  }

  function sessionMidi(): ArrayBuffer | null {
    const s = midiSessionRef.current;
    return s && s.songId === selectedIdRef.current ? s.buffer : null;
  }

  async function startPlayback() {
    const midi = sessionMidi();
    if (!midi || !activeSong) { setNotice('ยังโหลดไฟล์เพลงไม่ได้'); return; }
    if (!soundFont) { setNotice('เลือก SoundFont (.sf2 / .sf3) ก่อน แล้วกดเล่นอีกครั้ง'); openFilePicker(sfRef.current); return; }
    try {
      const routed = routeMidi(midi.slice(0), keyShift, drumTrackIndexes(activeTracks));
      routingRef.current = { songId: activeSong.id, trackChannels: routed.trackChannels };
      await player.loadAndPlay(routed.bytes, soundFont.slice(0), routed.channelCount, routed.drumChannels);
      if (routed.sharedTracks.length) setNotice(`${routed.sharedTracks.length} แทร็กยังต้องใช้ช่องเสียงร่วมกัน เพราะช่องว่างไม่พอ`);
      if (position > 0) player.seek(position);
      player.setTempo(tempo);
      await applyMixerRouting(activeSong.id);
      setLoaded(true);
      setPlaying(true);
    } catch (e) { setNotice(e instanceof Error ? e.message : 'เริ่มเล่นเพลงไม่สำเร็จ'); }
  }
  function playSong() {
    if (playing || !activeSong) return;
    if (loaded && player.isLoaded) { player.play(); setPlaying(true); }
    else void startPlayback();
  }
  function pauseSong() { player.pause(); setPlaying(false); }
  function stopSong() {
    player.clear();
    setPlaying(false);
    setLoaded(false);
    setPosition(0);
  }
  function seekTo(seconds: number) {
    const v = Math.max(0, Math.min(duration, seconds));
    setPosition(v);
    if (loaded) player.seek(v);
  }
  async function changeKey(delta: number) {
    const next = Math.max(-12, Math.min(12, keyShift + delta));
    if (next === keyShift) return;
    setKeyShift(next);
    void savePlaybackPrefs({ keyShift: next });
    const midi = sessionMidi();
    if (loaded && activeSong && midi && soundFont) {
      const was = playing;
      const at = player.currentTime;
      try {
        const routed = routeMidi(midi.slice(0), next, drumTrackIndexes(activeTracks));
        routingRef.current = { songId: activeSong.id, trackChannels: routed.trackChannels };
        await player.loadAndPlay(routed.bytes, soundFont.slice(0), routed.channelCount, routed.drumChannels);
        player.seek(at);
        player.setTempo(tempo);
        await applyMixerRouting(activeSong.id);
        if (!was) { player.pause(); setPlaying(false); }
      } catch (e) { setNotice(e instanceof Error ? e.message : 'เปลี่ยนคีย์ไม่สำเร็จ'); }
    }
  }

  function changeTempo(delta: number) {
    const next = Math.max(50, Math.min(150, tempo + delta));
    if (next === tempo) return;
    setTempo(next);
    void savePlaybackPrefs({ tempoPercent: next });
  }

  async function saveChord() {
    if (!activeSong || !chordInput.trim()) return;
    // Store in song key; UI shows transposed by keyShift so convert back on save.
    const symbol = transposeChord(chordInput.trim(), -keyShift);
    const row: ChordRecord = { id: editingChord ?? uid(), songId: activeSong.id, tick: Math.max(0, Number(chordTick) || 0), symbol, source: 'manual' };
    await putChord(row);
    setChords(await listChords(activeSong.id));
    setChordInput(''); setEditingChord(null); setShowChordForm(false);
  }
  async function deleteChordRow(id: string) {
    await dbDeleteChord(id);
    setChords(await listChords(selectedId!));
  }
  async function importChords(file: File) {
    if (!activeSong) return;
    const text = await file.text();
    let rows: { tick?: number; time?: number; symbol?: string; chord?: string }[] = [];
    if (file.name.toLowerCase().endsWith('.json')) rows = JSON.parse(text);
    else rows = text.split(/\r?\n/).filter(Boolean).slice(1).map((line) => { const [tick, symbol] = line.split(','); return { tick: Number(tick), symbol: symbol?.trim() }; });
    const normalized: ChordRecord[] = rows.filter((r) => r.symbol || r.chord).map((r) => ({ id: uid(), songId: activeSong.id, tick: Number(r.tick ?? (r.time ?? 0) * 960), symbol: String(r.symbol ?? r.chord), source: 'import' }));
    await replaceChords(activeSong.id, normalized);
    setChords(normalized);
    setNotice(`นำเข้าคอร์ด ${normalized.length} ตัวแล้ว`);
  }
  function openChordForm(chord?: ChordRecord) {
    setChordsOpen(true);
    setShowChordForm(true);
    setEditingChord(chord?.id ?? null);
    setChordInput(chord ? transposeChord(chord.symbol, keyShift) : '');
    setChordTick(String(chord?.tick ?? Math.round(songTick)));
  }

  async function applyMixerRouting(songId: string) {
    const [trackRows, groupRows] = await Promise.all([listTracks(songId), listGroups(songId)]);
    const soloActive = trackRows.some((t) => t.solo) || groupRows.some((g) => g.solo);
    const routing = routingRef.current?.songId === songId ? routingRef.current.trackChannels : null;
    const channelGain = new Map<number, number>();
    for (const track of trackRows) {
      const group = groupOf(track, groupRows);
      const audible = !track.muted && !group?.muted && (!soloActive || track.solo || Boolean(group?.solo));
      const gain = audible ? relativeGain(track.volume, track.baseVolume) * (group ? relativeGain(group.volume, group.baseVolume) : 1) : 0;
      const channel = routing?.get(track.drumCategory ? `drum:${track.drumCategory}` : String(track.trackIndex));
      if (channel === undefined) continue;
      channelGain.set(channel, Math.max(channelGain.get(channel) ?? 0, gain));
    }
    channelGain.forEach((gain, channel) => player.setChannelGain(channel, gain));
    setTracks(trackRows); setGroups(groupRows);
  }
  async function updateTrack(track: TrackMix, patch: Partial<TrackMix>) {
    await putTrack({ ...track, ...patch });
    await applyMixerRouting(track.songId);
  }
  async function updateGroup(group: GroupMix, patch: Partial<GroupMix>) {
    await putGroup({ ...group, ...patch });
    await applyMixerRouting(group.songId);
  }
  async function moveTrackToGroup(track: TrackMix, groupId: string) {
    const rows = await listGroups(track.songId);
    const next = rows.map((g) => {
      const members = (g.trackIds ?? activeTracks.filter((t) => t.family === g.name).map((t) => t.id)).filter((id) => id !== track.id);
      return { ...g, trackIds: g.id === groupId ? [...members, track.id] : members };
    });
    await replaceGroups(track.songId, next);
    await applyMixerRouting(track.songId);
  }
  async function resetMixer() {
    if (!activeSong) return;
    const reset = activeTracks.map((t) => ({ ...t, muted: false, solo: false, volume: t.baseVolume ?? 100 }));
    await replaceTracks(activeSong.id, reset);
    const fresh = buildGroups(activeSong.id, reset, []);
    await replaceGroups(activeSong.id, fresh);
    await applyMixerRouting(activeSong.id);
  }
  function toggleGroupOpen(id: string) {
    setOpenGroups((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }

  async function removeSong(song: SongRecord) {
    if (!window.confirm(`ลบ "${song.title}" ออกจากคลัง?\nไฟล์ต้นฉบับในเครื่องของคุณจะไม่ถูกลบ`)) return;
    if (song.id === selectedId) { stopSong(); setSelectedId(null); setActiveSong(null); midiSessionRef.current = null; }
    await removeSongFromLibrary(song.id);
    await refreshLibrary({ keepPage: true });
    setNotice(`ลบ "${song.title}" แล้ว`);
  }

  async function clearLibrary() {
    const count = libraryCount;
    stopSong();
    setSelectedId(null);
    setActiveSong(null);
    midiSessionRef.current = null;
    setTracks([]); setGroups([]); setChords([]); setQuery('');
    setClearConfirm(false); setMenu(null);
    await wipeLibrary();
    setSongs([]); setSongTotal(0); setLibraryCount(0); setPage(0);
    setNotice(`ลบรายการในคลังแล้ว ${count} เพลง (ไฟล์ต้นฉบับในเครื่องไม่ถูกลบ)`);
  }

  async function saveSongEdit() {
    if (!editSong) return;
    await editSongDetails(editSong.id, { title: editTitle.trim() || editSong.title, artist: editArtist.trim(), key: editKey.trim() || '—' });
    const updated = { ...editSong, title: editTitle.trim() || editSong.title, artist: editArtist.trim(), key: editKey.trim() || '—', titleManual: true, artistManual: true, keyManual: true };
    setSongs((rows) => rows.map((s) => (s.id === updated.id ? updated : s)));
    if (activeSong?.id === updated.id) setActiveSong(updated);
    setEditSong(null);
    setNotice('บันทึกรายละเอียดเพลงแล้ว');
  }

  const mixControls = (item: TrackMix | GroupMix, onChange: (patch: { muted?: boolean; solo?: boolean; volume?: number }) => void, label: string) => (
    <>
      <button className={`icon-toggle${item.muted ? ' on-mute' : ''}`} title={item.muted ? `เปิดเสียง ${label}` : `ปิดเสียง ${label}`} aria-pressed={item.muted} onClick={() => onChange({ muted: !item.muted })}>
        {item.muted ? <VolumeX size={17} /> : <Volume2 size={17} />}
      </button>
      <button className={`solo-toggle${item.solo ? ' on-solo' : ''}`} title={`ฟังเฉพาะ ${label}`} aria-pressed={item.solo} onClick={() => onChange({ solo: !item.solo })}>เดี่ยว</button>
      <input className="slider" type="range" min="0" max={MAX_VOLUME} aria-label={`ระดับเสียง ${label}`} value={item.muted ? 0 : item.volume}
        title={`ค่าในไฟล์ ${item.baseVolume ?? 100}`}
        style={{ '--fill': `${((item.muted ? 0 : item.volume) / MAX_VOLUME) * 100}%` } as CSSProperties}
        onChange={(e) => onChange({ volume: Number(e.target.value), muted: false })} />
      <span className="level">{item.muted ? 0 : item.volume}</span>
    </>
  );

  const ungrouped = activeTracks.filter((t) => !groupOf(t, activeGroups));
  const soloAny = activeTracks.some((t) => t.solo) || activeGroups.some((g) => g.solo);
  const mixTouched = activeTracks.some((t) => t.muted || t.solo || t.volume !== (t.baseVolume ?? 100)) || activeGroups.some((g) => g.muted || g.solo || g.volume !== (g.baseVolume ?? 100));
  const sfMissing = !soundFont;

  if (booting) {
    return <div className="app"><div className="welcome" style={{ margin: 'auto' }}><p className="muted">กำลังเปิดคลังเพลง…</p></div></div>;
  }

  return (
    <div className="app">
      <header className="topbar" {...(importing ? ({ inert: '' } as object) : {})}>
        <div className="brand"><span className="brand-mark"><AudioLines size={18} /></span>Backtrack Studio</div>
        <div className="topbar-spacer" />
        <button className={`chip-btn${sfMissing ? ' attention' : ''}`} onClick={(e) => { e.stopPropagation(); openFilePicker(sfRef.current); }} title="เลือกไฟล์เสียงดนตรี (SoundFont)">
          <Disc3 size={16} />
          <span>{sfMissing ? 'เลือก SoundFont' : soundFontName || 'SoundFont'}</span>
        </button>
        <div className="menu-anchor">
          <button className="btn primary" onClick={(e) => { e.stopPropagation(); setMenu(menu === 'add' ? null : 'add'); }} aria-haspopup="menu" aria-expanded={menu === 'add'}>
            <Plus size={17} /> เพิ่มเพลง
          </button>
          {menu === 'add' && (
            <div className="popover right" role="menu" onClick={(e) => e.stopPropagation()}>
              <button type="button" role="menuitem" onClick={(e) => { e.stopPropagation(); void startAddFiles(); }}>
                <FileUp size={16} /> เลือกไฟล์ .emk
              </button>
              <button type="button" role="menuitem" onClick={(e) => { e.stopPropagation(); void startAddFolder(); }}>
                <FolderOpen size={16} /> ผูกโฟลเดอร์
              </button>
              <button type="button" role="menuitem" onClick={(e) => { e.stopPropagation(); void startImportPacks(); }}>
                <PackageOpen size={16} /> นำเข้า .emkpack
              </button>
              <p>{fsOk ? 'แพ็กจะแตก .emk ลงโฟลเดอร์ Imports พร้อมค่าคีย์/มิกเซอร์/คอร์ด' : 'ต้องใช้ Chrome หรือ Edge'}</p>
            </div>
          )}
        </div>
      </header>

      <div className="layout" {...(importing ? ({ inert: '' } as object) : {})}>
        <aside className="library" aria-label="คลังเพลง">
          <div className="library-head">
            <div className="library-title">
              <h2>เพลงของฉัน <span>{query.trim() ? `${songTotal}/${libraryCount}` : libraryCount}</span></h2>
              {libraryCount > 0 && (
                <div className="menu-anchor">
                  <button className="more" aria-label="ตัวเลือกคลังเพลง" onClick={(e) => { e.stopPropagation(); setMenu(menu === 'library' ? null : 'library'); }}>
                    <MoreHorizontal size={18} />
                  </button>
                  {menu === 'library' && (
                    <div className="popover right" role="menu" onClick={(e) => e.stopPropagation()}>
                      <button role="menuitem" onClick={() => { void startEnrichTitles(); }}>
                        <Sparkles size={16} /> อ่านชื่อเพลงจากไฟล์
                      </button>
                      <button role="menuitem" className="danger" onClick={() => { setMenu(null); setClearConfirm(true); }}>
                        <Trash2 size={16} /> ล้างคลังเพลงทั้งหมด
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
            {(libraryCount > 0 || query.trim().length > 0) && (
              <label className="search">
                <Search size={16} />
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="ค้นหาชื่อเพลงหรือศิลปิน" aria-label="ค้นหาเพลง" />
                {query && <button onClick={() => setQuery('')} aria-label="ล้างคำค้น"><X size={14} /></button>}
              </label>
            )}
          </div>
          {libraryCount === 0 && !query.trim() ? (
            <div className="dropzone">
              <FolderOpen size={30} />
              <b>ยังไม่มีเพลง</b>
              <p>ผูกโฟลเดอร์บนเครื่อง หรือเลือกไฟล์ .emk (Chrome / Edge)</p>
              <div className="dropzone-actions">
                <button type="button" className="btn primary" onClick={() => void startAddFiles()}>เลือกไฟล์</button>
                <button type="button" className="btn" onClick={() => void startAddFolder()}>ผูกโฟลเดอร์</button>
              </div>
            </div>
          ) : songTotal === 0 ? (
            <div className="list-empty">
              ไม่พบเพลงที่ตรงกับ “{query}”
              <button type="button" className="link" onClick={() => setQuery('')}>ล้างคำค้น</button>
            </div>
          ) : (
            <>
              <ul className="song-list">
                {songs.map((song) => (
                  <li key={song.id} className={`song${selectedId === song.id ? ' selected' : ''}`}>
                    <button className="song-main" onClick={() => void selectSong(song)} aria-current={selectedId === song.id}>
                      <span className="song-cover"><Music2 size={18} /></span>
                      <span className="song-text">
                        <b>{song.title}</b>
                        <span>{song.artist || song.fileName}</span>
                      </span>
                      <span className="song-meta">
                        {song.key !== '—' ? `คีย์ ${song.key}` : '\u00a0'}
                        <br />{song.tempo ? `${song.tempo} BPM` : '\u00a0'}
                      </span>
                    </button>
                    {song.decodeStatus === 'failed' && <span className="song-warn" title={song.decodeMessage}>เปิดไม่ได้</span>}
                    <div className="menu-anchor">
                      <button className="more" aria-label={`ตัวเลือกของ ${song.title}`} onClick={(e) => {
                        e.stopPropagation();
                        toggleSongMenu(song.id, e.currentTarget);
                      }}><MoreHorizontal size={18} /></button>
                      {menu === song.id && menuPos && createPortal(
                        <div
                          className="popover right popover-fixed"
                          role="menu"
                          style={{ top: menuPos.top, bottom: menuPos.bottom, right: menuPos.right }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button role="menuitem" onClick={() => {
                            setMenu(null); setMenuPos(null);
                            setEditSong(song);
                            setEditTitle(song.title);
                            setEditArtist(song.artist);
                            setEditKey(song.key === '—' ? '' : song.key);
                          }}><Pencil size={16} /> แก้ไขรายละเอียด</button>
                          <button role="menuitem" onClick={() => { void startExportPack(song.id); }}>
                            <Package size={16} /> ส่งออก .emkpack
                          </button>
                          <button role="menuitem" className="danger" onClick={() => { setMenu(null); setMenuPos(null); void removeSong(song); }}><Trash2 size={16} /> ลบออกจากคลัง</button>
                        </div>,
                        document.body
                      )}
                    </div>
                  </li>
                ))}
              </ul>
              {pageCount > 1 && (
                <div className="library-pager">
                  <button className="btn" disabled={page <= 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>ก่อนหน้า</button>
                  <span>{page + 1} / {pageCount}</span>
                  <button className="btn" disabled={page >= pageCount - 1} onClick={() => setPage((p) => p + 1)}>ถัดไป</button>
                </div>
              )}
            </>
          )}
        </aside>

        <main className="player">
          {!activeSong ? (
            <section className="welcome">
              <h1>พร้อมซ้อมกีตาร์หรือยัง</h1>
              <p>ผูกโฟลเดอร์เพลงบนเครื่อง แล้วเลือกเพลงทางซ้าย — ไม่ต้องก็อปไฟล์เข้าเบราว์เซอร์</p>
              <ol className="checklist">
                <li className={libraryCount ? 'done' : ''}><span>{libraryCount ? <Check size={15} /> : 1}</span> ผูกโฟลเดอร์หรือเลือกไฟล์ .emk</li>
                <li className={soundFont ? 'done' : ''}><span>{soundFont ? <Check size={15} /> : 2}</span> เลือก SoundFont ให้ตรงกับเครื่องที่ใช้ซ้อม</li>
                <li><span>3</span> เลือกเพลงทางซ้าย แล้วกดเล่น</li>
              </ol>
              {!fsOk && <p className="note">เบราว์เซอร์นี้ยังไม่รองรับการผูกโฟลเดอร์ แนะนำ Chrome หรือ Edge</p>}
            </section>
          ) : (
            <>
              <section className="now">
                <div className="now-title">
                  <h1>{activeSong.title}</h1>
                  <p>{[activeSong.artist, activeSong.key !== '—' ? `คีย์ ${activeSong.key}` : '', activeSong.tempo ? `${activeSong.tempo} BPM` : '', fmt(duration)].filter(Boolean).join('  ·  ')}</p>
                </div>
                <div className="stage">
                  <div className="stage-chords" aria-live="off">
                    <div><small>คอร์ดตอนนี้</small><b>{analyzingChords ? '…' : currentChord ? transposeChord(currentChord.symbol, keyShift) : '–'}</b></div>
                    <div className="next"><small>ถัดไป</small><b>{nextChord ? transposeChord(nextChord.symbol, keyShift) : '–'}</b></div>
                    {analyzingChords && <span className="stage-status">กำลังวิเคราะห์คอร์ด…</span>}
                  </div>
                  {lyricEvents.length || activeSong.lyricLines?.length
                    ? <KaraokeStage events={lyricEvents} chords={activeChords} tick={songTick} ppq={songPpq} endTick={secondsToTicks(duration, songPpq, activeSong.tempoMap, activeSong.tempo)} keyShift={keyShift} fallbackLines={activeSong.lyricLines} />
                    : <div className="stage-empty">{activeSong.decodeStatus === 'pending' ? 'กำลังรอถอดรหัส…' : 'ไฟล์นี้ไม่มีเนื้อเพลง'}</div>}
                </div>
                <div className="transport">
                  <div className="scrub">
                    <span>{fmt(position)}</span>
                    <input className="slider progress" type="range" min="0" max={Math.max(duration, 1)} step="0.1" aria-label="ตำแหน่งในเพลง"
                      value={Math.min(position, duration || 0)}
                      style={{ '--fill': `${duration ? (position / duration) * 100 : 0}%` } as CSSProperties}
                      onChange={(e) => seekTo(Number(e.target.value))} />
                    <span>{fmt(duration)}</span>
                  </div>
                  <div className="transport-row">
                    <div className="stepper" role="group" aria-label="เปลี่ยนคีย์">
                      <span>คีย์</span>
                      <button onClick={() => void changeKey(-1)} aria-label="ลดคีย์ครึ่งเสียง">−</button>
                      <b>{keyShift > 0 ? '+' : ''}{keyShift}</b>
                      <button onClick={() => void changeKey(1)} aria-label="เพิ่มคีย์ครึ่งเสียง">+</button>
                    </div>
                    <div className="buttons">
                      <button className="round" title="กลับไปต้นเพลง" aria-label="กลับไปต้นเพลง" onClick={() => seekTo(0)}><SkipBack size={20} /></button>
                      <button className="play" title={playing ? 'พัก (เว้นวรรค)' : 'เล่น (เว้นวรรค)'} aria-label={playing ? 'พัก' : 'เล่น'} onClick={playing ? pauseSong : playSong}>
                        {playing ? <Pause size={26} fill="currentColor" /> : <Play size={26} fill="currentColor" />}
                      </button>
                      <button className="round" title="หยุดและล้างออกจากเครื่องเล่น" aria-label="หยุด" onClick={stopSong} disabled={!loaded}><Square size={17} fill="currentColor" /></button>
                      <button className="round" title="ข้ามไป 10 วินาที" aria-label="ข้ามไป 10 วินาที" onClick={() => seekTo(position + 10)}><SkipForward size={20} /></button>
                    </div>
                    <div className="stepper" role="group" aria-label="ปรับความเร็ว">
                      <span>ความเร็ว</span>
                      <button onClick={() => changeTempo(-5)} aria-label="ช้าลง">−</button>
                      <b>{tempo}%</b>
                      <button onClick={() => changeTempo(5)} aria-label="เร็วขึ้น">+</button>
                    </div>
                  </div>
                </div>
              </section>

              <section className="card">
                <button className="card-head" onClick={() => setMixerOpen((v) => !v)} aria-expanded={mixerOpen}>
                  {mixerOpen ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                  <h2>ปรับเสียงเครื่องดนตรี</h2>
                  <span className="hint">{soloAny ? 'กำลังฟังเฉพาะบางเครื่อง' : 'ปิดเสียงเครื่องที่คุณจะเล่นเอง'}</span>
                </button>
                {mixerOpen && (
                  <div className="card-body">
                    {activeTracks.length === 0 ? <p className="muted">ไม่พบข้อมูลเครื่องดนตรีในไฟล์นี้</p> : (
                      <>
                        <p className="note">ระดับเสียงเริ่มต้นเป็นค่าที่ผู้ทำไฟล์ตั้งไว้ (0–127)</p>
                        <ul className="mix">
                          {activeGroups.map((g) => {
                            const drumOrder = new Map(DRUM_CATEGORIES.map((c, i) => [c.id, i]));
                            const members = activeTracks
                              .filter((t) => groupOf(t, activeGroups)?.id === g.id)
                              .sort((a, b) => (drumOrder.get(a.drumCategory ?? '') ?? 99) - (drumOrder.get(b.drumCategory ?? '') ?? 99) || a.trackIndex - b.trackIndex);
                            if (!members.length) return null;
                            const open = openGroups.has(g.id);
                            return (
                              <li key={g.id}>
                                <div className="mix-row">
                                  <button className="mix-name" onClick={() => toggleGroupOpen(g.id)} aria-expanded={open} title="แสดงเครื่องดนตรีในกลุ่มนี้">
                                    {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                                    <span className="mix-icon">{g.name === 'Guitar' ? <Guitar size={16} /> : <Music2 size={16} />}</span>
                                    <b>{familyLabel(g.name)}</b>
                                    <small>{members.length > 1 ? `${members.length} แทร็ก` : ''}</small>
                                  </button>
                                  {mixControls(g, (patch) => void updateGroup(g, patch), familyLabel(g.name))}
                                </div>
                                {open && (
                                  <ul className="mix-sub">
                                    {members.map((t) => (
                                      <li className="mix-row" key={t.id}>
                                        <span className="mix-name sub"><b>{trackLabel(t)}</b>{!t.drumCategory && <small>ช่อง {t.channels.map((c) => c + 1).join(', ')}</small>}</span>
                                        {mixControls(t, (patch) => void updateTrack(t, patch), trackLabel(t))}
                                        {!t.drumCategory && (
                                          <select className="move" aria-label={`ย้าย ${trackLabel(t)} ไปกลุ่มอื่น`} value={g.id} onChange={(e) => void moveTrackToGroup(t, e.target.value)}>
                                            {activeGroups.map((o) => <option key={o.id} value={o.id}>{familyLabel(o.name)}</option>)}
                                          </select>
                                        )}
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </li>
                            );
                          })}
                          {ungrouped.map((t) => (
                            <li className="mix-row" key={t.id}>
                              <span className="mix-name"><b>{trackLabel(t)}</b></span>
                              {mixControls(t, (patch) => void updateTrack(t, patch), trackLabel(t))}
                            </li>
                          ))}
                        </ul>
                        {mixTouched && <button className="link" onClick={() => void resetMixer()}>กลับไปใช้ค่าตามไฟล์</button>}
                      </>
                    )}
                  </div>
                )}
              </section>

              <section className="card">
                <button className="card-head" onClick={() => setChordsOpen((v) => !v)} aria-expanded={chordsOpen}>
                  {chordsOpen ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                  <h2>คอร์ดทั้งเพลง</h2>
                  <span className="hint">{analyzingChords ? 'กำลังวิเคราะห์…' : `${activeChords.length} ตัว`}</span>
                </button>
                {chordsOpen && (
                  <div className="card-body">
                    <div className="chord-tools">
                      <button className="btn" onClick={() => openChordForm()}><Plus size={16} /> เพิ่มคอร์ดที่ตำแหน่งนี้</button>
                      <button className="btn" onClick={() => { const m = sessionMidi(); if (m && activeSong) void ensureChordsForSong(activeSong.id, m); }} disabled={analyzingChords || !sessionMidi()}><Sparkles size={16} /> วิเคราะห์ใหม่</button>
                      <button type="button" className="link" onClick={(e) => { e.stopPropagation(); openFilePicker(chordImportRef.current); }}>นำเข้าจากไฟล์ .json / .csv</button>
                    </div>
                    {showChordForm && (
                      <div className="chord-form">
                        <label>คอร์ด<input value={chordInput} onChange={(e) => setChordInput(e.target.value)} placeholder="เช่น Am7" autoFocus /></label>
                        <label>ตำแหน่ง (tick)<input value={chordTick} onChange={(e) => setChordTick(e.target.value)} inputMode="numeric" /></label>
                        <button className="btn primary" onClick={() => void saveChord()}><Save size={16} /> บันทึก</button>
                        <button className="btn" onClick={() => { setShowChordForm(false); setEditingChord(null); setChordInput(''); }}>ยกเลิก</button>
                      </div>
                    )}
                    {activeChords.length === 0 ? <p className="muted">ยังไม่มีคอร์ด</p> : (
                      <ul className="chord-list">
                        {activeChords.map((c, i) => (
                          <li key={c.id} className={i === chordIdx ? 'now' : ''}>
                            <button className="chord-jump" onClick={() => seekTo(ticksToSeconds(c.tick, songPpq, activeSong.tempoMap, activeSong.tempo))} title="ไปที่ตำแหน่งนี้">
                              <b>{transposeChord(c.symbol, keyShift)}</b>
                              <span>{fmt(ticksToSeconds(c.tick, songPpq, activeSong.tempoMap, activeSong.tempo))}</span>
                            </button>
                            <button className="mini" aria-label={`แก้คอร์ด ${transposeChord(c.symbol, keyShift)}`} onClick={() => openChordForm(c)}><Pencil size={14} /></button>
                            <button className="mini" aria-label={`ลบคอร์ด ${transposeChord(c.symbol, keyShift)}`} onClick={() => void deleteChordRow(c.id)}><X size={14} /></button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </section>
            </>
          )}
        </main>
      </div>

      <input ref={sfRef} className="sr-file" type="file" accept=".sf2,.sf3" tabIndex={-1} aria-hidden="true" onChange={(e) => { const f = e.target.files?.[0]; if (f) void persistSoundFont(f); e.target.value = ''; }} />
      <input ref={chordImportRef} className="sr-file" type="file" accept=".json,.csv" tabIndex={-1} aria-hidden="true" onChange={(e) => { const f = e.target.files?.[0]; if (f) void importChords(f); e.target.value = ''; }} />

      {notice && <div className="toast" role="status"><span>{notice}</span><button onClick={() => setNotice('')} aria-label="ปิด"><X size={15} /></button></div>}
      {clearConfirm && (
        <div className="import-overlay" role="alertdialog" aria-modal="true" aria-labelledby="clear-title" aria-describedby="clear-desc">
          <div className="import-dialog confirm-dialog">
            <b id="clear-title">ลบเพลงทั้งหมดในคลัง?</b>
            <span id="clear-desc">จะลบรายการ {libraryCount} เพลงในคลัง พร้อมคอร์ดและมิกเซอร์ ไฟล์ .emk ต้นฉบับไม่ถูกลบ</span>
            <div className="dialog-actions">
              <button className="btn" onClick={() => setClearConfirm(false)}>ยกเลิก</button>
              <button className="btn danger" onClick={() => void clearLibrary()}><Trash2 size={16} /> ลบทั้งหมด</button>
            </div>
          </div>
        </div>
      )}
      {editSong && (
        <div className="import-overlay" role="dialog" aria-modal="true" aria-labelledby="edit-song-title">
          <div className="import-dialog confirm-dialog">
            <b id="edit-song-title">แก้ไขรายละเอียดเพลง</b>
            <label className="edit-field">ชื่อเพลง<input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} /></label>
            <label className="edit-field">ศิลปิน<input value={editArtist} onChange={(e) => setEditArtist(e.target.value)} /></label>
            <label className="edit-field">คีย์<input value={editKey} onChange={(e) => setEditKey(e.target.value)} placeholder="เช่น G / Am" /></label>
            <small>แก้เฉพาะในคลัง ไม่เปลี่ยนชื่อไฟล์บนเครื่อง</small>
            <div className="dialog-actions">
              <button className="btn" onClick={() => setEditSong(null)}>ยกเลิก</button>
              <button className="btn primary" onClick={() => void saveSongEdit()}>บันทึก</button>
            </div>
          </div>
        </div>
      )}
      {importing && (() => {
        const total = Math.max(1, importProgress?.total ?? 1);
        const done = importProgress?.done ?? 0;
        const pct = Math.min(100, Math.round((done / total) * 100));
        const scanning = !importProgress || importProgress.scanning;
        return (
          <div className="import-overlay" role="alertdialog" aria-modal="true" aria-label="กำลังสแกนโฟลเดอร์">
            <div className="import-dialog">
              {scanning && <div className="spinner" />}
              <b>{scanning ? 'กำลังค้นหาเพลง' : `กำลังบันทึกรายชื่อ ${pct}%`}</b>
              <div className="progress-track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><div style={{ width: `${pct}%` }} /></div>
              <span>{importProgress?.name || '…'}</span>
              <small>ไฟล์ยังอยู่บนเครื่อง คลังเก็บแค่รายชื่อ</small>
              <button type="button" className="btn" onClick={cancelImport}>ยกเลิก</button>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
