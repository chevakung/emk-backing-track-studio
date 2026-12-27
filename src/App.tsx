import { useCallback, useEffect, useMemo, useRef, useState, startTransition } from 'react';
import { createPortal } from 'react-dom';
import type { CSSProperties, ReactNode } from 'react';
import {
  ArrowLeft, AudioLines, ChevronDown, ChevronLeft, ChevronRight, CirclePlay, Clock, Disc3, Download, Drum, FastForward, FileUp,
  FolderOpen, Guitar, Heart, Library, ListMusic, ListOrdered, ListPlus, ListX, Menu as MenuIcon, Moon, MoreHorizontal, Music2,
  Music4, Package, PackageOpen, Pause, Pencil, Piano, Play, Plus, Repeat, Repeat1, Rewind, Save,
  Search, Settings, SkipBack, SkipForward, SlidersHorizontal, Sparkles, Square, Star, Sun, Trash2, Upload, Volume2, VolumeX, X
} from 'lucide-react';
import { loadSoundFont, saveSoundFont } from './lib/db';
import { decodeEmk } from './lib/emk';
import { analyzeChords, chordsForDisplay, needsChordAnalysis, parseChordImport, transposeChord } from './lib/chords';
import { AudioPlayer } from './lib/audio';
import { secondsToTicks, ticksToSeconds } from './lib/timing';
import { DRUM_CATEGORIES, routeMidi } from './lib/trackRouting';
import { resolveSongFile, isAccessError, reconnectRoot, repickRoot, sessionFolder, useSessionFolder, type SessionFolder } from './lib/fsAccess';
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
  rootKind,
  recommendationSongs,
  createPlaylist,
  deleteChord as dbDeleteChord,
  deletePlaylist,
  getLibraryCounts,
  listChords,
  listGroups,
  listPlaylists,
  listTracks,
  openLibraryDb,
  playlistIdsForSong,
  putChord,
  putGroup,
  putTrack,
  renamePlaylist,
  replaceChords,
  saveChordAnalysis,
  type AnalysisMode,
  replaceGroups,
  replaceTracks,
  searchSongs,
  setSongInPlaylist,
  updateSong
} from './lib/sqlite';
import { ChordAnalysisDialog } from './components/ChordAnalysisDialog';
import { MixerStrip, isMelodyGuideTrack, liveBucket, type LiveMuteKey } from './components/MixerStrip';
import { ChordBox } from './components/ChordBox';
import { ChordPreview } from './components/ChordPreview';
import { chordCue } from './lib/chordCue';
import { KaraokeStage } from './components/KaraokeStage';
import { SongbookOpenButton, SongbookOverlay } from './components/SongbookOverlay';
import { buildRecommendations, clearRecommendationHistory, noteDiscovery, noteSongPlayed, recordPlayPair } from './lib/recommend';
import { exportStudioBackup, importStudioBackup, rebindLibraryFolders } from './lib/studioBackup';
import { applyTheme, loadTheme, toggleTheme, type AppTheme } from './lib/theme';
import type { ChordRecord, GroupMix, LibraryView, Playlist, SongRecord, TrackMix } from './types';

