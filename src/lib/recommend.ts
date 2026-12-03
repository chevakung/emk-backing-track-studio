import type { SongRecord } from '../types';
import { getSong, searchSongs } from './sqlite';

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

function bump(map: Record<string, number>, key: string, by = 1) {
  if (!key) return;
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

function normArtist(s: string) {
  return s.trim().toLowerCase();
}

/** How close a candidate is to the seed song (content similarity). */
function similarityScore(candidate: SongRecord, seed: SongRecord): number {
  let score = 0;
  const a = normArtist(candidate.artist);
  const sa = normArtist(seed.artist);
  if (a && sa && a === sa) score += 20;
  if (seed.year && candidate.year) {
    const d = Math.abs(seed.year - candidate.year);
    if (d === 0) score += 10;
    else if (d <= 3) score += 7;
    else if (d <= 8) score += 3;
  }
  if (seed.key && seed.key !== '—' && candidate.key === seed.key) score += 8;
  if (seed.tempo && candidate.tempo) {
    const d = Math.abs(seed.tempo - candidate.tempo);
    if (d <= 8) score += 6;
    else if (d <= 20) score += 3;
  }
  score += overlap(titleTokens(seed.title), titleTokens(candidate.title)) * 4;
  return score;
}

function takeUnique(rows: SongRecord[], exclude: Set<string>, n: number): SongRecord[] {
  const out: SongRecord[] = [];
  for (const s of rows) {
    if (exclude.has(s.id)) continue;
    out.push(s);
    if (out.length >= n) break;
  }
  return out;
}

/**
 * Round-robin mix so the list feels varied instead of one-signal dominated.
 * Order of buckets = priority when filling early slots.
 */
function interleave(buckets: SongRecord[][], limit: number, exclude: Set<string>): SongRecord[] {
  const seen = new Set(exclude);
  const queues = buckets.map((b) => [...b]);
  const out: SongRecord[] = [];
  let progressed = true;
  while (out.length < limit && progressed) {
    progressed = false;
    for (const q of queues) {
      while (q.length) {
        const s = q.shift()!;
        if (seen.has(s.id)) continue;
        seen.add(s.id);
        out.push(s);
        progressed = true;
        break;
      }
      if (out.length >= limit) break;
    }
  }
  return out;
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
  const limit = opts.limit ?? 16;
  const exclude = new Set(opts.excludeIds ?? []);
  if (opts.currentId) exclude.add(opts.currentId);
  const profile = loadRecommendProfile();

  const seed =
    (opts.currentId ? await getSong(opts.currentId) : undefined)
    ?? (profile.lastSongId ? await getSong(profile.lastSongId) : undefined)
    ?? (await searchSongs('', 0, 1, { kind: 'recent' }))[0]
    ?? null;

  const pool = new Map<string, SongRecord>();
  const add = (rows: SongRecord[]) => {
    for (const s of rows) {
      if (exclude.has(s.id)) continue;
      pool.set(s.id, s);
    }
  };

  const recentRows = await searchSongs('', 0, 50, { kind: 'recent' });
  add(recentRows);
  add(await searchSongs('', 0, 30, { kind: 'favorites' }));

  // Same artist as the song that is / was playing.
  const seedArtist = seed?.artist ? normArtist(seed.artist) : '';
  if (seedArtist) add(await searchSongs(seed.artist.trim(), 0, 40, { kind: 'all' }));

  // Artists the user plays often (for variety when seed artist pool is thin).
  const topArtists = Object.entries(profile.artists)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([a]) => a)
    .filter((a) => a && a !== seedArtist);
  for (const a of topArtists) add(await searchSongs(a, 0, 15, { kind: 'all' }));

  // Songs often played after this one (or the previous one).
  const pairSources = [opts.currentId, profile.lastSongId, seed?.id].filter(Boolean) as string[];
  const followCandidates: { id: string; weight: number }[] = [];
  for (const from of pairSources) {
    const row = profile.pairs[from];
    if (!row) continue;
    for (const [id, n] of Object.entries(row)) {
      if (exclude.has(id) || n < 1) continue;
      followCandidates.push({ id, weight: n });
    }
  }
  followCandidates.sort((a, b) => b.weight - a.weight);
  for (const { id } of followCandidates.slice(0, 24)) {
    if (pool.has(id)) continue;
    const s = await getSong(id);
    if (s) pool.set(s.id, s);
  }

  // Frequently replayed song ids from the local profile.
  const frequentIds = Object.entries(profile.plays)
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 30)
    .map(([id]) => id);
  for (const id of frequentIds) {
    if (exclude.has(id) || pool.has(id)) continue;
    const s = await getSong(id);
    if (s) pool.set(s.id, s);
  }

  const all = [...pool.values()];

  const sameArtist = seedArtist
    ? all
      .filter((s) => normArtist(s.artist) === seedArtist)
      .sort((a, b) => (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0))
    : [];

  const similar = seed
    ? all
      .map((s) => ({ s, score: similarityScore(s, seed) }))
      .filter((r) => r.score >= 8 && normArtist(r.s.artist) !== seedArtist)
      .sort((a, b) => b.score - a.score)
      .map((r) => r.s)
    : [];

  const recent = recentRows
    .filter((s) => !exclude.has(s.id))
    .sort((a, b) => (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0));

  const frequent = frequentIds
    .map((id) => pool.get(id))
    .filter((s): s is SongRecord => Boolean(s));

  const followOns: SongRecord[] = [];
  const seenFollow = new Set<string>();
  for (const { id } of followCandidates) {
    if (seenFollow.has(id) || exclude.has(id)) continue;
    const s = pool.get(id) ?? await getSong(id);
    if (!s) continue;
    seenFollow.add(id);
    followOns.push(s);
    if (followOns.length >= 12) break;
  }

  // Dedicated "มักเล่นต่อจากนี้" strip — strongest follow-ons from the current song.
  const upNext: SongRecord[] = [];
  if (opts.currentId && profile.pairs[opts.currentId]) {
    for (const [id, n] of Object.entries(profile.pairs[opts.currentId]).sort((a, b) => b[1] - a[1])) {
      if (exclude.has(id) || n < 1) continue;
      const song = pool.get(id) ?? await getSong(id);
      if (!song) continue;
      upNext.push(song);
      if (upNext.length >= 6) break;
    }
  }

  // Mix: follow-ons, same artist, frequent replays, recent, similar — round-robin.
  const forYou = interleave(
    [
      takeUnique(followOns, exclude, 10),
      takeUnique(sameArtist, exclude, 10),
      takeUnique(frequent, exclude, 10),
      takeUnique(recent, exclude, 10),
      takeUnique(similar, exclude, 10)
    ],
    limit,
    exclude
  );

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
