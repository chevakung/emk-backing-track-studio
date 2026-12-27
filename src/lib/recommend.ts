import type { SongRecord } from '../types';
import { recommendationSongs, listSongsByArtist, searchSongs } from './sqlite';

const PROFILE_KEY = 'emk-recommend-profile-v1';
const MAX_PAIR_SOURCES = 200;
const MAX_PAIR_TARGETS = 40;
const MAX_PLAY_TRACKS = 400;

export type RecommendProfile = {
  artists: Record<string, number>;
  years: Record<string, number>;
  keys: Record<string, number>;
  pairs: Record<string, Record<string, number>>;
  /** How often each song id was started. */
  plays: Record<string, number>;
  lastSongId?: string;
};

function emptyProfile(): RecommendProfile {
  return { artists: {}, years: {}, keys: {}, pairs: {}, plays: {} };
}

export function loadRecommendProfile(): RecommendProfile {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (!raw) return emptyProfile();
    const p = JSON.parse(raw) as RecommendProfile;
    return {
      artists: p.artists ?? {},
      years: p.years ?? {},
      keys: p.keys ?? {},
      pairs: p.pairs ?? {},
      plays: p.plays ?? {},
      lastSongId: p.lastSongId
    };
  } catch {
    return emptyProfile();
  }
}

function saveProfile(p: RecommendProfile) {
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(p));
  } catch { /* quota */ }
}

/** Restore a recommend profile from backup (overwrites localStorage). */
export function restoreRecommendProfile(p: RecommendProfile) {
  saveProfile({
    artists: p.artists ?? {},
    years: p.years ?? {},
    keys: p.keys ?? {},
    pairs: p.pairs ?? {},
    plays: p.plays ?? {},
    lastSongId: p.lastSongId
  });
}

function bump(map: Record<string, number>, key: string, by = 1) {
  if (!key || key in Object.prototype) return;
  map[key] = (map[key] ?? 0) + by;
}

function trimMap(map: Record<string, number>, keep: number) {
  const keys = Object.keys(map);
  if (keys.length <= keep) return;
  const top = keys.map((k) => [k, map[k]] as const).sort((a, b) => b[1] - a[1]).slice(0, Math.floor(keep * 0.75));
  for (const k of keys) delete map[k];
  for (const [k, v] of top) map[k] = v;
}

function trimPairs(pairs: Record<string, Record<string, number>>) {
  const sources = Object.keys(pairs);
  if (sources.length <= MAX_PAIR_SOURCES) return;
  const ranked = sources
    .map((id) => ({ id, w: Object.values(pairs[id]).reduce((a, b) => a + b, 0) }))
    .sort((a, b) => b.w - a.w);
  const keep = new Set(ranked.slice(0, MAX_PAIR_SOURCES).map((r) => r.id));
  for (const id of sources) if (!keep.has(id)) delete pairs[id];
}

/** Record that `toId` was played or queued after `fromId`. */
export function recordPlayPair(fromId: string | undefined, toId: string, weight = 1) {
  if (!fromId || !toId || fromId === toId) return;
  const p = loadRecommendProfile();
  const row = p.pairs[fromId] ?? (p.pairs[fromId] = {});
  row[toId] = (row[toId] ?? 0) + weight;
  const entries = Object.entries(row).sort((a, b) => b[1] - a[1]).slice(0, MAX_PAIR_TARGETS);
  p.pairs[fromId] = Object.fromEntries(entries);
  trimPairs(p.pairs);
  saveProfile(p);
}

/** Update taste profile after playback starts; pairs with previous song. */
export function noteSongPlayed(song: SongRecord): string | undefined {
  const p = loadRecommendProfile();
  const prev = p.lastSongId;
  if (song.artist.trim()) bump(p.artists, song.artist.trim().toLowerCase());
  if (song.year) bump(p.years, String(song.year));
  if (song.key && song.key !== '—') bump(p.keys, song.key);
  bump(p.plays, song.id, 1);
  trimMap(p.plays, MAX_PLAY_TRACKS);
  p.lastSongId = song.id;
  for (const map of [p.artists, p.years, p.keys]) trimMap(map, 80);
  saveProfile(p);
  if (prev && prev !== song.id) recordPlayPair(prev, song.id, 2);
  return prev;
}

function titleTokens(title: string): Set<string> {
  return new Set(
    title
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 2)
  );
}

function overlap(a: Set<string>, b: Set<string>): number {
  let n = 0;
  for (const t of a) if (b.has(t)) n++;
  return n;
}

function normArtist(s: string) {
  const value = (s ?? '').trim().toLowerCase();
  return value === '—' || value in Object.prototype ? '' : value;
}

