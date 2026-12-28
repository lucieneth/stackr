import type { Kind, Origin, ReleaseWarning, Resolution } from '../shared/api.ts';

/** Everything a release name says about what is inside. All of it is a guess until the files are here. */
export interface ReleaseInfo {
  /** The part of the name before the first technical word. */
  title: string;
  year: number | null;
  resolution: Resolution | null;
  origin: Origin | null;
  codec: string | null;
  hdr: string[];
  audio: string | null;
  /** Codes of languages, 'multi' when the name only says there are more. Empty when it says nothing. */
  languages: string[];
  subtitles: string[];
  seasons: number[];
  /** Empty means whole seasons. */
  episodes: number[];
  /** A pack of the whole series that doesn't say which seasons. */
  complete: boolean;
  /** Daily shows are numbered by the day. */
  airDate: string | null;
}

/** Removes accents and keeps the length, so that positions still fit. */
const plain = (value: string) => value.replace(/[^\x00-\x7f]/g, (char) => char.normalize('NFD')[0]!);

const RESOLUTIONS: [RegExp, Resolution][] = [
  [/\b2160[pi]?\b/i, '2160p'],
  [/\b1080[pi]?\b/i, '1080p'],
  [/\b720p\b/i, '720p'],
  [/\b576[pi]\b/i, '576p'],
  [/\b480[pi]\b/i, '480p'],
  [/\b(?:3840|4096) ?x ?\d{3,4}\b/i, '2160p'],
  [/\b19[0-9]{2} ?x ?\d{3,4}\b/i, '1080p'],
  [/\b12[0-9]{2} ?x ?\d{3}\b/i, '720p'],
  [/\b(?:4K|UHD)\b/i, '2160p'],
  [/\b(?:Full ?HD|FHD)\b/i, '1080p'],
];

const ORIGINS: [RegExp, Origin][] = [
  [/\b(?:HD-?CAM|CAM-?Rip)\b/i, 'CAM'],
  [/\bCAM\b/, 'CAM'],
  [/\b(?:HD-?TS|TELESYNC)\b/i, 'Telesync'],
  [/\bTS(?:Rip)?\b/, 'Telesync'],
  [/\b(?:HD-?TC|TELECINE)\b/i, 'Telecine'],
  [/\b(?:DVD|BD|WEB)?-?SCR(?:EENER)?\b/, 'Screener'],
  [/\b(?:DVDSCR|SCREENER)\b/i, 'Screener'],
  [/\b(?:BD|BluRay)?[ -]?REMUX\b/i, 'Remux'],
  [/\b(?:Blu-? ?Ray|BD-?Rip|BR-?Rip|BD(?:25|50|66|100)|BDMV)\b/i, 'BluRay'],
  [/\bWEB-? ?Rip\b/i, 'WEBRip'],
  [/\bWEB(?:-? ?DL)?\b/, 'WEB-DL'],
  [/\bWEB-? ?DL\b/i, 'WEB-DL'],
  [/\b(?:HDTV|HDTV-?Rip)\b/i, 'HDTV'],
  [/\b(?:DVD-?Rip|DVD-?R|DVD[59]|DVD)\b/i, 'DVD'],
  [/\b(?:TV-?Rip|SAT-?Rip|DVB-?Rip|DSR|PDTV|SDTV|VHS-?Rip)\b/i, 'TV'],
];

const CODECS: [RegExp, string][] = [
  [/\b(?:[xh][ .]?265|HEVC)\b/i, 'HEVC'],
  [/\b(?:[xh][ .]?264|AVC)\b/i, 'H.264'],
  [/\bAV1\b/i, 'AV1'],
  [/\b(?:XviD|DivX)\b/i, 'XviD'],
  [/\bMPEG-?2\b/i, 'MPEG-2'],
  [/\bVP9\b/i, 'VP9'],
  [/\bVC-?1\b/i, 'VC-1'],
];

const HDR: [RegExp, string][] = [
  [/\b(?:DoVi|Dolby ?Vision)\b/i, 'Dolby Vision'],
  [/\bDV\b/, 'Dolby Vision'],
  [/\bHDR10(?:\+|P(?:lus)?\b)/i, 'HDR10+'],
  [/\bHDR(?:10)?\b(?!\+)/i, 'HDR10'],
  [/\bHLG\b/, 'HLG'],
];

