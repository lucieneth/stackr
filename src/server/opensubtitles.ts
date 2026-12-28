import { open } from 'node:fs/promises';
import type { Kind } from '../shared/api.ts';
import type { Settings, SettingValues } from './db.ts';
import { AppError } from './errors.ts';
import { guardedGet, HomeAddressError } from './guarded.ts';
import { ask, OutsideError, type OutsideAnswer } from './outside.ts';
import { APP_VERSION } from './version.ts';

type Login = Pick<SettingValues['opensubtitles'], 'apiKey' | 'name' | 'password'>;

const OFFICIAL = 'https://api.opensubtitles.com/api/v1';
const TOKEN_MS = 12 * 60 * 60 * 1000;
const HASH_PART = 64 * 1024;
/** Longer than any real subtitles. */
const MOST_BYTES = 5 * 1024 * 1024;

export interface SubtitleQuery {
  kind: Kind;
  /** Of the film or of the whole series. */
  imdbId: string | null;
  tmdbId: number;
  season: number | null;
  episode: number | null;
  languages: string[];
  /** Finds subtitles made for exactly this file. */
  hash: string | null;
}

/** Subtitles that OpenSubtitles has for a film or an episode. */
export interface FoundSubtitle {
  fileId: number;
  language: string;
  release: string;
  /** Made for exactly this file. */
  exact: boolean;
  hearingImpaired: boolean;
  /** Only the parts in a foreign language. */
  foreignOnly: boolean;
  /** Translated by a machine. */
  machine: boolean;
  downloads: number;
}

interface RawSubtitle {
  attributes?: {
    language?: string | null;
    release?: string | null;
    hearing_impaired?: boolean;
    foreign_parts_only?: boolean;
    ai_translated?: boolean;
    machine_translated?: boolean;
    moviehash_match?: boolean;
    download_count?: number;
    feature_details?: { imdb_id?: number | null; parent_imdb_id?: number | null; season_number?: number | null; episode_number?: number | null } | null;
    files?: { file_id?: number }[];
  };
}

/** Some languages have more versions there. */
const THERE: Record<string, string[]> = { pt: ['pt-br', 'pt-pt'], zh: ['zh-cn', 'zh-tw'] };
const imdbNumber = (id: string | null) => Number(/^tt(\d+)$/.exec(id ?? '')?.[1] ?? 0) || null;

/** The size and the sum of both ends of a file, the way OpenSubtitles recognises videos. */
export async function hashOf(name: string): Promise<string | null> {
  const file = await open(name, 'r');
  try {
    const { size } = await file.stat();
    if (size < 2 * HASH_PART) return null;
    let sum = BigInt(size);
    for (const start of [0, size - HASH_PART]) {
      const part = Buffer.alloc(HASH_PART);
      const { bytesRead } = await file.read(part, 0, HASH_PART, start);
      if (bytesRead !== HASH_PART) return null;
      for (let at = 0; at < HASH_PART; at += 8) sum += part.readBigUInt64LE(at);
    }
    return BigInt.asUintN(64, sum).toString(16).padStart(16, '0');
  } finally {
    await file.close();
  }
}

function jsonOf(answer: OutsideAnswer): Record<string, unknown> {
  try {
    const value = JSON.parse(answer.text) as unknown;
    if (value && typeof value === 'object') return value as Record<string, unknown>;
  } catch {
    // Reported below.
  }
  throw new AppError(502, 'opensubtitles-error', String(answer.status));
}

/** Asks OpenSubtitles.com. Searching is free, downloads are counted for each day. */
export class OpenSubtitles {
  readonly #settings: Settings;
  readonly #base: string;
  readonly #allowLocal: boolean;
  #session: { token: string; base: string; login: string; until: number } | null = null;

  constructor(settings: Settings, base: string, allowLocal: boolean) {
    this.#settings = settings;
    this.#base = base.replace(/\/+$/, '');
    this.#allowLocal = allowLocal;
  }