/** Relative minor shares a key signature. Adjacent fifths differ by one accidental. */
function keySignature(key: string) {
  const match = /^([A-G])([#b]?)(m?)$/.exec(key);
  if (!match) return null;
  const root = [0,2,4,5,7,9,11]['CDEFGAB'.indexOf(match[1])];
  return (root + (match[2]==='#' ? 1 : match[2]==='b' ? -1 : 0) + (match[3] ? 3 : 0) + 12)%12;
}

function metadataMatch(song: SongRecord, seed: SongRecord) {
  const terms: [number,string][] = [];
  if (song.year && seed.year) {
    const diff = Math.abs(song.year-seed.year);
    terms.push([diff===0 ? 1 : diff<=3 ? .7 : diff<=8 ? .3 : 0, 'ปี '+song.year]);
  }
  if (seed.tempo>0 && song.tempo>0) {
    const diff = Math.abs(seed.tempo-song.tempo);
    terms.push([diff<=8 ? 1 : diff<=20 ? .5 : 0, 'จังหวะใกล้กัน']);
  }
  const a = keySignature(seed.key), b = keySignature(song.key);
  if (a!==null && b!==null) {
    const diff=Math.abs(a-b);
    if(seed.key===song.key) terms.push([1,'คีย์เดียวกัน']);
    else terms.push([diff===0 ? .85 : diff===5 || diff===7 ? .6 : 0,'คีย์ใกล้กัน']);
  }
  const common = overlap(titleTokens(seed.title),titleTokens(song.title));
  if (common) terms.push([Math.min(.5,common/4),'ชื่อเพลงใกล้กัน']);
  const value = terms.reduce((sum,[v])=>sum+v,0) / Math.max(1,terms.length);
  return {value,reason:terms.sort(([a],[b])=>b-a)[0]?.[0] ? terms[0][1] : ''};
}

// Store aggregates of confirmed matches only. Never persist free text or partial queries.
const DISCOVERY_KEY = 'emk-local-discovery-v1';
const RESET_KEY = 'emk-recommend-reset';
export function clearRecommendationHistory() {
  localStorage.removeItem(PROFILE_KEY);
  localStorage.removeItem(DISCOVERY_KEY);
  localStorage.setItem(RESET_KEY,String(Date.now()));
}
type Counts = Record<string, number>;
type Signals = { searches: Counts; artists: Counts; choices: Counts };

function signals(): Signals {
  try {
    const s = JSON.parse(localStorage.getItem(DISCOVERY_KEY) ?? '{}');
    return { searches:s.searches ?? {}, artists:s.artists ?? {}, choices:s.choices ?? {} };
  } catch { return { searches:{}, artists:{}, choices:{} }; }
}

export function noteDiscovery(song: SongRecord, kind: 'title' | 'artist' | 'choice') {
  const s = signals();
  if (kind === 'choice') bump(s.choices, song.id);
  else {
    if (kind === 'title') bump(s.searches, song.id);
    bump(s.artists, normArtist(song.artist));
  }
  trimMap(s.searches, 120);
  trimMap(s.choices, 120);
  trimMap(s.artists, 60);
  try { localStorage.setItem(DISCOVERY_KEY, JSON.stringify(s)); } catch { /* private browsing */ }
}

const top = (counts: Counts, limit: number) => Object.keys(counts)
  .sort((a,b) => counts[b]-counts[a]).slice(0,limit);

export type RecommendResult = {
  upNext: SongRecord[];
  forYou: SongRecord[];
  fresh: SongRecord[];
  reasons: Map<string,string>;
};

export async function buildRecommendations(opts: {
  currentId?: string | null;
  excludeIds?: Iterable<string>;
  limit?: number;
}): Promise<RecommendResult> {
  const limit = Math.max(1, Math.min(opts.limit ?? 5, 5));
  const exclude = new Set(opts.excludeIds);
  if (opts.currentId) exclude.add(opts.currentId);
  const p = loadRecommendProfile();
  const s = signals();
  const pairs = p.pairs[opts.currentId || p.lastSongId || ''] ?? {};
  const ids = new Set([opts.currentId, p.lastSongId, ...top(pairs,20), ...top(s.searches,24),
    ...top(s.choices,24), ...top(p.plays,30)].filter((id):id is string => !!id));
  // Only indexed queries with bounded output. No per-song reads, including on cold start.
  const [known, recent, favorites, playlist, sample] = await Promise.all([
    recommendationSongs([...ids]), searchSongs('',0,32,{kind:'recent'}),
    searchSongs('',0,32,{kind:'favorites'}), recommendationSongs(), searchSongs('',0,80)
  ]);
  // Clearing recommendation history leaves the library's Recent tab intact.
  let resetAt = 0;
  try { resetAt = Number(localStorage.getItem(RESET_KEY) || 0); } catch { /* private browsing */ }
  const recentIds = new Set(recent.filter(t=>(t.lastPlayedAt ?? 0)>resetAt).map(t=>t.id));
  const seed = known.find(t => t.id === opts.currentId) ?? known.find(t => t.id === p.lastSongId)
    ?? recent.find(t=>recentIds.has(t.id)) ?? favorites[0] ?? playlist[0];
  const owned = new Set(playlist.map(t => t.id));
  const artists = new Map<string,number>();
  for (const song of [...favorites,...playlist]) {
    const artist = normArtist(song.artist);
    if (artist) artists.set(artist,(artists.get(artist) ?? 0)+(song.favorite ? 3 : 2));
  }
  const seedArtist = seed ? normArtist(seed.artist) : '';
  const keys = new Set([seedArtist,...top(s.artists,3), ...[...artists.keys()]
    .sort((a,b)=>artists.get(b)!-artists.get(a)!).slice(0,4), ...top(p.artists,2)].filter(Boolean));
  const more = await Promise.all([...keys].map(a => listSongsByArtist(a,16)));
  const pool = new Map<string,SongRecord>();
  for (const t of [...known,...recent.filter(t=>recentIds.has(t.id)),...favorites,...playlist,...more.flat(),...sample]) {
    if (!exclude.has(t.id)) pool.set(t.id,t);
  }
  const rank = [...pool.values()].map(song => {
    const id = song.id, artist = normArtist(song.artist);
    const history = p.plays[id] || 0, searches = s.searches[id] || 0, choices = s.choices[id] || 0;
    const artistSearches = s.artists[artist] || 0;
    const sameArtist = !!artist && artist === seedArtist;
    const affinity = sameArtist ? 1 : Math.min(1,
      (artistSearches*3 + (p.artists[artist] || 0)*2 + (artists.get(artist) ?? 0))/10);
    const personal = Math.min(1,(searches*3 + choices*2 + history*3 + (recentIds.has(id) ? 1 : 0))/12);
    const saved = song.favorite ? 1 : owned.has(id) ? .85 : 0;
    // Missing values provide no evidence. Normalize over available comparisons.
    const meta = seed ? metadataMatch(song,seed) : {value:0,reason:''};
    const score = 30*affinity + 30*personal + 25*saved + 15*meta.value;
    const reason = history >= 2 ? 'เล่นบ่อยของคุณ'
      : searches >= 2 ? 'ค้นหาบ่อย' : searches ? 'เคยค้นหา' : choices >= 2 ? 'เลือกบ่อย'
      : song.favorite ? 'รายการโปรด' : owned.has(id) ? 'ในเพลย์ลิสต์'
      : artistSearches ? 'ศิลปินที่เคยค้นหา' : sameArtist ? 'ศิลปินเดียวกัน'
      : artists.has(artist) ? 'ศิลปินในรายการของคุณ'
      : p.artists[artist] ? 'ศิลปินที่เคยเล่น' : meta.reason ||
        (recentIds.has(id) ? 'เคยเล่น' : 'จากคลังเพลง');
    const pair = pairs[id] || 0;
    const continuation = (sameArtist ? 30 : 0) + 15*meta.value + Math.min(30,pair*10);
    return { song, artist, score, reason, history, searches, choices, saved, continuation, pair, meta };
  }).sort((a,b)=>b.score-a.score);
  const seen = new Set<string>();
  const reasons = new Map<string,string>();
  function group(rows: typeof rank, next = false) {
    const out: SongRecord[] = [];
    const counts = new Map<string,number>();
    for (const cap of [1,2,Infinity]) for (const r of rows) {
      if (out.length >= limit) return out;
      const {song,artist} = r;
      if (seen.has(song.id) || (artist && (counts.get(artist) ?? 0) >= cap)) continue;
      counts.set(artist,(counts.get(artist) ?? 0)+1);
      seen.add(song.id);
      reasons.set(song.id,next && r.pair ? 'มักเลือกต่อกัน' : r.reason);
      out.push(song);
    }
    return out;
  }
  // Reserve favorites and frequent choices for their own group before filling related rows.
  const forYou = group(rank.filter(r=>r.saved || r.history >= 2 || r.searches >= 2 || r.choices >= 2));
  const upNext = opts.currentId ? group(rank.filter(r=>r.continuation>0)
    .sort((a,b)=>Number(!!b.pair)-Number(!!a.pair) || b.continuation+b.score-a.continuation-a.score),true) : [];
  const fresh = group(rank.filter(r=>r.history<2).sort((a,b)=>a.history-b.history || b.score-a.score));
  return { upNext, forYou, fresh, reasons };
}

/** Parse a plausible release year from EMK songInfo fields. */
export function parseSongYear(info: Record<string, unknown> | null | undefined): number | undefined {
  if (!info) return undefined;
  const raw = info.YEAR ?? info.year ?? info.DATE ?? info.date ?? info.Year;
  if (raw == null) return undefined;
  const s = String(raw);
  const m = s.match(/(19|20)\d{2}/);
  if (!m) return undefined;
  const y = Number(m[0]);
  return y >= 1900 && y <= 2100 ? y : undefined;
}