const AUDIO: [RegExp, string][] = [
  [/\bTrueHD/i, 'TrueHD'],
  [/\bDTS[ -]?X\b/i, 'DTS:X'],
  [/\bDTS[ -]?HD/i, 'DTS-HD'],
  [/\bDTS/i, 'DTS'],
  [/\b(?:DDP|DD\+|E-?AC-?3)/i, 'DD+'],
  [/\b(?:DD(?=[ \d])|AC-?3)/, 'DD'],
  [/\bFLAC/i, 'FLAC'],
  [/\bL?PCM/, 'PCM'],
  [/\bAAC/i, 'AAC'],
  [/\bOPUS/i, 'Opus'],
  [/\bMP3\b/i, 'MP3'],
];

/** Short codes count only in capitals, otherwise every "it" would be Italian. */
const CODES: Record<string, string> = {
  CZ: 'cs', CZE: 'cs', CES: 'cs', CS: 'cs',
  SK: 'sk', SVK: 'sk', SLO: 'sk', SLK: 'sk',
  EN: 'en', ENG: 'en', DE: 'de', GER: 'de', DEU: 'de', PL: 'pl', POL: 'pl',
  FR: 'fr', FRE: 'fr', FRA: 'fr', VF: 'fr', VFF: 'fr', VFQ: 'fr', VF2: 'fr', ES: 'es', SPA: 'es', ESP: 'es', IT: 'it', ITA: 'it',
  HU: 'hu', HUN: 'hu', RU: 'ru', RUS: 'ru', UA: 'uk', UKR: 'uk', JP: 'ja', JPN: 'ja', JAP: 'ja', KOR: 'ko', KO: 'ko', CHI: 'zh', CHN: 'zh', CHS: 'zh', CHT: 'zh',
  PT: 'pt', POR: 'pt', NL: 'nl', DUT: 'nl', SWE: 'sv', NOR: 'no', DAN: 'da', FIN: 'fi', TUR: 'tr', HIN: 'hi', RO: 'ro', ROM: 'ro',
};
const WORDS: Record<string, string> = {
  czech: 'cs', cesky: 'cs', cestina: 'cs', ceske: 'cs', slovak: 'sk', slovensky: 'sk', slovencina: 'sk', slovenske: 'sk', english: 'en', anglicky: 'en', anglictina: 'en', anglicke: 'en',
  german: 'de', deutsch: 'de', polish: 'pl', french: 'fr', truefrench: 'fr', spanish: 'es', castellano: 'es', latino: 'es', italian: 'it', hungarian: 'hu',
  russian: 'ru', ukrainian: 'uk', japanese: 'ja', korean: 'ko', chinese: 'zh', portuguese: 'pt', dutch: 'nl', swedish: 'sv', norwegian: 'no', danish: 'da',
  finnish: 'fi', turkish: 'tr', hindi: 'hi', romanian: 'ro',
};
const KNOWN = new Set([...Object.values(CODES), ...Object.values(WORDS)]);

/** Reads a language from a tag in a file or from a word in its name. */
export function languageOf(tag: string): string | null {
  const word = plain(tag).toLowerCase().split('-')[0]!;
  const known = word.length === 2 && KNOWN.has(word) ? word : (WORDS[word] ?? CODES[word.toUpperCase()]);
  if (known) return known;
  if (!/^[a-z]{2,3}$/.test(word) || /^(?:und|mul|zxx|mis)$/.test(word)) return null;
  // Knows the pairs like "swe" and "sv".
  const { language } = new Intl.Locale(word);
  return language.length === 2 ? language : null;
}

/** These mean a language even among the words of the title. */
const SURE = new Set(['CZ', 'SK', 'CZE', 'SVK']);
const MULTI = /^(?:multi\d*|dual)$/i;
const SUBS = /^(?:subs?|subtitles?|subbed|tit|titulky|titulkami|titulkem|titles)$/i;
const DUBS = /^(?:dab|dabing|dabbing|dub|dubbed|dubbing|audio|zvuk|lektor)$/i;
const BETWEEN = /^(?:forced|full|a|and|hc|soft|hard)$/i;

const NEXT_YEAR = () => new Date().getFullYear() + 1;

const range = (from: number, to: number) => (to >= from && to - from < 400 ? Array.from({ length: to - from + 1 }, (_, i) => from + i) : [from, to]);
const unique = <T>(items: T[]) => [...new Set(items)];

interface Coverage {
  at: number;
  seasons: number[];
  episodes: number[];
  complete: boolean;
  airDate: string | null;
}

const SEASON_WORD = '(?:season|serie|series|sezona|sezony|rada|staffel|saison|temporada)';