  #setup(): Login {
    const setup = this.#settings.get('opensubtitles');
    if (!setup) throw new AppError(400, 'opensubtitles-missing');
    return setup;
  }

  async #call(base: string, path: string, login: Login, options: { method?: 'POST'; body?: unknown; token?: string } = {}): Promise<OutsideAnswer> {
    const headers: Record<string, string> = { 'api-key': login.apiKey, 'user-agent': `Stackr v${APP_VERSION}`, accept: 'application/json' };
    if (options.token) headers['authorization'] = `Bearer ${options.token}`;
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    // The key and the password must not follow a redirect to somewhere else.
    const answer = await ask(base + path, { method: options.method ?? 'GET', headers, ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }), follow: false, timeoutMs: 20_000 }).catch((error: unknown) => {
      throw error instanceof OutsideError ? new AppError(502, 'opensubtitles-unreachable') : error;
    });
    if (answer.status === 403) throw new AppError(400, 'opensubtitles-key');
    if (answer.status === 429) throw new AppError(503, 'opensubtitles-busy');
    return answer;
  }

  /** Signs in. Used to try new settings too, so it doesn't depend on what is saved. */
  async signIn(login: Login): Promise<{ token: string; base: string }> {
    const answer = await this.#call(this.#base, '/login', login, { method: 'POST', body: { username: login.name, password: login.password } });
    if (answer.status === 400 || answer.status === 401) throw new AppError(400, 'opensubtitles-login');
    if (answer.status !== 200) throw new AppError(502, 'opensubtitles-error', String(answer.status));
    const { token, base_url: host } = jsonOf(answer);
    if (typeof token !== 'string' || !token) throw new AppError(502, 'opensubtitles-error', 'token');
    // Paying members get another server. Nothing else may receive the key.
    const isOwn = this.#base === OFFICIAL && typeof host === 'string' && /^[a-z0-9-]+\.opensubtitles\.com$/i.test(host);
    return { token, base: isOwn ? `https://${host}/api/v1` : this.#base };
  }

  async #token(login: Login): Promise<{ token: string; base: string }> {
    const key = JSON.stringify([login.apiKey, login.name, login.password]);
    if (this.#session?.login === key && this.#session.until > Date.now()) return this.#session;
    this.#session = { ...(await this.signIn(login)), login: key, until: Date.now() + TOKEN_MS };
    return this.#session;
  }

  /** The token can end sooner than expected, so it is worth one more try. */
  async #signed(login: Login, path: string, options: { method?: 'POST'; body?: unknown }): Promise<OutsideAnswer> {
    for (let again = false; ; again = true) {
      const { token, base } = await this.#token(login);
      const answer = await this.#call(base, path, login, { ...options, token });
      if (answer.status !== 401) return answer;
      this.#session = null;
      if (again) throw new AppError(400, 'opensubtitles-login');
    }
  }

  async search(query: SubtitleQuery): Promise<FoundSubtitle[]> {
    const imdb = imdbNumber(query.imdbId);
    const parent = query.kind === 'tv' ? 'parent_' : '';
    const params: Record<string, string> = {
      languages: query.languages.flatMap((code) => THERE[code] ?? [code]).sort().join(','),
      ...(imdb ? { [`${parent}imdb_id`]: String(imdb) } : { [`${parent}tmdb_id`]: String(query.tmdbId) }),
      ...(query.season === null ? {} : { season_number: String(query.season) }),
      ...(query.episode === null ? {} : { episode_number: String(query.episode) }),
      ...(query.hash ? { moviehash: query.hash } : {}),
    };
    // Anything else than this order gets a redirect.
    const text = Object.keys(params).sort().map((key) => `${key}=${encodeURIComponent(params[key]!).replaceAll('%2C', ',')}`).join('&');
    const answer = await this.#signed(this.#setup(), `/subtitles?${text}`, {});
    if (answer.status !== 200) throw new AppError(502, 'opensubtitles-error', String(answer.status));
    const { data } = jsonOf(answer);
    if (!Array.isArray(data)) throw new AppError(502, 'opensubtitles-error', 'data');
    return (data as RawSubtitle[]).flatMap(({ attributes: item }) => {
      const fileId = item?.files?.[0]?.file_id;
      const language = item?.language?.toLowerCase().split('-')[0];
      // More files are parts of a film cut into pieces, and those don't fit to one video.
      if (!item || !Number.isInteger(fileId) || !language || !query.languages.includes(language) || item.files!.length > 1) return [];
      const about = item.feature_details ?? {};
      const id = query.kind === 'tv' ? about.parent_imdb_id : about.imdb_id;
      if (imdb && id && id !== imdb) return [];
      if (query.season !== null && (about.season_number ?? query.season) !== query.season) return [];
      if (query.episode !== null && (about.episode_number ?? query.episode) !== query.episode) return [];
      return [
        {
          fileId: fileId!,
          language,
          release: String(item.release ?? '').trim().slice(0, 300),
          exact: item.moviehash_match === true,
          hearingImpaired: item.hearing_impaired === true,
          foreignOnly: item.foreign_parts_only === true,
          machine: item.ai_translated === true || item.machine_translated === true,
          downloads: Number(item.download_count) || 0,
        },
      ];
    });
  }

  /** Takes one from the daily allowance. */
  async download(fileId: number): Promise<{ data: Buffer; remaining: number | null }> {
    const answer = await this.#signed(this.#setup(), '/download', { method: 'POST', body: { file_id: fileId, sub_format: 'srt' } });
    if (answer.status === 406) {
      const reset = Date.parse(String(jsonOf(answer)['reset_time_utc']));
      throw new AppError(503, 'opensubtitles-limit', Number.isNaN(reset) ? undefined : new Date(reset).toISOString());
    }
    if (answer.status !== 200) throw new AppError(502, 'opensubtitles-error', String(answer.status));
    const { link, remaining } = jsonOf(answer);
    if (typeof link !== 'string') throw new AppError(502, 'opensubtitles-error', 'link');
    const file = await guardedGet(link, { allowLocal: this.#allowLocal, timeoutMs: 30_000, maxBytes: MOST_BYTES }).catch((error: unknown) => {
      throw error instanceof OutsideError || error instanceof HomeAddressError ? new AppError(502, 'opensubtitles-unreachable') : error;
    });
    if (!('body' in file) || file.status !== 200) throw new AppError(502, 'opensubtitles-error', 'body' in file ? String(file.status) : 'link');
    return { data: file.body, remaining: typeof remaining === 'number' ? remaining : null };
  }
}