const player = new AudioPlayer();
const fmt = (s: number) => `${Math.floor(s / 60).toString().padStart(2, '0')}:${Math.floor(s % 60).toString().padStart(2, '0')}`;
const uid = () => crypto.randomUUID();
/** Max hits shown under the search box (no full-library paging). */
const SEARCH_LIMIT = 40;
const SIDE_LIST_LIMIT = 80;
type QueueEntry = { entryId: string; song: SongRecord };
type MobileTab = 'play' | 'search' | 'mixer';
type LiveMute = Record<LiveMuteKey, boolean>;
const LIVE_MUTE_KEY = 'emk-live-mute-v1';
const DEFAULT_LIVE_MUTE: LiveMute = { drums: false, bass: false, guitar: false, other: false };
function loadLiveMute(): LiveMute {
  try {
    const raw = localStorage.getItem(LIVE_MUTE_KEY);
    if (!raw) return { ...DEFAULT_LIVE_MUTE };
    return { ...DEFAULT_LIVE_MUTE, ...JSON.parse(raw) as Partial<LiveMute> };
  } catch {
    return { ...DEFAULT_LIVE_MUTE };
  }
}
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
/** Shift a key label such as "C", "Am" or "Bb" by semitones; unknown text is returned unchanged. */
function shiftKeyName(key: string, semitones: number): string {
  const m = key.match(/^([A-G][#b]?)(.*)$/);
  if (!m) return key;
  return transposeChord(m[1] + m[2], semitones);
}
function familyIcon(name: string, size = 18) {
  switch (name) {
    case 'Drums': return <Drum size={size} />;
    case 'Guitar': return <Guitar size={size} />;
    case 'Bass': return <Guitar size={size} />;
    case 'Keys': return <Piano size={size} />;
    case 'Organ': return <Piano size={size} />;
    case 'Strings': return <Music4 size={size} />;
    case 'Synth': return <AudioLines size={size} />;
    default: return <Music2 size={size} />;
  }
}
const VIEW_TITLE: Record<LibraryView['kind'], string> = {
  all: 'คลังเพลง',
  queue: 'คิวเพลง',
  playlists: 'เพลย์ลิสต์',
  recent: 'เล่นล่าสุด',
  favorites: 'รายการโปรด',
  playlist: 'เพลย์ลิสต์'
};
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
  /** Search hits under the sidebar search box (only when query is non-empty). */
  const [songs, setSongs] = useState<SongRecord[]>([]);
  const [songTotal, setSongTotal] = useState(0);
  /** Songs for the lower side panel (recent / favorites / playlist contents). */
  const [sideList, setSideList] = useState<SongRecord[]>([]);
  const [libraryCount, setLibraryCount] = useState(0);
  const [queue, setQueue] = useState<QueueEntry[]>([]);
  /** Which queue row is the current / playing song (allows duplicates in the queue). */
  const [playingEntryId, setPlayingEntryId] = useState<string | null>(null);
  const [playlistBrowse, setPlaylistBrowse] = useState<Playlist | null>(null);
  const [recsUpNext, setRecsUpNext] = useState<SongRecord[]>([]);
  const [recsFresh, setRecsFresh] = useState<SongRecord[]>([]);
  const [recsForYou, setRecsForYou] = useState<SongRecord[]>([]);
  const [tracks, setTracks] = useState<TrackMix[]>([]);
  const [groups, setGroups] = useState<GroupMix[]>([]);
  const [chords, setChords] = useState<ChordRecord[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeSong, setActiveSong] = useState<SongRecord | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [keyShift, setKeyShift] = useState(0);
  const [tempo, setTempo] = useState(100);
  const [playing, setPlaying] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [position, setPosition] = useState(0);
  const [chordPreview, setChordPreview] = useState<{ songId: string; generated: ChordRecord[]; detailed: boolean } | null>(null);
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
  const [mixerOpen, setMixerOpen] = useState(false);
  const [mixerTab, setMixerTab] = useState<'group' | 'track'>('group');
  const [chordsOpen, setChordsOpen] = useState(false);
  const [capo, setCapo] = useState(0);
  const [songbookOpen, setSongbookOpen] = useState(false);
  const [songbookMuted, setSongbookMuted] = useState(false);
  const [theme, setTheme] = useState<AppTheme>(() => loadTheme());
  const [loopA, setLoopA] = useState<number | null>(null);
  const [loopB, setLoopB] = useState<number | null>(null);
  const [repeat, setRepeat] = useState(false);
  const [view, setView] = useState<LibraryView>({ kind: 'all' });
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [counts, setCounts] = useState({ all: 0, favorites: 0, recent: 0, playlisted: 0 });
  const [navOpen, setNavOpen] = useState(true);
  const [mobileTab, setMobileTab] = useState<MobileTab>('play');
  const [liveMute, setLiveMute] = useState<LiveMute>(() => loadLiveMute());
  const liveMuteRef = useRef(liveMute);
  liveMuteRef.current = liveMute;
  const [playlistPicker, setPlaylistPicker] = useState<{ song: SongRecord; member: Set<string> } | null>(null);
  const [nameDialog, setNameDialog] = useState<{ mode: 'create' | 'rename'; id?: string; value: string; addSongId?: string } | null>(null);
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
  const [access, setAccess] = useState<{ id: string; kind: 'directory' | 'loose'; prompt: boolean; denied: boolean } | null>(null);
  const [connecting, setConnecting] = useState(false);
  const folderInput = useRef<HTMLInputElement>(null);
  const folderTarget = useRef<SongRecord | null>(null);
  const canPickFiles = typeof HTMLInputElement !== 'undefined' && 'webkitdirectory' in HTMLInputElement.prototype;
  const sfRef = useRef<HTMLInputElement>(null);
  const chordImportRef = useRef<HTMLInputElement>(null);
  const routingRef = useRef<{ songId: string; trackChannels: Map<string, number> } | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  const midiSessionRef = useRef<{ songId: string; buffer: ArrayBuffer } | null>(null);
  selectedIdRef.current = selectedId;
  const viewRef = useRef<LibraryView>(view);
  viewRef.current = view;
  const loopRef = useRef({ a: null as number | null, b: null as number | null, repeat: false });
  loopRef.current = { a: loopA, b: loopB, repeat };
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const playingEntryIdRef = useRef(playingEntryId);
  playingEntryIdRef.current = playingEntryId;
  const playNextInQueueRef = useRef<() => void>(() => {});

  const activeTracks = useMemo(() => tracks.filter(t => t.songId === selectedId)
    .sort((a,b) => a.trackIndex - b.trackIndex), [tracks, selectedId]);
  const activeGroups = useMemo(() => groups.filter(g => g.songId === selectedId), [groups, selectedId]);
  const activeChords = useMemo(() => chords.filter((c) => c.songId === selectedId).sort((a, b) => a.tick - b.tick), [chords, selectedId]);
  const duration = activeSong?.duration ?? 0;
  const lyricEvents = useMemo(() => [...(activeSong?.lyricEvents ?? [])].sort((a, b) => a.tick - b.tick), [activeSong?.lyricEvents]);
  const songPpq = activeSong?.ppq || 480;
  const displayChords = useMemo(() => chordsForDisplay(activeChords), [activeChords]);
  /** Chord shapes shown to the player: transposed key, minus the capo fret. */
  const chordShift = keyShift - capo;
  const songEndTick = activeSong?.endTick ?? Math.round(secondsToTicks(duration, songPpq, activeSong?.tempoMap, activeSong?.tempo));
  const songTick = !activeSong ? 0 : position >= duration ? songEndTick :
    secondsToTicks(position, songPpq, activeSong.tempoMap, activeSong.tempo);
  const cue = chordCue(displayChords, songTick, songEndTick, songPpq, chordShift, activeSong?.meterMap);
  const soundingChord = cue.current;
  const [boxSymbol, setBoxSymbol] = useState('');
  const selectShape = useCallback((symbol: string) => setBoxSymbol(old => old === symbol ? '' : symbol), []);
  const box = boxSymbol && <ChordBox shape={transposeChord(boxSymbol, chordShift)} close={() => setBoxSymbol('')} />;
  const originalKey = activeSong && activeSong.key !== '—' ? activeSong.key : null;
  const currentKey = originalKey ? shiftKeyName(originalKey, keyShift) : null;
  const lineStarts = useMemo(() => lyricEvents.filter((e) => e.isLineStart).map((e) => e.tick), [lyricEvents]);
  const queueIndex = queue.findIndex((e) => e.entryId === playingEntryId);
  const hasSearch = query.trim().length > 0;

  const recGenRef = useRef(0);
  const [recReasons,setRecReasons] = useState(new Map<string,string>());
  const countedSearch = useRef('');

  async function refreshRecommendations() {
    const gen = ++recGenRef.current;
    try {
      const exclude = new Set(queueRef.current.map((e) => e.song.id));
      const rec = await buildRecommendations({
        currentId: selectedIdRef.current,
        excludeIds: exclude,
        limit: 5
      });
      if (gen !== recGenRef.current) return;
      setRecsUpNext(rec.upNext);
      setRecsForYou(rec.forYou);
      setRecsFresh(rec.fresh);
      setRecReasons(rec.reasons);
    } catch {
      if (gen !== recGenRef.current) return;
      setRecsUpNext([]);
      setRecsForYou([]);
      setRecsFresh([]);
    }
  }

  async function refreshSidePanel() {
    const v = viewRef.current;
    if (v.kind === 'all') {
      setSideList([]);
      // Defer heavy recommend rebuild so the nav highlight paints first.
      window.setTimeout(() => {
        if (viewRef.current.kind === 'all') void refreshRecommendations();
      }, 0);
      return;
    }
    // Cancel any in-flight recommend work when leaving the library tab.
    recGenRef.current++;
    if (v.kind === 'queue') {
      setSideList([]);
      return;
    }
    if (v.kind === 'playlists') {
      if (playlistBrowse) {
        setSideList(await searchSongs('', 0, SIDE_LIST_LIMIT, { kind: 'playlist', id: playlistBrowse.id }));
      } else {
        setSideList([]);
      }
      return;
    }
    if (v.kind === 'playlist') {
      setSideList(await searchSongs('', 0, SIDE_LIST_LIMIT, v));
      return;
    }
    setSideList(await searchSongs('', 0, SIDE_LIST_LIMIT, v));
  }

  async function runSearch(q: string) {
    const trimmed = q.trim();
    if (!trimmed) {
      setSongs([]);
      setSongTotal(0);
      return;
    }
    const searchView: LibraryView = { kind: 'all' };
    // Fetch one extra row instead of running a separate full-table COUNT(*) scan.
    const hits = await searchSongs(trimmed, 0, SEARCH_LIMIT + 1, searchView);
    const hasMore = hits.length > SEARCH_LIMIT;
    const shown = hasMore ? hits.slice(0, SEARCH_LIMIT) : hits;
    setSongs(shown);
    setSongTotal(hasMore ? SEARCH_LIMIT + 1 : shown.length);
  }

  async function refreshLibrary(opts?: { selectId?: string; sideOnly?: boolean }) {
    if (!opts?.sideOnly) {
      const [allCounts, playlistRows] = await Promise.all([getLibraryCounts(), listPlaylists()]);
      setCounts(allCounts);
      setPlaylists(playlistRows);
      setLibraryCount(allCounts.all);
      await runSearch(query);
    }
    await refreshSidePanel();
    if (opts?.selectId) {
      const { getSong } = await import('./lib/sqlite');
      const song = await getSong(opts.selectId);
      if (song) void selectSong(song);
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
          setSoundFont(saved.data);
          setSoundFontName(saved.name);
        }
      } catch (e) {
        setNotice(e instanceof Error ? e.message : 'เปิดฐานข้อมูลไม่สำเร็จ');
      } finally {
        setBooting(false);
      }
    })();
  }, []);

  // Typing in search: only query search hits — do not recount library or rebuild recommendations.
  useEffect(() => {
    if (booting) return;
    if (!query.trim()) {
      setSongs([]);
      setSongTotal(0);
      return;
    }
    const t = window.setTimeout(() => { void runSearch(query); }, 160);
    return () => window.clearTimeout(t);
  }, [query]);

  // Record resolved searches only after the user settles on an exact local match.
  useEffect(() => {
    const term = query.trim().toLowerCase();
    if (countedSearch.current !== term) countedSearch.current = '';
    if (!term || countedSearch.current) return;
    const exact = songs.find(t=>t.title.trim().toLowerCase()===term);
    const match = exact ?? songs.find(t=>t.artist.trim().toLowerCase()===term);
    if (!match) return;
    const timer = window.setTimeout(() => {
      noteDiscovery(match,exact ? 'title' : 'artist');
      countedSearch.current = term;
    }, 850);
    return () => window.clearTimeout(timer);
  }, [query,songs]);

  useEffect(() => {
    if (booting || viewRef.current.kind !== 'all' || hasSearch) return;
    const timer = window.setTimeout(() => void refreshRecommendations(), 120);
    return () => window.clearTimeout(timer);
  }, [selectedId,queue.length,hasSearch]);

  // View / playlist browse: only refresh the side list — skip recounting 100k+ songs.
  useEffect(() => {
    if (booting) return;
    void refreshLibrary({ sideOnly: true });
  }, [view, playlistBrowse]);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const t = player.currentTime;
      const { a, b, repeat: repeatOn } = loopRef.current;
      if (a != null && b != null && b > a && t >= b) {
        // A–B loop: jump back to A.
        player.seek(a);
        setPosition(a);
        raf = window.requestAnimationFrame(tick);
        return;
      }
      if (t >= (duration || Infinity) - 0.05) {
        if (repeatOn && duration > 0) {
          player.seek(0);
          player.play();
          setPosition(0);
          raf = window.requestAnimationFrame(tick);
          return;
        }
        setPlaying(false);
        setPosition(duration);
        playNextInQueueRef.current();
        return;
      }
      setPosition(t);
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
      if (importingRef.current || document.querySelector('dialog[open], [aria-modal="true"]')) return;
      if (e.code === 'KeyK' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        setNavOpen(true);
        if (window.innerWidth <= 900) setMobileTab('search');
        if (searchInput.current) searchInput.current.focus();
        else window.setTimeout(() => searchInput.current?.focus(), 0);
        return;
      }
      if (e.code !== 'Space') return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag && ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(tag)) return;
      e.preventDefault();
      toggleRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Audio unlock must not trigger file access, especially for unrelated roots.
  useEffect(() => {
    const onGesture = () => { void player.unlock(); };
    window.addEventListener('pointerdown', onGesture, true);
    window.addEventListener('touchend', onGesture, true);
    window.addEventListener('keydown', onGesture, true);
    return () => {
      window.removeEventListener('pointerdown', onGesture, true);
      window.removeEventListener('touchend', onGesture, true);
      window.removeEventListener('keydown', onGesture, true);
    };
  }, []);

  async function persistSoundFont(file: File) {
    const data = await file.arrayBuffer();
    await saveSoundFont(file.name, data);
    setSoundFont(data);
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

  function chooseSessionFolder(song: SongRecord | null) {
    setMenu(null);
    folderTarget.current = song;
    const input = folderInput.current;
    if (!input || !canPickFiles) return;
    input.webkitdirectory = true;
    openFilePicker(input);
  }

  async function startAddFolder(session?: SessionFolder) {
    if (importingRef.current) return;
    if (!session && !supportsDirectoryPicker()) {
      if (canPickFiles) return chooseSessionFolder(null);
      setNotice('เบราว์เซอร์นี้ไม่รองรับการเลือกโฟลเดอร์ โปรดใช้ Chrome หรือ Edge');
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
        session,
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
      // A re-scan keeps song IDs. Refresh queued snapshots without replacing
      // the live MIDI or creating another entry for the same file.
      if (result.updated) {
        const ids = [...new Set(queueRef.current.filter(e=>e.song.rootId===result.root.id).map(e=>e.song.id))];
        const latest = new Map<string,SongRecord>();
        for (let i=0;i<ids.length;i+=128) {
          for (const song of await recommendationSongs(ids.slice(i,i+128))) latest.set(song.id,song);
        }
        setQueue(rows=>rows.map(e=>latest.has(e.song.id) ? {...e,song:latest.get(e.song.id)!} : e));
      }
      await refreshLibrary();
      if (session) {
        setNotice(`เพิ่ม ${result.added} เพลง · หลังโหลดหน้าใหม่ให้เลือกโฟลเดอร์เดิมเมื่อเปิดเพลง`);
      } else if (result.added > 0 || result.updated > 0) {
        setNotice(`เพิ่มจากโฟลเดอร์ “${result.root.name}” · สแกน ${result.scanned} · ใหม่ ${result.added} · อัปเดต ${result.updated}`);
      } else {
        setNotice(`โฟลเดอร์ “${result.root.name}” · สแกน ${result.scanned} · ไม่มีไฟล์ใหม่ (ข้ามซ้ำ)`);
      }
    } catch (err) {
      if ((err as Error)?.message === 'cancelled') return;
      setNotice(err instanceof Error ? err.message : 'นำเข้าโฟลเดอร์ไม่สำเร็จ');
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

  /**
   * Fill titles for songs imported as filenames only.
   * quiet: run after a fast import without blocking the whole UI behind the overlay.
   */
  async function startEnrichTitles(opts?: { quiet?: boolean }) {
    if (importingRef.current && !opts?.quiet) return;
    // Quiet enrich can overlap UI use; still bail if a blocking import is mid-flight.
    if (importingRef.current && opts?.quiet) {
      // Wait until the import overlay clears, then continue.
      await new Promise<void>((resolve) => {
        const t = window.setInterval(() => {
          if (!importingRef.current) { window.clearInterval(t); resolve(); }
        }, 80);
      });
    }
    if (importingRef.current) return;
    cancelSignal.current = { cancelled: false };
    importingRef.current = true;
    const runId = ++importRunRef.current;
    const quiet = Boolean(opts?.quiet);
    setMenu(null);
    if (!quiet) {
      setImporting(true);
      setImportProgress({ done: 0, total: 1, name: 'กำลังอ่านชื่อเพลงจากไฟล์…', scanning: true });
    }
    let total = 0;
    try {
      for (;;) {
        if (cancelSignal.current.cancelled || runId !== importRunRef.current) break;
        const n = await enrichPendingTitles({
          signal: cancelSignal.current,
          limit: quiet ? 24 : 40,
          onProgress: (p) => {
            if (runId !== importRunRef.current) return;
            if (!quiet) {
              setImportProgress({
                done: total + p.done,
                total: Math.max(total + 40, 1),
                name: `อ่านชื่อเพลง · ${p.name}`,
                scanning: true
              });
            } else if (p.done % 6 === 0) {
              setNotice(`กำลังอ่านชื่อเพลง… ${total + p.done}`);
            }
          }
        });
        total += n;
        if (n === 0) break;
        await refreshLibrary();
      }
      if (total) setNotice(`อัปเดตชื่อเพลงแล้ว ${total} รายการ`);
      else if (!quiet) setNotice('ไม่มีรายการที่ต้องอ่านชื่อเพิ่ม');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'อ่านชื่อเพลงไม่สำเร็จ');
    } finally {
      if (runId === importRunRef.current) {
        importingRef.current = false;
        if (!quiet) {
          setImporting(false);
          setImportProgress(null);
        }
      }
    }
  }

  async function connectSelected(song: SongRecord) {
    if (connecting || !access || access.id !== song.id) return;
    setConnecting(true);
    try {
      const ok = access.prompt ? await reconnectRoot(song.rootId) :
        await repickRoot(song.rootId, access.kind, song.relativePath);
      if (selectedIdRef.current !== song.id) return;
      if (ok) await selectSong(song);
      else if (access.prompt) setAccess({ ...access, prompt: false, denied: true });
    } catch {
      if (selectedIdRef.current === song.id) {
        setAccess({ ...access, prompt: false });
        setNotice('เชื่อมต่อไม่สำเร็จ กรุณาเลือกตำแหน่งเดิม');
      }
    } finally { setConnecting(false); }
  }

  async function selectSong(song: SongRecord) {
    setAccess(null);
    player.clear();
    setLoaded(false);
    setPlaying(false);
    setPosition(0);
    // Restore per-song playback prefs (mixer lives in tracks/groups tables).
    setKeyShift(song.keyShift ?? 0);
    setTempo(song.tempoPercent ?? 100);
    setCapo(song.capo ?? 0);
    setLoopA(null);
    setLoopB(null);
    if (window.innerWidth <= 900) setNavOpen(false);
    setChordPreview(null);
    setBoxSymbol('');
    selectedIdRef.current = song.id;
    setSelectedId(song.id);
    setActiveSong(song);
    midiSessionRef.current = null;
    setTracks([]);
    setChords([]);
    setGroups([]);

    try {
      const file = await resolveSongFile(song.rootId, song.relativePath);
      if (selectedIdRef.current !== song.id) return;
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
      const withPrefs = {
        ...merged,
        keyShift: song.keyShift ?? 0,
        tempoPercent: song.tempoPercent ?? 100,
        capo: song.capo ?? 0,
        favorite: song.favorite,
        lastPlayedAt: song.lastPlayedAt
      };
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
      // Ensure melody channel (ช่อง 9) starts muted — covers songs saved before this default.
      if (trackRows.some((t) => isMelodyGuideTrack(t) && !t.muted)) {
        trackRows = trackRows.map((t) => (isMelodyGuideTrack(t) ? { ...t, muted: true } : t));
        await replaceTracks(song.id, trackRows);
      }
      if (selectedIdRef.current !== song.id) return;
      setTracks(trackRows);
      setGroups(groupRows);
      setChords(chordRows);

      if (needsChordAnalysis(chordRows) && decoded.midiBuffer) {
        void ensureChordsForSong(song.id, decoded.midiBuffer);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : '';
      if (selectedIdRef.current !== song.id) return;
      if (isAccessError(e)) {
        const kind = await rootKind(song.rootId);
        if (selectedIdRef.current !== song.id) return;
        if (!kind) { setNotice('ไม่พบตำแหน่งเพลงในคลัง'); return; }
        setSongbookOpen(false);
        setNotice('');
        setAccess({id: song.id, kind, prompt: msg === 'READ_PROMPT', denied: msg === 'READ_DENIED'});
      } else if (msg.startsWith('MISSING_PATH:')) {
        const path = msg.slice('MISSING_PATH:'.length);
        setNotice(`ไม่พบเพลงนี้ในโฟลเดอร์ที่ตั้งค่าไว้ · ${song.fileName}${path && path !== song.fileName ? ` (${path})` : ''} — ตรวจโครงสร้างโฟลเดอร์ย่อยหรือกด “เปลี่ยนตำแหน่งโฟลเดอร์ EMK”`);
      } else {
        setNotice(msg || 'เปิดไฟล์จากโฟลเดอร์ไม่สำเร็จ');
      }
    }
  }

  async function savePlaybackPrefs(patch: { keyShift?: number; tempoPercent?: number; capo?: number }) {
    if (!selectedIdRef.current) return;
    const id = selectedIdRef.current;
    await updateSong(id, patch);
    setActiveSong((s) => (s && s.id === id ? { ...s, ...patch } : s));
    setSongs((rows) => rows.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  }

  function confirmChordReplacement() {
    return window.confirm('เพลงนี้มีคอร์ดที่แก้เองหรือนำเข้าไว้ ต้องการแทนที่คอร์ดทั้งหมดของเพลงนี้หรือไม่?');
  }

  async function ensureChordsForSong(songId: string, midiBuffer: ArrayBuffer, requested = false, detailed = false) {
    setAnalyzingChords(true);
    try {
      const generated = analyzeChords(midiBuffer, songId, detailed ? 'detailed' : 'songbook');
      if (!generated.length) {
        setNotice('วิเคราะห์คอร์ดไม่ได้ ยังเก็บคอร์ดเดิมไว้');
        return;
      }
      if (requested) {
        if (selectedIdRef.current === songId) setChordPreview({ songId, generated, detailed });
        return;
      }
      // A version upgrade can include songs with both edits and stale automatic cues.
      const isCurrent = () => selectedIdRef.current === songId;
      const saved = await saveChordAnalysis(songId, generated, 'keep', isCurrent, () => false, needsChordAnalysis);
      if (!saved || !isCurrent()) return;
      const updated = await listChords(songId);
      if (isCurrent()) setChords(updated);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : 'วิเคราะห์คอร์ดไม่สำเร็จ');
    } finally {
      setAnalyzingChords(false);
    }
  }

  async function applyChordPreview(mode: AnalysisMode) {
    if (!chordPreview || activeSong?.id !== chordPreview.songId) return;
    const { songId, generated } = chordPreview;
    const isCurrent = () => selectedIdRef.current === songId;
    setChordPreview(null);
    setAnalyzingChords(true);
    try {
      const saved = await saveChordAnalysis(songId, generated, mode, isCurrent, ({ total, manual, imported }) =>
        window.confirm(`ยืนยันแทนที่คอร์ดทั้งหมดของเพลง “${activeSong.title}” หรือไม่?\n\nคอร์ดเดิม ${total} ตัว รวมถึงที่แก้เอง ${manual} ตัว และนำเข้า ${imported} ตัว จะถูกแทนที่ด้วยคอร์ดอัตโนมัติ ${generated.length} ตัว\nการแทนที่นี้ย้อนกลับไม่ได้`)
      );
      if (!saved) return;
      const updated = await listChords(songId);
      if (!isCurrent()) return;
      setChords(updated);
      setShowChordForm(false);
      setEditingChord(null);
      setChordInput('');
      setNotice(mode === 'keep' ? 'อัปเดตคอร์ดอัตโนมัติแล้ว เก็บคอร์ดที่แก้เองและนำเข้าไว้ครบ' : 'แทนที่คอร์ดทั้งหมดของเพลงนี้แล้ว');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'บันทึกคอร์ดไม่สำเร็จ');
    } finally {
      setAnalyzingChords(false);
    }
  }

  function sessionMidi(): ArrayBuffer | null {
    const s = midiSessionRef.current;
    return s && s.songId === selectedIdRef.current ? s.buffer : null;
  }

  async function startPlayback(at = position) {
    const midi = sessionMidi();
    if (!midi || !activeSong) { setNotice('ยังโหลดไฟล์เพลงไม่ได้'); return; }
    if (!soundFont) { setNotice('เลือก SoundFont (.sf2 / .sf3) ก่อน แล้วกดเล่นอีกครั้ง'); openFilePicker(sfRef.current); return; }
    try {
      const routed = routeMidi(midi.slice(0), keyShift, drumTrackIndexes(activeTracks));
      routingRef.current = { songId: activeSong.id, trackChannels: routed.trackChannels };
      const started = await player.loadAndPlay(routed.bytes, soundFont, routed.channelCount, routed.drumChannels, at);
      if (started === false || selectedIdRef.current !== activeSong.id) return;
      if (routed.sharedTracks.length) setNotice(`${routed.sharedTracks.length} แทร็กยังต้องใช้ช่องเสียงร่วมกัน เพราะช่องว่างไม่พอ`);
      player.setTempo(tempo);
      await applyMixerRouting(activeSong.id);
      setLoaded(true);
      setPlaying(true);
      void markPlayed(activeSong.id);
    } catch (e) { setNotice(e instanceof Error ? e.message : 'เริ่มเล่นเพลงไม่สำเร็จ'); }
  }
  /** Remember when a song was last played (feeds the "เล่นล่าสุด" list). */
  async function markPlayed(id: string) {
    const now = Date.now();
    await updateSong(id, { lastPlayedAt: now });
    setActiveSong((s) => (s && s.id === id ? { ...s, lastPlayedAt: now } : s));
    setSongs((rows) => rows.map((s) => (s.id === id ? { ...s, lastPlayedAt: now } : s)));
    setQueue((rows) => rows.map((e) => (e.song.id === id ? { ...e, song: { ...e.song, lastPlayedAt: now } } : e)));
    setSideList((rows) => rows.map((s) => (s.id === id ? { ...s, lastPlayedAt: now } : s)));
    const seed = activeSong?.id === id ? { ...activeSong, lastPlayedAt: now } : await (await import('./lib/sqlite')).getSong(id);
    if (seed) noteSongPlayed(seed);
    if (viewRef.current.kind === 'all') void refreshRecommendations();
  }
  function playSong() {
    if (playing || !activeSong) return;
    void player.unlock();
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
  function seekPlayAtTick(tick: number) {
    if (!activeSong) return;
    const sec = ticksToSeconds(tick, songPpq, activeSong.tempoMap, activeSong.tempo);
    setPosition(sec);
    if (loaded && player.isLoaded) {
      player.seek(sec);
      player.play();
      setPlaying(true);
    } else {
      void startPlayback(sec);
    }
  }
  function toggleSongbookMute() {
    const next = !songbookMuted;
    setSongbookMuted(next);
    player.setMasterMute(next);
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
        const started = await player.loadAndPlay(routed.bytes, soundFont, routed.channelCount, routed.drumChannels, at, was);
        if (started === false || selectedIdRef.current !== activeSong.id) return;
        player.setTempo(tempo);
        await applyMixerRouting(activeSong.id);
        if (!was) setPlaying(false);
      } catch (e) { setNotice(e instanceof Error ? e.message : 'เปลี่ยนคีย์ไม่สำเร็จ'); }
    }
  }

  function changeTempo(delta: number) {
    const next = Math.max(50, Math.min(150, tempo + delta));
    if (next === tempo) return;
    setTempo(next);
    void savePlaybackPrefs({ tempoPercent: next });
  }

  function changeCapo(delta: number) {
    const next = Math.max(0, Math.min(11, capo + delta));
    if (next === capo) return;
    setCapo(next);
    void savePlaybackPrefs({ capo: next });
  }

  /** A–B loop: 1st press sets A, 2nd sets B, 3rd clears. */
  function cycleLoop() {
    if (loopA == null) {
      setLoopA(position);
      setLoopB(null);
    } else if (loopB == null) {
      if (position > loopA + 0.5) setLoopB(position);
      else setNotice('เลื่อนไปหลังจุด A แล้วกดอีกครั้งเพื่อตั้งจุด B');
    } else {
      setLoopA(null);
      setLoopB(null);
    }
  }

  /** Jump to the previous / next lyric line. */
  function jumpLine(dir: -1 | 1) {
    if (!activeSong || !lineStarts.length) return;
    let target: number | undefined;
    if (dir < 0) {
      const margin = songPpq / 2;
      for (let i = lineStarts.length - 1; i >= 0; i--) {
        if (lineStarts[i] < songTick - margin) { target = lineStarts[i]; break; }
      }
      if (target === undefined) target = 0;
    } else {
      target = lineStarts.find((t) => t > songTick + 1);
    }
    if (target === undefined) return;
    seekTo(ticksToSeconds(target, songPpq, activeSong.tempoMap, activeSong.tempo));
  }

  // Only the explicit Play control may start a recommendation after decoding.
  const [requestedPlay, setRequestedPlay] = useState<string | null>(null);
  useEffect(() => {
    if (!requestedPlay) return;
    setRequestedPlay(null);
    if (requestedPlay === selectedId && sessionMidi()) playSong();
  }, [requestedPlay]);

  function enqueue(song: SongRecord, openNow = false, play = false) {
    if (query.trim() && !countedSearch.current) noteDiscovery(song,'title');
    noteDiscovery(song,'choice');
    const entryId = uid();
    const prev = queueRef.current;
    const last = prev[prev.length - 1];
    if (last) recordPlayPair(last.song.id, song.id, 1);
    const next = [...prev, { entryId, song }];
    queueRef.current = next;
    setQueue(next);
    setNotice(`ใส่คิวแล้ว: ${song.title}`);
    if (query.trim()) setQuery('');
    // First song (or nothing loaded yet) → show it on the play stage immediately.
    const shouldOpen = openNow || prev.length === 0 || !playingEntryIdRef.current;
    if (shouldOpen) {
      setPlayingEntryId(entryId);
      playingEntryIdRef.current = entryId;
      setMobileTab('play');
      if (play) void player.unlock();
      void selectSong(song).then(() => {
        if (play && selectedIdRef.current === song.id && sessionMidi()) setRequestedPlay(song.id);
      });
    }
    if (viewRef.current.kind === 'all') void refreshRecommendations();
  }

  async function enqueuePlaylist(pl: Playlist) {
    const songs = await searchSongs('', 0, Math.max(pl.count || 0, 500), { kind: 'playlist', id: pl.id });
    if (!songs.length) {
      setNotice(`เพลย์ลิสต์ “${pl.name}” ยังว่าง`);
      return;
    }
    const prev = queueRef.current;
    const entries = songs.map((song) => ({ entryId: uid(), song }));
    for (let i = 0; i < entries.length; i++) {
      const from = i === 0 ? prev[prev.length - 1]?.song.id : entries[i - 1].song.id;
      recordPlayPair(from, entries[i].song.id, 1);
    }
    const next = [...prev, ...entries];
    queueRef.current = next;
    setQueue(next);
    setNotice(`ใส่คิวทั้งเพลย์ลิสต์แล้ว: ${pl.name} (${songs.length} เพลง)`);
    const shouldOpen = prev.length === 0 || !playingEntryIdRef.current;
    if (shouldOpen) {
      const first = entries[0];
      setPlayingEntryId(first.entryId);
      playingEntryIdRef.current = first.entryId;
      setMobileTab('play');
      void selectSong(first.song);
    }
    if (viewRef.current.kind === 'all') void refreshRecommendations();
  }

  function librarySongRow(song: SongRecord, key: string, opts?: { cover?: boolean; className?: string; reason?: string }) {
    const recommended = !!opts?.reason;
    if (recommended && (selectedId === song.id || queue.some(e => e.song.id === song.id))) return null;
    return (
      <li key={key} className={`side-song lib-song${opts?.cover ? ' has-cover' : ''}${opts?.className ? ` ${opts.className}` : ''}`}>
        {opts?.cover && <span className="song-cover sm" aria-hidden="true"><Music2 size={15} /></span>}
        <div className="rec-song-body">
          <button type="button" className="rec-hit" onClick={() => enqueue(song,recommended)}
            title={(recommended ? 'เปิดเพลง ' : 'ใส่คิว ') + song.title}>
            {opts?.reason && <small className="rec-reason">{opts.reason}</small>}
            <b>{song.title}</b>
          </button>
          <div className="rec-sub">
            <button type="button" className="rec-artist" onClick={() => enqueue(song)} title={`ใส่คิว: ${song.title}`}>
              {song.artist || song.fileName}
            </button>
            <span className="rec-actions">
              {recommended && <button type="button" className="rec-play" aria-label={'เล่น '+song.title}
                onClick={()=>enqueue(song,true,true)}><Play size={16}/></button>}
              <button type="button" className="queue-text-btn" onClick={() => enqueue(song)} title={`ใส่คิว: ${song.title}`}>
                คิว
              </button>
              <button
                type="button"
                className={`heart${song.favorite ? ' on' : ''}`}
                aria-label={song.favorite ? `เอา ${song.title} ออกจากรายการโปรด` : `เพิ่ม ${song.title} ในรายการโปรด`}
                aria-pressed={Boolean(song.favorite)}
                onClick={() => void toggleFavorite(song)}
              >
                <Heart size={14} fill={song.favorite ? 'currentColor' : 'none'} />
              </button>
            </span>
          </div>
        </div>
        <button
          type="button"
          className="more"
          aria-label={`ตัวเลือกของ ${song.title}`}
          onClick={(e) => { e.stopPropagation(); toggleSongMenu(song.id, e.currentTarget); }}
        >
          <MoreHorizontal size={15} />
        </button>
      </li>
    );
  }
  function playQueueEntry(entry: QueueEntry) {
    setPlayingEntryId(entry.entryId);
    setMobileTab('play');
    void selectSong(entry.song);
  }
  function removeQueueEntry(entryId: string) {
    setQueue((rows) => rows.filter((e) => e.entryId !== entryId));
    if (playingEntryId === entryId) setPlayingEntryId(null);
  }
  function clearQueue() {
    setQueue([]);
    setPlayingEntryId(null);
  }
  function prevSong() {
    // First press restarts; near the start, go to the previous queue entry.
    if (position > 3) { seekTo(0); return; }
    if (queueIndex > 0) playQueueEntry(queue[queueIndex - 1]);
    else seekTo(0);
  }
  function nextSong() {
    if (queueIndex >= 0 && queueIndex < queue.length - 1) playQueueEntry(queue[queueIndex + 1]);
    else if (queueIndex < 0 && queue.length) playQueueEntry(queue[0]);
  }
  /** Song finished: drop it from the queue, load the next one, wait for the user to press play. */
  playNextInQueueRef.current = () => {
    const q = queueRef.current;
    const curId = playingEntryIdRef.current;
    const idx = q.findIndex((e) => e.entryId === curId);
    const finished = idx >= 0 ? q[idx] : null;
    const nextEntry = idx >= 0 ? q[idx + 1] : q[0];
    const remaining = finished ? q.filter((e) => e.entryId !== finished.entryId) : q;
    setQueue(remaining);
    queueRef.current = remaining;
    player.clear();
    setPlaying(false);
    setLoaded(false);
    setPosition(0);
    if (nextEntry) {
      setPlayingEntryId(nextEntry.entryId);
      playingEntryIdRef.current = nextEntry.entryId;
      void selectSong(nextEntry.song);
      setNotice(`พร้อมเล่น: ${nextEntry.song.title} — กดเล่นเมื่อพร้อม`);
      setMobileTab('play');
    } else {
      // Queue empty — return to the idle player stage ("ไม่มีเพลงในคิว").
      setPlayingEntryId(null);
      playingEntryIdRef.current = null;
      setSelectedId(null);
      setActiveSong(null);
      setTracks([]);
      setGroups([]);
      setChords([]);
      midiSessionRef.current = null;
      routingRef.current = null;
      setMobileTab('play');
    }
  };

  function toggleLiveMute(key: LiveMuteKey) {
    const next = { ...liveMuteRef.current, [key]: !liveMuteRef.current[key] };
    liveMuteRef.current = next;
    setLiveMute(next);
    try { localStorage.setItem(LIVE_MUTE_KEY, JSON.stringify(next)); } catch { /* ignore */ }
    if (activeSong) void applyMixerRouting(activeSong.id);
  }

  async function setGuideMuted(muted: boolean) {
    if (!activeSong) return;
    await Promise.all(activeTracks.filter(isMelodyGuideTrack).map(t => putTrack({ ...t, muted })));
    if (selectedIdRef.current === activeSong.id) await applyMixerRouting(activeSong.id);
  }

  function goMobileTab(tab: MobileTab) {
    setMobileTab(tab);
    if (tab === 'search') setNavOpen(true);
    if (tab === 'mixer') { setNavOpen(false); setMixerOpen(true); }
    if (tab === 'play') setNavOpen(false);
  }

  async function toggleFavorite(song: SongRecord) {
    const favorite = !song.favorite;
    await updateSong(song.id, { favorite });
    const patch = (s: SongRecord) => (s.id === song.id ? { ...s, favorite } : s);
    setSongs((rows) => rows.map(patch));
    setSideList((rows) => (viewRef.current.kind === 'favorites' && !favorite
      ? rows.filter((s) => s.id !== song.id)
      : rows.map(patch)));
    setRecsUpNext((rows) => rows.map(patch));
    setRecsForYou((rows) => rows.map(patch));
    setRecsFresh((rows) => rows.map(patch));
    if (viewRef.current.kind === 'all') void refreshRecommendations();
    setQueue((rows) => rows.map((e) => (e.song.id === song.id ? { ...e, song: { ...e.song, favorite } } : e)));
    setActiveSong((s) => (s && s.id === song.id ? { ...s, favorite } : s));
    setCounts((c) => ({ ...c, favorites: Math.max(0, c.favorites + (favorite ? 1 : -1)) }));
  }

  async function openPlaylistPicker(song: SongRecord) {
    const ids = await playlistIdsForSong(song.id);
    setPlaylistPicker({ song, member: new Set(ids) });
  }
  async function togglePlaylistMember(pl: Playlist) {
    if (!playlistPicker) return;
    const has = playlistPicker.member.has(pl.id);
    await setSongInPlaylist(pl.id, playlistPicker.song.id, !has);
    const member = new Set(playlistPicker.member);
    if (has) member.delete(pl.id); else member.add(pl.id);
    setPlaylistPicker({ ...playlistPicker, member });
    await refreshLibrary();
  }
  async function submitPlaylistName() {
    if (!nameDialog) return;
    const name = nameDialog.value.trim();
    if (!name) return;
    if (nameDialog.mode === 'create') {
      const created = await createPlaylist(name);
      if (nameDialog.addSongId) await setSongInPlaylist(created.id, nameDialog.addSongId, true);
      setNotice(nameDialog.addSongId ? `สร้าง “${name}” และเพิ่มเพลงแล้ว` : `สร้างเพลย์ลิสต์ “${name}” แล้ว`);
    } else if (nameDialog.id) {
      await renamePlaylist(nameDialog.id, name);
    }
    setNameDialog(null);
    await refreshLibrary();
  }
  async function removePlaylist(pl: Playlist) {
    if (!window.confirm(`ลบเพลย์ลิสต์ “${pl.name}”?\nเพลงในคลังจะไม่ถูกลบ`)) return;
    await deletePlaylist(pl.id);
    if (playlistBrowse?.id === pl.id) setPlaylistBrowse(null);
    if (view.kind === 'playlist' && view.id === pl.id) setView({ kind: 'playlists' });
    else await refreshLibrary();
  }
  async function removeFromCurrentPlaylist(song: SongRecord) {
    const plId = playlistBrowse?.id ?? (view.kind === 'playlist' ? view.id : null);
    if (!plId) return;
    await setSongInPlaylist(plId, song.id, false);
    await refreshLibrary();
  }

  async function saveChord() {
    if (!activeSong || !chordInput.trim()) return;
    // Store in song key; UI shows transposed by keyShift (minus capo) so convert back on save.
    const symbol = transposeChord(chordInput.trim(), -chordShift);
    const row: ChordRecord = { id: editingChord ?? uid(), songId: activeSong.id, tick: Math.max(0, Number(chordTick) || 0), symbol, source: 'manual' };
    await putChord(row);
    setChords(await listChords(activeSong.id));
    setChordInput(''); setEditingChord(null); setShowChordForm(false);
  }
  async function deleteChordRow(id: string) {
    await dbDeleteChord(id);
    if (selectedId) setChords(await listChords(selectedId));
  }
  async function exportBackup() {
    setMenu(null);
    try {
      setNotice('กำลังสร้างไฟล์สำรอง…');
      const ok = await exportStudioBackup();
      setNotice(ok ? 'ส่งออกการตั้งค่าคลังแล้ว' : 'ยกเลิกการส่งออก');
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'ส่งออกไม่สำเร็จ');
    }
  }
  async function importBackup() {
    setMenu(null);
    try {
      setNotice('เลือกไฟล์สำรอง…');
      const result = await importStudioBackup({
        onRootPrompt: (root, i, total) => {
          setNotice(`เลือกโฟลเดอร์ EMK สำหรับ “${root.name}” (${i + 1}/${total})`);
        }
      });
      setTheme(result.theme);
      applyTheme(result.theme);
      setLiveMute(loadLiveMute());
      liveMuteRef.current = loadLiveMute();
      await refreshLibrary();
      const fail = result.rootsFailed.length
        ? ` · ยังไม่ผูก: ${result.rootsFailed.slice(0, 3).join(', ')}`
        : '';
      setNotice(`กู้คืนแล้ว · อัปเดตโฟลเดอร์ ${result.rootsRebound} ชุด${fail}`);
    } catch (err) {
      if ((err as Error)?.message === 'cancelled') return;
      setNotice(err instanceof Error ? err.message : 'นำเข้าไม่สำเร็จ');
    }
  }
  /** Same EMK tree moved elsewhere — re-grant the folder handle without rescanning songs. */
  async function rebindFolders() {
    setMenu(null);
    try {
      const result = await rebindLibraryFolders({
        onRootPrompt: (root, i, total) => {
          setNotice(`เลือกโฟลเดอร์ EMK ชุดเดิมสำหรับ “${root.name}” (${i + 1}/${total})`);
        }
      });
      const fail = result.rootsFailed.length
        ? ` · ข้าม: ${result.rootsFailed.slice(0, 3).join(', ')}`
        : '';
      if (result.rootsRebound && activeSong && access?.id === activeSong.id && selectedIdRef.current === activeSong.id) {
        await selectSong(activeSong);
      }
      setNotice(`อัปเดตตำแหน่งโฟลเดอร์แล้ว ${result.rootsRebound} ชุด${fail}`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'เปลี่ยนตำแหน่งโฟลเดอร์ไม่สำเร็จ');
    }
  }
  async function importChords(file: File) {
    if (!activeSong) return;
    try {
      const normalized = parseChordImport(await file.text(), file.name.toLowerCase().endsWith('.json'), activeSong);
      if (selectedIdRef.current !== activeSong.id) return;
      const saved = await replaceChords(activeSong.id, normalized, confirmChordReplacement);
      if (!saved || selectedIdRef.current !== activeSong.id) return;
      setChords(normalized);
      setNotice(`นำเข้าคอร์ด ${normalized.length} ตัวแล้ว`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'นำเข้าคอร์ดไม่สำเร็จ');
    }
  }
  function openChordForm(chord?: ChordRecord) {
    setChordsOpen(true);
    setShowChordForm(true);
    setEditingChord(chord?.id ?? null);
    setChordInput(chord ? transposeChord(chord.symbol, chordShift) : '');
    setChordTick(String(chord?.tick ?? Math.round(songTick)));
  }

  async function applyMixerRouting(songId: string) {
    const [trackRows, groupRows] = await Promise.all([listTracks(songId), listGroups(songId)]);
    if (selectedIdRef.current !== songId) return;
    const soloActive = trackRows.some((t) => t.solo) || groupRows.some((g) => g.solo);
    const routing = routingRef.current?.songId === songId ? routingRef.current.trackChannels : null;
    const channelGain = new Map<number, number>();
    const live = liveMuteRef.current;
    for (const track of trackRows) {
      const group = groupOf(track, groupRows);
      const bucket = liveBucket(track);
      const liveOff = bucket !== 'melody' && live[bucket];
      const audible = !liveOff && !track.muted && !group?.muted && (!soloActive || track.solo || Boolean(group?.solo));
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
    const reset = activeTracks.map((t) => ({
      ...t,
      muted: isMelodyGuideTrack(t),
      solo: false,
      volume: t.baseVolume ?? 100
    }));
    await replaceTracks(activeSong.id, reset);
    const fresh = buildGroups(activeSong.id, reset, []);
    await replaceGroups(activeSong.id, fresh);
    await applyMixerRouting(activeSong.id);
  }
  async function removeSong(song: SongRecord, mode: 'library' | 'file') {
    if (mode === 'library') {
      if (!window.confirm(`ลบชื่อ “${song.title}” ออกจากคลัง?\nไฟล์ .emk บนเครื่องจะยังอยู่`)) return;
    } else {
      if (!window.confirm(
        `ลบทั้งชื่อและไฟล์จริงของ “${song.title}”?\nจะลบไฟล์ ${song.fileName} ออกจากโฟลเดอร์ด้วย และกู้คืนไม่ได้จากแอปนี้`
      )) return;
    }
    if (song.id === selectedId) {
      stopSong();
      setSelectedId(null);
      setActiveSong(null);
      setPlayingEntryId(null);
      midiSessionRef.current = null;
    }
    setQueue((rows) => rows.filter((e) => e.song.id !== song.id));
    try {
      await removeSongFromLibrary(song.id, { deleteFile: mode === 'file' });
      await refreshLibrary();
      setNotice(mode === 'file'
        ? `ลบชื่อและไฟล์ “${song.title}” แล้ว`
        : `ลบ “${song.title}” ออกจากคลังแล้ว (ไฟล์ยังอยู่)`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'ลบไม่สำเร็จ');
      await refreshLibrary();
    }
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
    setSongs([]); setSongTotal(0); setLibraryCount(0); setQueue([]); setPlayingEntryId(null);
    setCounts({ all: 0, favorites: 0, recent: 0, playlisted: 0 });
    setPlaylists((rows) => rows.map((p) => ({ ...p, count: 0 })));
    setView({ kind: 'all' });
    setNotice(`ลบรายการในคลังแล้ว ${count} เพลง (ไฟล์ต้นฉบับในเครื่องไม่ถูกลบ)`);
  }

  async function saveSongEdit() {
    if (!editSong) return;
    await editSongDetails(editSong.id, { title: editTitle.trim() || editSong.title, artist: editArtist.trim(), key: editKey.trim() || '—' });
    const updated = { ...editSong, title: editTitle.trim() || editSong.title, artist: editArtist.trim(), key: editKey.trim() || '—', titleManual: true, artistManual: true, keyManual: true };
    setSongs((rows) => rows.map((s) => (s.id === updated.id ? updated : s)));
    setQueue((rows) => rows.map((e) => (e.song.id === updated.id ? { ...e, song: { ...e.song, ...updated } } : e)));
    if (activeSong?.id === updated.id) setActiveSong({ ...activeSong, title: updated.title, artist: updated.artist,
      key: updated.key, titleManual: true, artistManual: true, keyManual: true });
    setEditSong(null);
    setNotice('บันทึกรายละเอียดเพลงแล้ว');
  }

  const ungrouped = activeTracks.filter((t) => !groupOf(t, activeGroups));
  const soloAny = activeTracks.some((t) => t.solo) || activeGroups.some((g) => g.solo);
  const mixTouched = activeTracks.some((t) => t.muted || t.solo || t.volume !== (t.baseVolume ?? 100)) || activeGroups.some((g) => g.muted || g.solo || g.volume !== (g.baseVolume ?? 100));
  const sfMissing = !soundFont;
  const drumOrder = new Map(DRUM_CATEGORIES.map((c, i) => [c.id, i]));
  const membersOf = (g: GroupMix) => activeTracks
    .filter((t) => groupOf(t, activeGroups)?.id === g.id)
    .sort((a, b) => (drumOrder.get(a.drumCategory ?? '') ?? 99) - (drumOrder.get(b.drumCategory ?? '') ?? 99) || a.trackIndex - b.trackIndex);
  const bpm = activeSong?.tempo ? Math.round((activeSong.tempo * tempo) / 100) : 0;
  const signed = (n: number) => `${n > 0 ? '+' : ''}${n}`;
  const viewFilterLabel = hasSearch
    ? VIEW_TITLE.all
    : view.kind === 'playlist'
      ? (playlists.find((p) => p.id === view.id)?.name ?? 'เพลย์ลิสต์')
      : VIEW_TITLE[view.kind];
  const loopPct = (s: number) => `${duration ? Math.min(100, Math.max(0, (s / duration) * 100)) : 0}%`;
  const menuSong = menu && !menu.startsWith('pl:')
    ? (
      songs.find((s) => s.id === menu)
      ?? sideList.find((s) => s.id === menu)
      ?? queue.find((e) => e.song.id === menu)?.song
      ?? recsUpNext.find((s) => s.id === menu)
      ?? recsForYou.find((s) => s.id === menu)
      ?? recsFresh.find((s) => s.id === menu)
    )
    : undefined;
  const menuPlaylist = menu?.startsWith('pl:') ? playlists.find((p) => `pl:${p.id}` === menu) : undefined;

  const mixCard = (opts: {
    id: string; icon: ReactNode; name: string; sub?: string; item: TrackMix | GroupMix;
    onChange: (patch: { muted?: boolean; solo?: boolean; volume?: number }) => void; extra?: ReactNode;
  }) => {
    const { item, name, onChange } = opts;
    const shown = item.muted ? 0 : item.volume;
    return (
      <li key={opts.id} className={`mix-card${item.muted ? ' is-muted' : ''}${item.solo ? ' is-solo' : ''}`}>
        <div className="mix-card-top">
          <span className="mix-icon">{opts.icon}</span>
          <span className="mix-card-name"><b>{name}</b>{opts.sub && <small>{opts.sub}</small>}</span>
          <button className={`icon-toggle${item.muted ? ' on-mute' : ''}`} title={item.muted ? `เปิดเสียง ${name}` : `ปิดเสียง ${name}`} aria-pressed={item.muted} onClick={() => onChange({ muted: !item.muted })}>
            {item.muted ? <VolumeX size={17} /> : <Volume2 size={17} />}
          </button>
        </div>
        <div className="mix-card-slider">
          <input className="slider" type="range" min="0" max={MAX_VOLUME} aria-label={`ระดับเสียง ${name}`} value={shown}
            title={`ค่าในไฟล์ ${item.baseVolume ?? 100}`}
            style={{ '--fill': `${(shown / MAX_VOLUME) * 100}%` } as CSSProperties}
            onChange={(e) => onChange({ volume: Number(e.target.value), muted: false })} />
          <span className="level">{shown}</span>
        </div>
        <div className="mix-card-foot">
          <button className={`solo-toggle${item.solo ? ' on-solo' : ''}`} title={`ฟังเฉพาะ ${name}`} aria-pressed={item.solo} onClick={() => onChange({ solo: !item.solo })}>เดี่ยว</button>
          {opts.extra}
        </div>
      </li>
    );
  };

  const navItem = (kind: LibraryView['kind'], icon: ReactNode, label: string, count?: number) => (
    <button
      type="button"
      className={`nav-item${view.kind === kind ? ' active' : ''}`}
      onClick={() => {
        startTransition(() => {
          setPlaylistBrowse(null);
          setView({ kind } as LibraryView);
        });
      }}
      aria-current={view.kind === kind ? 'page' : undefined}
    >
      {icon}<span>{label}</span>{count !== undefined && <em>{count.toLocaleString('th-TH')}</em>}
    </button>
  );

  if (booting) {
    return <div className="app"><div className="welcome" style={{ margin: 'auto' }}><p className="muted">กำลังเปิดคลังเพลง…</p></div></div>;
  }

  return (
    <div className={`app mobile-${mobileTab}`}>
      <header className="topbar" {...(importing ? ({ inert: '' } as object) : {})}>
        <button className="icon-btn on-dark" aria-label={mobileTab === 'search' ? 'กลับไปเล่นเพลง' : 'ค้นหาเพลง'} aria-expanded={mobileTab === 'search' || navOpen} onClick={(e) => {
          e.stopPropagation();
          if (typeof window !== 'undefined' && window.matchMedia('(max-width: 900px)').matches) {
            goMobileTab(mobileTab === 'search' ? 'play' : 'search');
          } else {
            setNavOpen((v) => !v);
          }
        }}>
          <MenuIcon size={22} />
        </button>
        <div className="brand">
          <span className="brand-mark"><AudioLines size={20} /></span>
          <span className="brand-name">EMK Backing Track<br />Studio</span>
        </div>
        {activeSong && (
          <div className="now-head">
            <span className="divider" />
            <div className="now-text">
              <b title={activeSong.title}>{activeSong.title}</b>
              <small>ศิลปิน : {activeSong.artist || 'ไม่มีชื่อ'}</small>
            </div>
            <span className="badge">EMK</span>
          </div>
        )}
        <div className="topbar-spacer" />
        {activeSong && (
          <div className="stat-chips" aria-label="ค่าของเพลงตอนนี้">
            <div className="stat opt"><small>คีย์เดิม</small><b>{originalKey ?? '—'}</b></div>
            <div className="stat active"><small>คีย์ปัจจุบัน</small><b>{currentKey ?? (keyShift ? signed(keyShift) : '—')}</b></div>
            <div className="stat opt"><small>Tempo</small><b>{bpm ? `${bpm} BPM` : '—'}</b></div>
            <div className="stat"><small>ความเร็ว</small><b>{tempo}%</b></div>
          </div>
        )}
        <div className="menu-anchor">
          <button className={`icon-btn round-dark${sfMissing ? ' attention' : ''}`} aria-label="ตั้งค่า" aria-haspopup="menu" aria-expanded={menu === 'gear'} title={sfMissing ? 'ตั้งค่า · ยังไม่ได้เลือก SoundFont' : 'ตั้งค่า'} onClick={(e) => { e.stopPropagation(); setMenuPos(null); setMenu(menu === 'gear' ? null : 'gear'); }}>
            <Settings size={20} />
          </button>
          {menu === 'gear' && (
            <div className="popover right" role="menu" onClick={(e) => e.stopPropagation()}>
              <button type="button" role="menuitem" onClick={() => { setMenu(null); openFilePicker(sfRef.current); }}>
                <Disc3 size={16} /> {sfMissing ? 'เลือก SoundFont' : `SoundFont: ${soundFontName || 'เปลี่ยน'}`}
              </button>
              <button type="button" role="menuitem" onClick={() => { setMenu(null); void startAddFiles(); }}>
                <FileUp size={16} /> นำเข้าไฟล์ .emk
              </button>
              <button type="button" role="menuitem" onClick={() => { setMenu(null); void startAddFolder(); }}>
                <FolderOpen size={16} /> นำเข้าโฟลเดอร์
              </button>
              <button type="button" role="menuitem" onClick={() => { setMenu(null); void startImportPacks(); }}>
                <PackageOpen size={16} /> นำเข้า .emkpack
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const next = toggleTheme(theme);
                  setTheme(next);
                  setMenu(null);
                }}
              >
                {theme === 'light' ? <Moon size={16} /> : <Sun size={16} />}
                {theme === 'light' ? 'โหมดมืด' : 'โหมดสว่าง'}
              </button>
              <button type="button" role="menuitem" onClick={() => void exportBackup()}>
                <Download size={16} /> ส่งออกการตั้งค่าคลัง
              </button>
              <button type="button" role="menuitem" onClick={() => void importBackup()}>
                <Upload size={16} /> นำเข้าการตั้งค่าคลัง
              </button>
              {libraryCount > 0 && (
                <button type="button" role="menuitem" onClick={() => void rebindFolders()}>
                  <FolderOpen size={16} /> เปลี่ยนตำแหน่งโฟลเดอร์ EMK
                </button>
              )}
              {libraryCount > 0 && (
                <button type="button" role="menuitem" onClick={() => { void startEnrichTitles(); }}>
                  <Sparkles size={16} /> อ่านชื่อเพลงจากไฟล์
                </button>
              )}
              {libraryCount > 0 && (
                <button type="button" role="menuitem" className="danger" onClick={() => { setMenu(null); setClearConfirm(true); }}>
                  <Trash2 size={16} /> ล้างคลังเพลงทั้งหมด
                </button>
              )}
              <p>
                {sfMissing
                  ? 'ต้องเลือก SoundFont (.sf2 / .sf3) ก่อนจึงจะมีเสียง'
                  : !supportsDirectoryPicker() && canPickFiles ? 'เลือกโฟลเดอร์เพื่อใช้งานเฉพาะแท็บนี้'
                  : fsOk
                    ? 'นำเข้าโฟลเดอร์ = สแกนทั้งชุด · แพ็กแตก .emk ลง Imports'
                    : 'นำเข้าโฟลเดอร์ต้องใช้ Chrome หรือ Edge'}
              </p>
            </div>
          )}
        </div>
      </header>

      <div className={`shell${navOpen ? '' : ' nav-closed'}`} {...(importing ? ({ inert: '' } as object) : {})}>
        {navOpen && (
          <>
            <aside className="sidebar" aria-label="เมนูคลังเพลง">
              <div className="search-block">
                <label className="search">
                  <Search size={17} />
                  <input ref={searchInput} value={query} onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Escape') setQuery(''); }}
                    placeholder="ค้นหาเพลง ศิลปิน หรือรหัส" aria-label="ค้นหาเพลง" aria-keyshortcuts="Control+k Meta+k" />
                  {query && <button type="button" onClick={() => setQuery('')} aria-label="ล้างคำค้น"><X size={14} /></button>}
                </label>
                {hasSearch && (
                  <div className="search-results" role="listbox" aria-label="ผลการค้นหา">
                    <div className="search-results-head">
                      <span>{viewFilterLabel}</span>
                      <em>{songTotal > SEARCH_LIMIT ? `${SEARCH_LIMIT}+` : songTotal.toLocaleString('th-TH')} ผล · คลิกเพื่อใส่คิว</em>
                    </div>
                    {songs.length === 0 ? (
                      <p className="search-empty">ไม่พบเพลงที่ตรงกับ “{query.trim()}”</p>
                    ) : (
                      <ul className="side-songs search-hits">
                        {songs.map((song) => librarySongRow(song, song.id, { cover: true, className: 'search-hit' }))}
                      </ul>
                    )}
                    {songTotal > songs.length && (
                      <p className="search-more">แสดง {songs.length} รายการแรก — พิมพ์ให้เฉพาะเจาะจงขึ้น</p>
                    )}
                  </div>
                )}
              </div>
              <nav className="side-nav" aria-label="หมวดเพลง">
                {navItem('all', <Library size={19} />, 'คลังเพลง', counts.all)}
                {navItem('queue', <ListOrdered size={19} />, 'คิวเพลง', queue.length)}
                {navItem('playlists', <ListMusic size={19} />, 'เพลย์ลิสต์')}
                {navItem('recent', <Clock size={19} />, 'เล่นล่าสุด')}
                {navItem('favorites', <Star size={19} />, 'รายการโปรด', counts.favorites)}
              </nav>
              <div className="side-panel">
                <div className="side-head">
                  {view.kind === 'all' && <>
                    <span>เพลงที่คุณอาจชอบ</span>
                    <button type="button" className="link sm clear-history" onClick={() => {
                      if (!window.confirm('ล้างประวัติแนะนำเพลงในเบราว์เซอร์นี้? คลังเพลง รายการโปรด เพลย์ลิสต์ คอร์ด และรายการเล่นล่าสุดยังคงอยู่')) return;
                      try {
                        clearRecommendationHistory();
                        void refreshRecommendations();
                        setNotice('ล้างประวัติแนะนำแล้ว');
                      } catch { setNotice('เบราว์เซอร์ไม่อนุญาตให้ล้างประวัติ'); }
                    }}>ล้างประวัติแนะนำ</button>
                  </>}
                  {view.kind === 'queue' && (
                    <>
                      <span><ListOrdered size={16} /> คิวเพลง <em>{queue.length}</em></span>
                      {queue.length > 0 && <button type="button" className="link sm" onClick={clearQueue}><ListX size={14} /> ล้าง</button>}
                    </>
                  )}
                  {(view.kind === 'playlists' || view.kind === 'playlist') && (
                    <>
                      {playlistBrowse || view.kind === 'playlist' ? (
                        <button type="button" className="link sm back" onClick={() => {
                          if (view.kind === 'playlist') setView({ kind: 'playlists' });
                          setPlaylistBrowse(null);
                        }}><ArrowLeft size={15} /> กลับ</button>
                      ) : (
                        <span>เพลย์ลิสต์ของฉัน</span>
                      )}
                      {!playlistBrowse && view.kind !== 'playlist' && (
                        <button type="button" className="icon-btn sm" aria-label="สร้างเพลย์ลิสต์ใหม่" title="สร้างเพลย์ลิสต์ใหม่" onClick={() => setNameDialog({ mode: 'create', value: '' })}><Plus size={18} /></button>
                      )}
                      {(playlistBrowse || view.kind === 'playlist') && (
                        <span className="side-head-title">{playlistBrowse?.name ?? playlists.find((p) => view.kind === 'playlist' && p.id === view.id)?.name}</span>
                      )}
                    </>
                  )}
                  {view.kind === 'recent' && <span><Clock size={16} /> เล่นล่าสุด</span>}
                  {view.kind === 'favorites' && <span><Star size={16} /> รายการโปรด</span>}
                </div>

                <div className="side-panel-body">
                  {libraryCount === 0 && (view.kind === 'all' || view.kind === 'queue') ? (
                    <div className="side-empty">
                      <b>ยังไม่มีเพลง</b>
                      <p>ไปที่ตั้งค่า (ไอคอนเฟือง) → นำเข้าไฟล์ / โฟลเดอร์</p>
                    </div>
                  ) : view.kind === 'queue' ? (
                    queue.length === 0 ? (
                      <div className="side-empty">
                        <b>คิวยังว่าง</b>
                        <p>กดปุ่ม «คิว» ที่เพลง หรือค้นหาด้านบน — เพลงจะขึ้นหน้าเล่นให้อัตโนมัติ</p>
                      </div>
                    ) : (
                      <ul className="side-songs queue-list">
                        {queue.map((entry, i) => {
                          const song = entry.song;
                          const current = entry.entryId === playingEntryId;
                          return (
                            <li key={entry.entryId} className={`side-song${current ? ' selected' : ''}`}>
                              <span className="queue-num">{i + 1}</span>
                              <button type="button" className="side-song-main" onClick={() => playQueueEntry(entry)}>
                                <span className="song-text">
                                  <b>{song.title}</b>
                                  <span>{song.artist || song.fileName}</span>
                                </span>
                              </button>
                              <button type="button" className="mini" aria-label={`เอาออกจากคิว`} onClick={() => removeQueueEntry(entry.entryId)}><X size={13} /></button>
                            </li>
                          );
                        })}
                      </ul>
                    )
                  ) : view.kind === 'all' ? (
                    <div className="side-all">
                      {(recsUpNext.length > 0 || recsForYou.length > 0 || recsFresh.length > 0) ? (
                        <div className="side-recs side-recs-alone">
                          {([
                            ['น่าเล่นต่อจากเพลงนี้', recsUpNext],
                            ['โปรดและเลือกบ่อย', recsForYou],
                            ['ลองฟังจากคลัง', recsFresh]
                          ] as const).map(([title,items]) => items.length > 0 && (
                            <section key={title}>
                              <div className="side-recs-head">{title}</div>
                              <ul className="side-songs">
                                {items.map(song => librarySongRow(song, song.id, {reason:recReasons.get(song.id)}))}
                              </ul>
                            </section>
                          ))}
                        </div>
                      ) : (
                        <div className="side-empty">
                          <b>เริ่มจากค้นหาหรือนำเข้าเพลง</b>
                          <p>นำเข้าได้ที่ตั้งค่า (ไอคอนเฟือง) · คำแนะนำใช้เฉพาะข้อมูลในเครื่อง</p>
                        </div>
                      )}
                    </div>
                  ) : (view.kind === 'playlists' || view.kind === 'playlist') && !playlistBrowse && view.kind !== 'playlist' ? (
                    <ul className="side-playlists">
                      {playlists.map((pl) => (
                        <li key={pl.id} className="side-pl">
                          <button type="button" className="side-pl-main" onClick={() => setPlaylistBrowse(pl)}>
                            <ListMusic size={18} />
                            <span>{pl.name}</span><em>({pl.count})</em>
                          </button>
                          <button type="button" className="more" aria-label={`ตัวเลือกของ ${pl.name}`} onClick={(e) => { e.stopPropagation(); toggleSongMenu(`pl:${pl.id}`, e.currentTarget); }}><MoreHorizontal size={16} /></button>
                        </li>
                      ))}
                      {playlists.length === 0 && <li className="side-hint">กด + เพื่อสร้างเพลย์ลิสต์</li>}
                    </ul>
                  ) : (
                    <ul className="side-songs">
                      {sideList.length === 0 ? (
                        <li className="side-hint">
                          {view.kind === 'recent' ? 'ยังไม่เคยเล่นเพลงไหน'
                            : view.kind === 'favorites' ? 'ยังไม่มีรายการโปรด'
                              : 'เพลย์ลิสต์นี้ยังว่าง'}
                        </li>
                      ) : sideList.map((song) => librarySongRow(song, song.id))}
                    </ul>
                  )}
                </div>
              </div>
            </aside>
          </>
        )}

        <main className="player">
          <section className="stage-card">
            <div className="stage-top">
              <ChordPreview cue={cue} select={selectShape} />
              <div className="stage-actions">
                <span className="stage-meta">
                  {activeSong
                    ? [
                        originalKey ? `คีย์ ${originalKey}` : '',
                        bpm ? `${bpm} BPM` : '',
                        fmt(duration),
                        analyzingChords ? 'กำลังวิเคราะห์คอร์ด…' : ''
                      ].filter(Boolean).join(' · ')
                    : ''}
                </span>
                {activeSong && (
                  <>
                    <SongbookOpenButton
                      disabled={!(lyricEvents.length || activeSong.lyricLines?.length || displayChords.length)}
                      onClick={() => setSongbookOpen(true)}
                    />
                    <button className={`heart lg${activeSong.favorite ? ' on' : ''}`} aria-label={activeSong.favorite ? 'เอาออกจากรายการโปรด' : 'เพิ่มในรายการโปรด'} aria-pressed={Boolean(activeSong.favorite)} onClick={() => void toggleFavorite(activeSong)}>
                      <Heart size={19} fill={activeSong.favorite ? 'currentColor' : 'none'} />
                    </button>
                  </>
                )}
              </div>
            </div>
            {activeSong && access && access.id === activeSong.id ? (
              <div className="root-access" role="status">
                <p>{access.denied ? 'ยังไม่ได้รับสิทธิ์อ่าน' : 'เชื่อมต่อเพื่ออ่านเพลงในเครื่อง'} · {activeSong.fileName}</p>
                {(access.prompt || (access.kind === 'directory' ? supportsDirectoryPicker() : supportsOpenFilePicker())) &&
                  <button type="button" className="btn primary" disabled={connecting} onClick={() => void connectSelected(activeSong)}>
                    {access.prompt ? 'อนุญาตให้อ่าน' : 'เลือก'}{access.kind === 'directory' ? 'โฟลเดอร์' : 'ไฟล์'}{!access.prompt && 'เดิม'}
                  </button>}
                {access.kind === 'directory' && canPickFiles &&
                  <button type="button" className="btn" disabled={connecting} onClick={() => chooseSessionFolder(activeSong)}>
                    เลือกโฟลเดอร์เฉพาะแท็บนี้
                  </button>}
                {!access.prompt && (access.kind === 'directory' ? !supportsDirectoryPicker() && !canPickFiles : !supportsOpenFilePicker()) &&
                  <p>เบราว์เซอร์นี้ไม่รองรับการเลือกตำแหน่งเดิม โปรดใช้ Chrome หรือ Edge</p>}
              </div>
            ) : <div className="stage">
              <button className="stage-nav" aria-label="บรรทัดก่อนหน้า" title="ไปบรรทัดเนื้อร้องก่อนหน้า" disabled={!lineStarts.length} onClick={() => jumpLine(-1)}><ChevronLeft size={26} /></button>
              <div className="stage-lyrics">
                {sfMissing ? (
                  <div className="stage-empty stage-empty-cta">
                    <p>ยังไม่ได้เลือก SoundFont</p>
                    <p className="muted">เลือกไฟล์ .sf2 / .sf3 ก่อน จึงจะมีเสียงตอนเล่น</p>
                    <button type="button" className="btn primary" onClick={() => openFilePicker(sfRef.current)}><Disc3 size={16} /> เลือก SoundFont</button>
                  </div>
                ) : !activeSong ? (
                  <div className="stage-empty">ไม่มีเพลงในคิว</div>
                ) : lyricEvents.length || activeSong.lyricLines?.length || displayChords.length ? (
                  <KaraokeStage cue={cue} diagramOpen={!!box && !songbookOpen} events={lyricEvents} chords={displayChords} tick={songTick} ppq={songPpq} meters={activeSong.meterMap} endTick={songEndTick} onChord={selectShape} keyShift={chordShift} fallbackLines={activeSong.lyricLines} />
                ) : (
                  <div className="stage-empty">{activeSong.decodeStatus === 'pending' ? 'กำลังรอถอดรหัส…' : 'ไฟล์นี้ไม่มีเนื้อเพลง'}</div>
                )}
              </div>
              <button className="stage-nav" aria-label="บรรทัดถัดไป" title="ไปบรรทัดเนื้อร้องถัดไป" disabled={!lineStarts.length} onClick={() => jumpLine(1)}><ChevronRight size={26} /></button>
            </div>}
            {!songbookOpen && box}
          </section>

          <section className="transport-card">
            <div className="scrub">
              <span>{fmt(position)}</span>
              <div className="scrub-track">
                {loopA != null && loopB != null && loopB > loopA && <i className="loop-range" style={{ left: loopPct(loopA), width: `calc(${loopPct(loopB)} - ${loopPct(loopA)})` }} />}
                <input className="slider progress" type="range" min="0" max={Math.max(duration, 1)} step="0.1" aria-label="ตำแหน่งในเพลง"
                  value={Math.min(position, duration || 0)}
                  style={{ '--fill': `${duration ? (position / duration) * 100 : 0}%` } as CSSProperties}
                  onChange={(e) => seekTo(Number(e.target.value))} />
                {loopA != null && <i className="loop-mark a" style={{ left: loopPct(loopA) }} title={`จุด A ${fmt(loopA)}`}>A</i>}
                {loopB != null && <i className="loop-mark b" style={{ left: loopPct(loopB) }} title={`จุด B ${fmt(loopB)}`}>B</i>}
              </div>
              <span>{fmt(duration)}</span>
            </div>
            <div className="transport-row">
              <div className="tools-left">
                <button className={`tool-btn${loopA != null ? ' on' : ''}`} onClick={cycleLoop} aria-pressed={loopA != null && loopB != null}
                  title={loopA == null ? 'ตั้งจุด A' : loopB == null ? `จุด A ${fmt(loopA)} · กดเพื่อตั้งจุด B` : `วน ${fmt(loopA)} – ${fmt(loopB)} · กดเพื่อยกเลิก`}>
                  {loopA == null ? 'A-B' : loopB == null ? 'A → ?' : `${fmt(loopA)}–${fmt(loopB)}`}
                </button>
                <button className={`tool-btn icon${repeat ? ' on' : ''}`} onClick={() => setRepeat((v) => !v)} aria-pressed={repeat} aria-label="เล่นซ้ำทั้งเพลง" title={repeat ? 'เล่นซ้ำ: เปิด' : 'เล่นซ้ำ: ปิด'}>
                  {repeat ? <Repeat1 size={19} /> : <Repeat size={19} />}
                </button>
              </div>
              <div className="buttons">
                <button className="round ghost" title="ย้อนกลับ 10 วินาที" aria-label="ย้อนกลับ 10 วินาที" onClick={() => seekTo(position - 10)}><Rewind size={19} /></button>
                <button className="round" title="กลับต้นเพลง / เพลงก่อนหน้า" aria-label="กลับต้นเพลง หรือเพลงก่อนหน้า" onClick={prevSong}><SkipBack size={20} /></button>
                <button className="play" title={playing ? 'พัก (เว้นวรรค)' : 'เล่น (เว้นวรรค)'} aria-label={playing ? 'พัก' : 'เล่น'} onClick={playing ? pauseSong : playSong}>
                  {playing ? <Pause size={26} fill="currentColor" /> : <Play size={26} fill="currentColor" />}
                </button>
                <button className="round" title="หยุดและล้างออกจากเครื่องเล่น" aria-label="หยุด" onClick={stopSong} disabled={!loaded}><Square size={17} fill="currentColor" /></button>
                <button className="round" title="เพลงถัดไปในคิว" aria-label="เพลงถัดไป" onClick={nextSong} disabled={queueIndex >= 0 ? queueIndex >= queue.length - 1 : queue.length === 0}><SkipForward size={20} /></button>
                <button className="round ghost" title="ข้ามไป 10 วินาที" aria-label="ข้ามไป 10 วินาที" onClick={() => seekTo(position + 10)}><FastForward size={19} /></button>
              </div>
              <div className="pills">
                <div className="pill" role="group" aria-label="เปลี่ยนคีย์">
                  <span>คีย์</span>
                  <button onClick={() => void changeKey(-1)} aria-label="ลดคีย์ครึ่งเสียง">−</button>
                  <b title={`ขยับ ${signed(keyShift)} เสียงครึ่งเสียง`}>{currentKey ?? signed(keyShift)}{currentKey && keyShift !== 0 && <small>{signed(keyShift)}</small>}</b>
                  <button onClick={() => void changeKey(1)} aria-label="เพิ่มคีย์ครึ่งเสียง">+</button>
                </div>
                <div className="pill" role="group" aria-label="คาโป้">
                  <span>Capo</span>
                  <button onClick={() => changeCapo(-1)} aria-label="ลดคาโป้" disabled={capo <= 0}>−</button>
                  <b title="คอร์ดที่แสดงจะเป็นรูปคอร์ดเมื่อคาโป้ที่เฟรตนี้ เสียงไม่เปลี่ยน">{capo}</b>
                  <button onClick={() => changeCapo(1)} aria-label="เพิ่มคาโป้" disabled={capo >= 11}>+</button>
                </div>
                <div className="pill" role="group" aria-label="ปรับความเร็ว">
                  <span>ความเร็ว</span>
                  <button onClick={() => changeTempo(-5)} aria-label="ช้าลง">−</button>
                  <b>{tempo}%</b>
                  <button onClick={() => changeTempo(5)} aria-label="เร็วขึ้น">+</button>
                </div>
              </div>
            </div>
          </section>

          {activeSong && (
            <>
              <MixerStrip tracks={activeTracks} live={liveMute} expanded={mixerOpen}
                onExpand={() => setMixerOpen(v => !v)} onLive={toggleLiveMute} onGuide={setGuideMuted} />
              <section className="card mixer-card" id="mixer-details" hidden={!mixerOpen}>
                <div className="card-head-row">
                  <button className="card-head" onClick={() => setMixerOpen((v) => !v)} aria-expanded={mixerOpen}>
                    {mixerOpen ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                    <SlidersHorizontal size={18} />
                    <h2>มิกเซอร์</h2>
                    <span className="hint">{soloAny ? 'กำลังฟังเฉพาะบางเครื่อง' : 'ปิดเสียงเครื่องที่คุณจะเล่นเอง'}</span>
                  </button>
                  {mixerOpen && activeTracks.length > 0 && (
                    <div className="seg" role="tablist" aria-label="มุมมองมิกเซอร์">
                      <button role="tab" aria-selected={mixerTab === 'group'} className={mixerTab === 'group' ? 'on' : ''} onClick={() => setMixerTab('group')}>กลุ่ม</button>
                      <button role="tab" aria-selected={mixerTab === 'track'} className={mixerTab === 'track' ? 'on' : ''} onClick={() => setMixerTab('track')}>แทร็ก</button>
                    </div>
                  )}
                </div>
                {mixerOpen && (
                  <div className="card-body">
                    {activeTracks.length === 0 ? <p className="muted">ไม่พบข้อมูลเครื่องดนตรีในไฟล์นี้</p> : (
                      <>
                        <p className="note">ระดับเสียงเริ่มต้นเป็นค่าที่ผู้ทำไฟล์ตั้งไว้ (0–127) · ค่าที่ปรับจะถูกจำไว้ต่อเพลง</p>
                        <ul className="mix-cards">
                          {mixerTab === 'group'
                            ? <>
                              {activeGroups.map((g) => {
                                const members = membersOf(g);
                                if (!members.length) return null;
                                return mixCard({
                                  id: g.id, icon: familyIcon(g.name), name: familyLabel(g.name),
                                  sub: members.length > 1 ? `${members.length} แทร็ก` : trackLabel(members[0]),
                                  item: g, onChange: (patch) => void updateGroup(g, patch)
                                });
                              })}
                              {ungrouped.map((t) => mixCard({
                                id: t.id, icon: familyIcon(t.family), name: trackLabel(t), item: t,
                                onChange: (patch) => void updateTrack(t, patch)
                              }))}
                            </>
                            : <>
                              {activeGroups.flatMap((g) => membersOf(g).map((t) => mixCard({
                                id: t.id, icon: familyIcon(g.name), name: trackLabel(t),
                                sub: `${familyLabel(g.name)}${t.drumCategory ? '' : ` · ช่อง ${t.channels.map((c) => c + 1).join(', ')}`}`,
                                item: t, onChange: (patch) => void updateTrack(t, patch),
                                extra: !t.drumCategory && (
                                  <select className="move" aria-label={`ย้าย ${trackLabel(t)} ไปกลุ่มอื่น`} value={g.id} onChange={(e) => void moveTrackToGroup(t, e.target.value)}>
                                    {activeGroups.map((o) => <option key={o.id} value={o.id}>{familyLabel(o.name)}</option>)}
                                  </select>
                                )
                              })))}
                              {ungrouped.map((t) => mixCard({
                                id: t.id, icon: familyIcon(t.family), name: trackLabel(t), item: t,
                                onChange: (patch) => void updateTrack(t, patch)
                              }))}
                            </>}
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
                  <span className="hint">{analyzingChords ? 'กำลังวิเคราะห์…' : `${activeChords.length} ตัว${capo ? ` · Capo ${capo}` : ''}`}</span>
                </button>
                {chordsOpen && (
                  <div className="card-body">
                    <div className="chord-tools">
                      <button className="btn" onClick={() => openChordForm()}><Plus size={16} /> เพิ่มคอร์ดที่ตำแหน่งนี้</button>
                      <button className="btn" onClick={() => { const m = sessionMidi(); if (m && activeSong) void ensureChordsForSong(activeSong.id, m, true); }} disabled={analyzingChords || !sessionMidi()}><Sparkles size={16} /> วิเคราะห์ใหม่</button>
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
                        {activeChords.map((c) => (
                          <li key={c.id} className={c.id === soundingChord?.id ? 'now' : ''}>
                            <button className="chord-jump" onClick={() => seekTo(ticksToSeconds(c.tick, songPpq, activeSong.tempoMap, activeSong.tempo))} title="ไปที่ตำแหน่งนี้">
                              <b>{transposeChord(c.symbol, chordShift)}</b>
                              <span>{fmt(ticksToSeconds(c.tick, songPpq, activeSong.tempoMap, activeSong.tempo))}</span>
                            </button>
                            <button className="mini" aria-label={`แก้คอร์ด ${transposeChord(c.symbol, chordShift)}`} onClick={() => openChordForm(c)}><Pencil size={14} /></button>
                            <button className="mini" aria-label={`ลบคอร์ด ${transposeChord(c.symbol, chordShift)}`} onClick={() => void deleteChordRow(c.id)}><X size={14} /></button>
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

      <nav className="mobile-tab-bar" aria-label="เมนูมือถือ">
        <button type="button" className={mobileTab === 'play' ? 'on' : ''} aria-current={mobileTab === 'play' ? 'page' : undefined} onClick={() => goMobileTab('play')}>
          <CirclePlay size={22} /><span>เล่นเพลง</span>
        </button>
        <button type="button" className={mobileTab === 'search' ? 'on' : ''} aria-current={mobileTab === 'search' ? 'page' : undefined} onClick={() => goMobileTab('search')}>
          <Search size={22} /><span>ค้นหาเพลง</span>
        </button>
        <button type="button" className={mobileTab === 'mixer' ? 'on' : ''} aria-current={mobileTab === 'mixer' ? 'page' : undefined} onClick={() => goMobileTab('mixer')}>
          <SlidersHorizontal size={22} /><span>มิกเซอร์</span>
        </button>
      </nav>

      {menuPos && (menuSong || menuPlaylist) && createPortal(
        <div className="popover right popover-fixed" role="menu" style={{ top: menuPos.top, bottom: menuPos.bottom, right: menuPos.right }} onClick={(e) => e.stopPropagation()}>
          {menuSong && (
            <>
              <button role="menuitem" onClick={() => {
                setMenu(null); setMenuPos(null);
                setEditSong(menuSong);
                setEditTitle(menuSong.title);
                setEditArtist(menuSong.artist);
                setEditKey(menuSong.key === '—' ? '' : menuSong.key);
              }}><Pencil size={16} /> แก้ไขรายละเอียด</button>
              <button role="menuitem" onClick={() => { setMenu(null); setMenuPos(null); enqueue(menuSong); }}>
                <ListPlus size={16} /> ใส่คิวเพลง
              </button>
              <button role="menuitem" onClick={() => { setMenu(null); setMenuPos(null); void openPlaylistPicker(menuSong); }}>
                <ListMusic size={16} /> เพิ่มลงเพลย์ลิสต์
              </button>
              {(playlistBrowse || view.kind === 'playlist') && (
                <button role="menuitem" onClick={() => { setMenu(null); setMenuPos(null); void removeFromCurrentPlaylist(menuSong); }}>
                  <X size={16} /> เอาออกจากเพลย์ลิสต์นี้
                </button>
              )}
              <button role="menuitem" onClick={() => { void startExportPack(menuSong.id); setMenuPos(null); }}>
                <Package size={16} /> ส่งออก .emkpack
              </button>
              <button role="menuitem" className="danger" onClick={() => { setMenu(null); setMenuPos(null); void removeSong(menuSong, 'library'); }}>
                <Trash2 size={16} /> ลบชื่อออกจากคลัง
              </button>
              <button role="menuitem" className="danger" onClick={() => { setMenu(null); setMenuPos(null); void removeSong(menuSong, 'file'); }}>
                <Trash2 size={16} /> ลบทั้งชื่อและไฟล์จริง
              </button>
            </>
          )}
          {menuPlaylist && (
            <>
              <button role="menuitem" onClick={() => { setMenu(null); setMenuPos(null); void enqueuePlaylist(menuPlaylist); }}>
                <ListPlus size={16} /> เข้าคิวทั้งหมด
              </button>
              <button role="menuitem" onClick={() => { setMenu(null); setMenuPos(null); setNameDialog({ mode: 'rename', id: menuPlaylist.id, value: menuPlaylist.name }); }}>
                <Pencil size={16} /> เปลี่ยนชื่อ
              </button>
              <button role="menuitem" className="danger" onClick={() => { setMenu(null); setMenuPos(null); void removePlaylist(menuPlaylist); }}>
                <Trash2 size={16} /> ลบเพลย์ลิสต์
              </button>
            </>
          )}
        </div>,
        document.body
      )}

      <input ref={folderInput} type="file" multiple className="sr-file" tabIndex={-1} aria-hidden="true"
        onChange={e => {
          const input = e.currentTarget;
          const song = folderTarget.current;
          try {
            if (!input.files?.length) return;
            const folder = sessionFolder(input.files);
            if (!song) void startAddFolder(folder);
            else if (selectedIdRef.current === song.id) {
              useSessionFolder(song.rootId, folder, song.relativePath);
              void selectSong(song);
            }
          } catch (err) { setNotice(err instanceof Error ? err.message : 'อ่านโฟลเดอร์ไม่ได้'); }
          finally { input.value = ''; folderTarget.current = null; }
        }} />
      <input ref={sfRef} className="sr-file" type="file" accept=".sf2,.sf3" tabIndex={-1} aria-hidden="true" onChange={(e) => { const f = e.target.files?.[0]; if (f) void persistSoundFont(f); e.target.value = ''; }} />
      <input ref={chordImportRef} className="sr-file" type="file" accept=".json,.csv" tabIndex={-1} aria-hidden="true" onChange={(e) => { const f = e.target.files?.[0]; if (f) void importChords(f); e.target.value = ''; }} />

      {notice && <div className="toast" role="status"><span>{notice}</span><button onClick={() => setNotice('')} aria-label="ปิด"><X size={15} /></button></div>}
      {chordPreview && activeSong && activeSong.id === chordPreview.songId && selectedId === chordPreview.songId && (
        <ChordAnalysisDialog title={activeSong.title} current={activeChords} generated={chordPreview.generated}
          detailed={chordPreview.detailed} onDetail={detailed => {
            const midi = sessionMidi();
            if (midi) void ensureChordsForSong(activeSong.id, midi, true, detailed);
          }}
          onCancel={() => setChordPreview(null)} onApply={applyChordPreview} />
      )}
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
      {playlistPicker && (
        <div className="import-overlay" role="dialog" aria-modal="true" aria-labelledby="pl-pick-title" onClick={() => setPlaylistPicker(null)}>
          <div className="import-dialog confirm-dialog" onClick={(e) => e.stopPropagation()}>
            <b id="pl-pick-title">เพิ่มลงเพลย์ลิสต์</b>
            <span className="dlg-sub">{playlistPicker.song.title}</span>
            {playlists.length === 0 ? <p className="muted">ยังไม่มีเพลย์ลิสต์ — สร้างอันแรกได้เลย</p> : (
              <ul className="pick-list">
                {playlists.map((pl) => (
                  <li key={pl.id}>
                    <label className="pick-row">
                      <input type="checkbox" checked={playlistPicker.member.has(pl.id)} onChange={() => void togglePlaylistMember(pl)} />
                      <span>{pl.name}</span><em>{pl.count}</em>
                    </label>
                  </li>
                ))}
              </ul>
            )}
            <div className="dialog-actions">
              <button className="btn" onClick={() => { setNameDialog({ mode: 'create', value: '', addSongId: playlistPicker.song.id }); setPlaylistPicker(null); }}><Plus size={16} /> สร้างใหม่</button>
              <button className="btn primary" onClick={() => setPlaylistPicker(null)}>เสร็จ</button>
            </div>
          </div>
        </div>
      )}
      {nameDialog && (
        <div className="import-overlay" role="dialog" aria-modal="true" aria-labelledby="pl-name-title">
          <form className="import-dialog confirm-dialog" onSubmit={(e) => { e.preventDefault(); void submitPlaylistName(); }}>
            <b id="pl-name-title">{nameDialog.mode === 'create' ? 'สร้างเพลย์ลิสต์ใหม่' : 'เปลี่ยนชื่อเพลย์ลิสต์'}</b>
            <label className="edit-field">ชื่อเพลย์ลิสต์<input value={nameDialog.value} onChange={(e) => setNameDialog({ ...nameDialog, value: e.target.value })} placeholder="เช่น ซ้อมกีตาร์" autoFocus maxLength={60} /></label>
            <div className="dialog-actions">
              <button type="button" className="btn" onClick={() => setNameDialog(null)}>ยกเลิก</button>
              <button type="submit" className="btn primary" disabled={!nameDialog.value.trim()}>บันทึก</button>
            </div>
          </form>
        </div>
      )}
      {activeSong && (
        <SongbookOverlay
          cue={cue} box={box}
          open={songbookOpen}
          songId={activeSong.id}
          title={activeSong.title}
          artist={activeSong.artist}
          events={lyricEvents}
          chords={displayChords}
          tick={songTick}
          ppq={songPpq}
          meters={activeSong.meterMap} endTick={songEndTick} onChord={selectShape}
          keyShift={chordShift}
          fallbackLines={activeSong.lyricLines}
          playing={playing}
          muted={songbookMuted}
          groupMute={liveMute}
          onClose={() => setSongbookOpen(false)}
          onTogglePlay={playing ? pauseSong : playSong}
          onToggleMute={toggleSongbookMute}
          onToggleGroup={toggleLiveMute}
          onSeekPlay={seekPlayAtTick}
        />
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