function readCoverage(text: string): Coverage | null {
  const found = (match: RegExpExecArray, part: Partial<Coverage>): Coverage => ({ at: match.index, seasons: [], episodes: [], complete: false, airDate: null, ...part });
  let match = /\bS(\d{1,2}) ?E(\d{1,3})((?: ?- ?E\d{1,3}| ?E\d{1,3}|-\d{1,3})*)\b/i.exec(text);
  if (match) {
    const more = (match[3]!.match(/\d+/g) ?? []).map(Number);
    const first = Number(match[2]);
    const episodes = more.length === 1 && match[3]!.includes('-') ? range(first, more[0]!) : [first, ...more];
    return found(match, { seasons: [Number(match[1])], episodes: unique(episodes) });
  }
  match = /\b(\d{1,2})x(\d{2,3})(?: ?- ?(?:\d{1,2}x)?(\d{2,3}))?\b/i.exec(text);
  if (match) return found(match, { seasons: [Number(match[1])], episodes: match[3] ? range(Number(match[2]), Number(match[3])) : [Number(match[2])] });

  match = /\b(19\d\d|20\d\d)[ -](0[1-9]|1[0-2])[ -](0[1-9]|[12]\d|3[01])\b/.exec(text);
  if (match) return found(match, { airDate: `${match[1]}-${match[2]}-${match[3]}` });

  // "1. série 5. díl"; the dots are spaces by now.
  match = new RegExp(`\\b(\\d{1,2}) {1,2}${SEASON_WORD}[ ,-]+(\\d{1,3}) {1,2}(?:dil|epizoda|episode)\\b`, 'i').exec(text);
  if (match) return found(match, { seasons: [Number(match[1])], episodes: [Number(match[2])] });
  match = new RegExp(`\\b${SEASON_WORD} ?(\\d{1,2})[ ,-]+(?:dil|epizoda|episode|ep|e) ?(\\d{1,3})\\b`, 'i').exec(text);
  if (match) return found(match, { seasons: [Number(match[1])], episodes: [Number(match[2])] });

  match = /\bS(\d{1,2}) ?- ?S?(\d{1,2})\b/i.exec(text) ?? new RegExp(`\\b(?:seasons?|serie|series|sezony|rada) ?(\\d{1,2}) ?(?:-|to|az) ?(\\d{1,2})\\b`, 'i').exec(text) ?? new RegExp(`\\b(\\d{1,2}) ?- ?(\\d{1,2}) {1,2}${SEASON_WORD}\\b`, 'i').exec(text);
  if (match) return found(match, { seasons: range(Number(match[1]), Number(match[2])) });
  match = /\bS(\d{1,2})\b/i.exec(text) ?? new RegExp(`\\b${SEASON_WORD} ?(\\d{1,2})\\b`, 'i').exec(text) ?? new RegExp(`\\b(\\d{1,2}) {1,2}${SEASON_WORD}\\b`, 'i').exec(text);
  if (match) return found(match, { seasons: [Number(match[1])] });

  match = /\b(?:complete|komplet|kompletni|integrale|all seasons)\b/i.exec(text);
  return match && match.index > 0 ? found(match, { complete: true }) : null;
}

