import type { ErrorCode, ImportChoice, Kind } from '../shared/api.ts';
import type { TorrentFile } from './qbittorrent.ts';
import { languageOf, readRelease } from './release.ts';

const VIDEO = /\.(?:mkv|mp4|m4v|avi|mov|wmv|mpg|mpeg|ts|m2ts|webm|divx|flv|vob|ogm)$/i;
const SUBTITLES = /\.(?:srt|ass|ssa|sub|idx|vtt|sup|smi)$/i;
const ARCHIVE = /\.(?:rar|r\d\d|zip|7z)$/i;
const EXTRAS = /^(?:samples?|extras?|featurettes?|bonus(?:es)?|behind the scenes|deleted scenes|interviews?|trailers?|proof|screens?|screenshots?)$/i;

export const isVideo = (name: string) => VIDEO.test(name);
export const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
export const stemOf = (path: string) => nameOf(path).replace(/\.[^.]*$/, '');
const foldersOf = (path: string) => path.split('/').slice(0, -1);

export interface Wanted {
  kind: Kind;
  /** What the name of the torrent promised. No seasons mean any, no episodes mean whole seasons. */
  seasons: number[];
  episodes: number[];
  /** The numbers of episodes that a season has. Empty when there is no such season. */
  episodesOf: (season: number) => Promise<Set<number>>;
  /** For daily shows. */
  aired: (date: string) => Promise<{ season: number; episode: number } | null>;
}

export interface Match {
  files: (ImportChoice & { size: number })[];
  /** Why a person has to look at it. Null when everything is clear. */
  problem: ErrorCode | null;
}

/** Leaves out samples and bonuses. */
function videosOf(files: TorrentFile[]): TorrentFile[] {
  const videos = files.filter((file) => isVideo(file.path) && !foldersOf(file.path).some((folder) => EXTRAS.test(folder.trim())));
  const largest = Math.max(0, ...videos.map((file) => file.size));
  // Only small ones, a film can have the word in its title.
  return videos.filter((file) => !(/(?:^|[^a-z])(?:sample|trailer)(?:[^a-z]|$)/i.test(stemOf(file.path)) && file.size < largest / 5));
}

