import type { SongRecord } from '../types';
import { getSong, searchSongs } from './sqlite';

const PROFILE_KEY = 'emk-recommend-profile-v1';
const MAX_PAIR_SOURCES = 200;
const MAX_PAIR_TARGETS = 40;

export type RecommendProfile = {
  artists: Record<string, number>;
  years: Record<string, number>;
  keys: Record<string, number>;
  pairs: Record<string, Record<string, number>>;
  lastSongId?: string;
};

function emptyProfile(): RecommendProfile {
  return { artists: {}, years: {}, keys: {}, pairs: {} };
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

function bump(map: Record<string, number>, key: string, by = 1) {
  if (!key) return;
  map[key] = (map[key] ?? 0) + by;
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
  p.lastSongId = song.id;
  for (const map of [p.artists, p.years, p.keys]) {
    const keys = Object.keys(map);
    if (keys.length > 80) {
      const top = keys.map((k) => [k, map[k]] as const).sort((a, b) => b[1] - a[1]).slice(0, 60);
      for (const k of keys) delete map[k];
      for (const [k, v] of top) map[k] = v;
    }
  }
  saveProfile(p);
  if (prev && prev !== song.id) recordPlayPair(prev, song.id, 2);
  return prev;
}

function titleTokens(title: string): Set<string> {
  return new Set(
    title
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 2)
  );
}

function overlap(a: Set<string>, b: Set<string>): number {
  let n = 0;
  for (const t of a) if (b.has(t)) n++;
  return n;
}

function scoreSong(
  candidate: SongRecord,
  seed: SongRecord | null,
  profile: RecommendProfile,
  pairBoost: number
): number {
  let score = pairBoost;
  const artist = candidate.artist.trim().toLowerCase();
  if (artist && profile.artists[artist]) score += 8 + Math.min(12, profile.artists[artist] * 2);
  if (seed?.artist && artist && seed.artist.trim().toLowerCase() === artist) score += 14;
  if (candidate.year && profile.years[String(candidate.year)]) {
    score += 4 + Math.min(6, profile.years[String(candidate.year)]);
  }
  if (seed?.year && candidate.year && Math.abs(seed.year - candidate.year) <= 3) score += 6;
  if (candidate.key && candidate.key !== '—' && profile.keys[candidate.key]) {
    score += 3 + Math.min(5, profile.keys[candidate.key]);
  }
  if (seed?.key && seed.key !== '—' && candidate.key === seed.key) score += 5;
  if (seed?.tempo && candidate.tempo) {
    const d = Math.abs(seed.tempo - candidate.tempo);
    if (d <= 15) score += 4;
    else if (d <= 30) score += 2;
  }
  if (seed) score += overlap(titleTokens(seed.title), titleTokens(candidate.title)) * 3;
  if (candidate.favorite) score += 2;
  return score;
}

export type RecommendResult = {
  upNext: SongRecord[];
  forYou: SongRecord[];
};

export async function buildRecommendations(opts: {
  currentId?: string | null;
  excludeIds?: Iterable<string>;
  limit?: number;
}): Promise<RecommendResult> {
  const limit = opts.limit ?? 12;
  const exclude = new Set(opts.excludeIds ?? []);
  if (opts.currentId) exclude.add(opts.currentId);
  const profile = loadRecommendProfile();

  const seed =
    (opts.currentId ? await getSong(opts.currentId) : undefined)
    ?? (await searchSongs('', 0, 1, { kind: 'recent' }))[0]
    ?? null;

  const pool = new Map<string, SongRecord>();
  const add = (rows: SongRecord[]) => {
    for (const s of rows) {
      if (exclude.has(s.id) || pool.has(s.id)) continue;
      pool.set(s.id, s);
    }
  };

  add(await searchSongs('', 0, 40, { kind: 'recent' }));
  add(await searchSongs('', 0, 40, { kind: 'favorites' }));

  const topArtists = Object.entries(profile.artists).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([a]) => a);
  if (seed?.artist) topArtists.unshift(seed.artist.trim().toLowerCase());
  for (const a of [...new Set(topArtists)].slice(0, 5)) {
    if (!a) continue;
    add(await searchSongs(a, 0, 20, { kind: 'all' }));
  }

  const pairSources = [opts.currentId, profile.lastSongId, seed?.id].filter(Boolean) as string[];
  for (const from of pairSources) {
    const row = profile.pairs[from];
    if (!row) continue;
    const ids = Object.entries(row).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([id]) => id);
    for (const id of ids) {
      if (exclude.has(id) || pool.has(id)) continue;
      const s = await getSong(id);
      if (s) pool.set(s.id, s);
    }
  }

  const pairBoostFor = (id: string) => {
    let best = 0;
    for (const from of pairSources) {
      const n = profile.pairs[from]?.[id] ?? 0;
      if (n > best) best = n;
      const rev = profile.pairs[id]?.[from] ?? 0;
      if (rev * 0.6 > best) best = rev * 0.6;
    }
    return best > 0 ? 10 + Math.min(20, best * 4) : 0;
  };

  const ranked = [...pool.values()]
    .map((s) => ({ s, score: scoreSong(s, seed, profile, pairBoostFor(s.id)) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);

  const upNextIds = new Set<string>();
  const upNext: SongRecord[] = [];
  if (opts.currentId && profile.pairs[opts.currentId]) {
    for (const [id, n] of Object.entries(profile.pairs[opts.currentId]).sort((a, b) => b[1] - a[1])) {
      if (exclude.has(id) || n < 1) continue;
      const song = pool.get(id) ?? await getSong(id);
      if (!song) continue;
      upNext.push(song);
      upNextIds.add(id);
      if (upNext.length >= 6) break;
    }
  }

  const forYou: SongRecord[] = [];
  for (const { s } of ranked) {
    if (upNextIds.has(s.id)) continue;
    forYou.push(s);
    if (forYou.length >= limit) break;
  }

  return { upNext, forYou };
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