function readLanguages(text: string, titleEnd: number): { languages: string[]; subtitles: string[] } {
  type Token = { type: 'lang'; code: string } | { type: 'sub' | 'dub' | 'between' | 'other' };
  const tokens: Token[] = [];
  const subtitles: string[] = [];
  // "CZtit" and "EngSubs" are two words, "DTS-ES" is no Spanish.
  const spaced = text
    .replace(/\bDTS[ -]ES\b/g, (found) => 'x'.repeat(found.length))
    .replace(/\b(cz|cze|sk|en|eng|kor|nl|fr|pl|ger|ita|multi)(subs?|tit(?:ulky)?|dab(?:ing)?|dub(?:bed)?|audio)\b/gi, (_, code: string, word: string) => `${code.toLowerCase() === 'multi' ? code : code.toUpperCase()}\n${word}`);
  // A glued pair is one character longer now, which matters only right at the end of the title.
  for (const match of spaced.matchAll(/[A-Za-z0-9]+/g)) {
    const word = match[0];
    const inTitle = match.index < titleEnd;
    const code = SURE.has(word) ? CODES[word] : inTitle ? undefined : (CODES[word] ?? WORDS[word.toLowerCase()] ?? (MULTI.test(word) ? 'multi' : undefined));
    if (/^(?:vostfr|subfrench)$/i.test(word)) subtitles.push('fr');
    if (code) tokens.push({ type: 'lang', code });
    else if (SUBS.test(word)) tokens.push({ type: 'sub' });
    else if (DUBS.test(word)) tokens.push({ type: 'dub' });
    else tokens.push({ type: BETWEEN.test(word) ? 'between' : 'other' });
  }

  const taken = new Set<number>();
  /** Languages right next to the word for subtitles. A language that comes twice is once the sound and once the subtitles. */
  const neighbours = (from: number, step: 1 | -1) => {
    const result: number[] = [];
    const codes = new Set<string>();
    for (let i = from + step; i >= 0 && i < tokens.length; i += step) {
      const token = tokens[i]!;
      if (token.type === 'between') continue;
      if (token.type !== 'lang' || codes.has(token.code) || taken.has(i)) break;
      codes.add(token.code);
      result.push(i);
    }
    return result;
  };
  tokens.forEach((token, i) => {
    if (token.type !== 'sub') return;
    const before = neighbours(i, -1);
    const after = neighbours(i, 1);
    const soundAfter = after.length > 0 && tokens[after.at(-1)! + 1]?.type === 'dub';
    // "ITA ENG SUB ITA" lists the subtitles behind the word, "CZ EN titulky" in front of it.
    for (const index of after.length > 0 && !soundAfter ? after : before) {
      taken.add(index);
      subtitles.push((tokens[index] as { code: string }).code);
    }
  });
  const languages = tokens.flatMap((token, i) => (token.type === 'lang' && !taken.has(i) ? [token.code] : []));
  return { languages: unique(languages), subtitles: unique(subtitles) };
}