async function episodeOf(file: TorrentFile, wanted: Wanted, isOnly: boolean): Promise<{ season: number | null; episodes: number[] }> {
  const stem = stemOf(file.path);
  const info = readRelease(stem);
  if (info.airDate) {
    const found = await wanted.aired(info.airDate);
    if (found) return { season: found.season, episodes: [found.episode] };
  }
  const folder = foldersOf(file.path).map((name) => readRelease(name).seasons).findLast((seasons) => seasons.length === 1)?.[0];
  const season = info.seasons.length === 1 ? info.seasons[0]! : (folder ?? (wanted.seasons.length === 1 ? wanted.seasons[0]! : null));
  if (info.episodes.length > 0) return { season, episodes: info.episodes };
  // "01 - Pilot", "[Group] Title - 05"
  const number = /^(\d{1,3})(?=[ ._-]|$)/.exec(stem) ?? / - (\d{1,3})(?:v\d)?(?=[ [(._]|$)/.exec(stem);
  if (number && info.seasons.length === 0) return { season, episodes: [Number(number[1])] };
  if (isOnly && wanted.episodes.length === 1 && info.seasons.length === 0) return { season, episodes: wanted.episodes };
  return { season, episodes: [] };
}

/** Says which film or episodes the files are. What isn't sure is left for a person. */
export async function matchFiles(files: TorrentFile[], wanted: Wanted): Promise<Match> {
  const videos = videosOf(files);
  if (videos.length === 0) return { files: [], problem: files.some((file) => ARCHIVE.test(file.path)) ? 'import-archive' : 'import-no-video' };
  if (wanted.kind === 'movie') {
    return { files: videos.map(({ path, size }) => ({ path, size, season: null, episodes: [] })), problem: videos.length === 1 ? null : 'import-unclear' };
  }
  const result: Match = { files: [], problem: null };
  const taken = new Set<string>();
  for (const video of videos) {
    let { season, episodes } = await episodeOf(video, wanted, videos.length === 1);
    const existing = season === null ? new Set<number>() : await wanted.episodesOf(season);
    if (!episodes.every((episode) => existing.has(episode))) episodes = [];
    // Specials often come with a season.
    const isPromised = season === 0 || ((wanted.seasons.length === 0 || wanted.seasons.includes(season ?? -1)) && (wanted.episodes.length === 0 || episodes.every((episode) => wanted.episodes.includes(episode))));
    if (episodes.length === 0 || !isPromised || episodes.some((episode) => taken.has(`${season}:${episode}`))) result.problem = 'import-unclear';
    for (const episode of episodes) taken.add(`${season}:${episode}`);
    result.files.push({ path: video.path, size: video.size, season, episodes });
  }
  return result;
}

/** The language from the end of a subtitle's name, "Film.2024.cs.forced" or "2_English". */
function tagsOf(stem: string, videoStem: string): string {
  const rest = stem.toLowerCase().startsWith(videoStem.toLowerCase()) ? stem.slice(videoStem.length) : stem;
  const words = rest.split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(-3);
  // "hi" at the end is for people who can't hear, not Hindi.
  const language = words.toReversed().flatMap((word) => (word.toLowerCase() === 'hi' ? [] : (languageOf(word) ?? [])))[0];
  return `${language ? `.${language}` : ''}${words.some((word) => /^forced$/i.test(word)) ? '.forced' : ''}`;
}

/** What a file next to a video is, "Film.2024.cs.forced.srt" for "Film.2024.mkv". Null when it isn't subtitles for it. */
export function sideSubtitle(name: string, videoStem: string): { language: string | null; forced: boolean } | null {
  const stem = stemOf(name);
  if (!SUBTITLES.test(name) || !(stem + '.').toLowerCase().startsWith(videoStem.toLowerCase() + '.')) return null;
  const tags = tagsOf(stem, videoStem).split('.').filter(Boolean);
  return { language: tags.find((tag) => tag !== 'forced') ?? null, forced: tags.includes('forced') };
}

export interface SubtitleFile {
  path: string;
  /** What to put after the name of the video, ".cs.srt". */
  suffix: string;
  language: string | null;
}

/** Subtitles that belong to each of the videos. */
export function subtitlesFor(files: TorrentFile[], videos: ImportChoice[]): Map<string, SubtitleFile[]> {
  const result = new Map<string, SubtitleFile[]>(videos.map((video) => [video.path, []]));
  /** A pair of .idx and .sub has to keep the same name. */
  const given = new Map<string, string>();
  const used = new Set<string>();
  for (const file of files) {
    if (!SUBTITLES.test(file.path) || foldersOf(file.path).some((folder) => EXTRAS.test(folder.trim()))) continue;
    const stem = stemOf(file.path);
    const info = readRelease(stem);
    const owners = videos.filter((video) => {
      const name = stemOf(video.path);
      // "Title 1" is not the beginning of "Title 10".
      if (stem.toLowerCase().startsWith(name.toLowerCase()) && !/^[\p{L}\p{N}]/u.test(stem.slice(name.length))) return true;
      if (foldersOf(file.path).includes(name)) return true;
      return info.episodes.length > 0 && info.episodes.every((episode) => video.episodes.includes(episode)) && (info.seasons.length === 0 || info.seasons[0] === video.season);
    });
    const owner = owners.length === 1 ? owners[0] : videos.length === 1 && info.episodes.length === 0 ? videos[0] : undefined;
    if (!owner) continue;
    const source = file.path.replace(/\.[^.]*$/, '');
    const tags = tagsOf(stem, stemOf(owner.path));
    let base = given.get(source);
    for (let number = 1; base === undefined; number++) {
      const candidate = `${tags}${number > 1 ? `.${number}` : ''}`;
      if (used.has(`${owner.path}|${candidate}`)) continue;
      used.add(`${owner.path}|${candidate}`);
      given.set(source, candidate);
      base = candidate;
    }
    const language = /^\.([a-z]{2})(?:\.|$)/.exec(tags)?.[1] ?? null;
    result.get(owner.path)!.push({ path: file.path, suffix: base + file.path.slice(file.path.lastIndexOf('.')).toLowerCase(), language });
  }
  return result;
}