export function readRelease(name: string): ReleaseInfo {
  // A tag of the site or group in front is not a part of the title.
  const bare = name.normalize('NFC').replace(/^\s*(?:\[[^\]]*\]\s*)+(?=\S)/, '');
  const text = plain(bare.replace(/[._]/g, ' '));

  const markers: number[] = [];
  const first = <T>(table: [RegExp, T][]): T | null => {
    for (const [pattern, value] of table) {
      const at = text.search(pattern);
      // A film can be called "Cam", but it can't start with its resolution.
      if (at > 0) {
        markers.push(at);
        return value;
      }
    }
    return null;
  };

  const coverage = readCoverage(text);
  if (coverage) markers.push(coverage.at);
  const resolution = first(RESOLUTIONS);
  const origin = first(ORIGINS);
  const codec = first(CODECS);
  const sound = first(AUDIO);
  const hdr = unique(HDR.flatMap(([pattern, value]) => (text.search(pattern) > 0 ? [value] : [])));
  const limit = Math.min(...markers, text.length);
  // "Wonder Woman 1984 2020": the last one is the year of the film, but only among those before the technical words.
  const years = [...text.matchAll(/\b(?:19|20)\d\d\b/g)].filter((match) => match.index > 0 && Number(match[0]) <= NEXT_YEAR() && match.index !== (coverage?.airDate ? coverage.at : -1));
  const year = years.filter((match) => match.index < limit).at(-1) ?? years[0];
  const titleEnd = Math.min(limit, year?.index ?? text.length);

  const channels = /(?<!\d)([1257])[. ]([012])(?!\d)(?=[^\d]|$)/.exec(bare.slice(sound ? Math.max(0, titleEnd) : bare.length));
  const audio = [sound, /\bAtmos\b/i.test(text) ? 'Atmos' : null, sound && channels ? `${channels[1]}.${channels[2]}` : null].filter(Boolean).join(' ');

  return {
    title: bare.slice(0, titleEnd).replace(/[._]/g, ' ').replace(/[\s([{/|-]+$/, '').trim(),
    year: year ? Number(year[0]) : null,
    resolution,
    origin,
    codec,
    hdr,
    audio: audio || null,
    ...readLanguages(text, titleEnd),
    seasons: coverage?.seasons ?? [],
    episodes: coverage?.episodes ?? [],
    complete: coverage?.complete ?? false,
    airDate: coverage?.airDate ?? null,
  };
}

/** What somebody is looking for. */
export interface Wanted {
  kind: Kind;
  names: string[];
  year: number | null;
  runtimeMinutes: number | null;
  season: number | null;
  episode: number | null;
  airDate: string | null;
  /** Number of episodes by number of season. */
  seasonSizes: Map<number, number>;
}

const LETTERS: Record<string, string> = { ł: 'l', ø: 'o', ß: 'ss', æ: 'ae', đ: 'd', œ: 'oe', '&': ' and ' };

export const wordsOf = (value: string): string[] =>
  value
    .toLowerCase()
    .replace(/[łøßæđœ&]/g, (char) => LETTERS[char]!)
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/['’`´]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Words around a title that don't make it a different title. */
const HARMLESS = new Set(
  'aka the a an and i film movie serial series tv cz cze sk svk en eng cs us uk au nz dabing dab dub dubbed tit titulky sub subs extended remastered remaster uncut unrated imax directors director s cut edition version special theatrical final open matte complete komplet kompletni proper repack mini miniseries dokument'.split(' '),
);

/** Whether the title is one of the names, or several of them next to each other. */
export function sameTitle(title: string, names: string[]): boolean {
  let words = wordsOf(title);
  const known = names.map(wordsOf).filter((name) => name.length > 0);
  if (known.some((name) => name.join('') === words.join(''))) return true;
  let matched = false;
  for (const name of known.sort((a, b) => b.length - a.length)) {
    for (let i = 0; i + name.length <= words.length; i++) {
      if (!name.every((word, j) => words[i + j] === word)) continue;
      // The gap stays, otherwise the words around it could make up a name together.
      words = [...words.slice(0, i), '', ...words.slice(i + name.length)];
      matched = true;
    }
  }
  return matched && words.every((word) => word === '' || HARMLESS.has(word));
}

/** Megabytes for a minute under which it can hardly be what the name says. */
const LEAST_MB: Record<Resolution, number> = { '2160p': 15, '1080p': 5, '720p': 2.5, '576p': 1.2, '480p': 1.2 };

/** How many episodes are inside, null when nobody knows. */
export function episodeCount(info: ReleaseInfo, wanted: Wanted): number | null {
  if (wanted.kind === 'movie') return null;
  if (info.airDate) return 1;
  if (info.episodes.length > 0) return info.episodes.length;
  const sizes = info.complete ? [...wanted.seasonSizes].flatMap(([season, size]) => (season > 0 ? [size] : [])) : info.seasons.map((season) => wanted.seasonSizes.get(season) ?? 0);
  return sizes.length > 0 && sizes.every((size) => size > 0) ? sizes.reduce((sum, size) => sum + size, 0) : null;
}

export function warningsFor(info: ReleaseInfo, size: number | null, seeders: number | null, wanted: Wanted): ReleaseWarning[] {
  const warnings: ReleaseWarning[] = [];
  // In "Wonder Woman 1984" the year belongs to the title.
  const yearInTitle = info.year !== null && sameTitle(`${info.title} ${info.year}`, wanted.names) && !sameTitle(info.title, wanted.names);
  const year = yearInTitle ? null : info.year;
  const isSeries = info.seasons.length > 0 || info.airDate !== null;
  let same = yearInTitle || sameTitle(info.title, wanted.names);
  if (wanted.kind === 'movie') {
    // Festivals and cinemas can be a year apart.
    if (isSeries || (year !== null && wanted.year !== null && Math.abs(year - wanted.year) > 1)) same = false;
  }
  if (!same) warnings.push('other-title');

  if (wanted.kind === 'tv') {
    const { season, episode } = wanted;
    if (info.airDate) {
      if (episode !== null && info.airDate !== wanted.airDate) warnings.push('other-episode');
    } else if (!info.complete && info.seasons.length === 0) warnings.push('unclear-episode');
    else if (season !== null && !info.complete && !info.seasons.includes(season)) warnings.push('other-episode');
    else if (episode !== null && info.episodes.length > 0 && !info.episodes.includes(episode)) warnings.push('other-episode');
  }

  const parts = wanted.kind === 'movie' ? 1 : episodeCount(info, wanted);
  if (size !== null && wanted.runtimeMinutes && parts) {
    const least = info.resolution ? LEAST_MB[info.resolution] : 1.2;
    const saving = info.codec === 'HEVC' || info.codec === 'AV1' ? 0.6 : 1;
    if (size / 1_000_000 / (wanted.runtimeMinutes * parts) < least * saving) warnings.push('too-small');
  }
  if (info.origin === 'CAM' || info.origin === 'Telesync' || info.origin === 'Telecine' || info.origin === 'Screener') warnings.push('cam');
  if (seeders === 0) warnings.push('no-seeders');
  return warnings;
}
