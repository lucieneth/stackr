import type { Episode, Kind, Lang, SeasonSummary, TitleCard, TitleDetail } from '../shared/api.ts';
import { Cache } from './cache.ts';
import type { Settings } from './db.ts';
import { AppError, notFound } from './errors.ts';
import { ask, OutsideError } from './outside.ts';

const LOCALE: Record<Lang, string> = { cs: 'cs-CZ', en: 'en-US' };
const MINUTE = 60_000;

export type BareCard = Omit<TitleCard, 'inLibrary' | 'download'>;
export type BareSeason = Omit<SeasonSummary, 'owned' | 'download'>;
export type BareDetail = Omit<TitleDetail, 'inLibrary' | 'download' | 'seasons'> & { seasons: BareSeason[] };
export type BareEpisode = Omit<Episode, 'owned' | 'download'>;

interface RawTitle {
  id: number;
  media_type?: string;
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  release_date?: string;
  first_air_date?: string;
  poster_path?: string | null;
  vote_average?: number;
  vote_count?: number;
}

interface RawDetail extends RawTitle {
  overview?: string;
  backdrop_path?: string | null;
  genres?: { name: string }[];
  runtime?: number;
  episode_run_time?: number[];
  created_by?: { name: string }[];
  credits?: { cast?: { name: string; character?: string; profile_path?: string | null }[]; crew?: { name: string; job: string }[] };
  external_ids?: { imdb_id?: string | null; tvdb_id?: number | null };
  translations?: { translations?: { iso_639_1: string; data?: { overview?: string; title?: string; name?: string } }[] };
  alternative_titles?: { titles?: { title: string }[]; results?: { title: string }[] };
  seasons?: { season_number: number; name: string; episode_count: number; air_date?: string | null }[];
}

const yearOf = (date: string | null | undefined) => (date && /^\d{4}/.test(date) ? Number(date.slice(0, 4)) : null);

export class Tmdb {
  readonly #settings: Settings;
  readonly #url: string;
  readonly #images: string;
  readonly #cache = new Cache();

  constructor(settings: Settings, url: string, images: string) {
    this.#settings = settings;
    this.#url = url;
    this.#images = images;
  }

  /** Also takes the longer "read access token", people copy either of them. */
  async #ask(key: string, path: string, query: Record<string, string>): Promise<unknown> {
    const search = new URLSearchParams(query);
    const isToken = key.startsWith('eyJ');
    if (!isToken) search.set('api_key', key);
    const answer = await ask(`${this.#url}${path}?${search}`, isToken ? { headers: { authorization: `Bearer ${key}` } } : {}).catch((error: unknown) => {
      throw error instanceof OutsideError ? new AppError(502, 'tmdb-unreachable') : error;
    });
    if (answer.status === 401) throw new AppError(400, 'tmdb-key');
    if (answer.status === 404) throw notFound();
    if (answer.status !== 200) throw new AppError(502, 'tmdb-error', String(answer.status));
    try {
      return JSON.parse(answer.text);
    } catch {
      throw new AppError(502, 'tmdb-error');
    }
  }

  async checkKey(key: string): Promise<void> {
    await this.#ask(key, '/configuration', {});
  }

  #get<T>(path: string, query: Record<string, string>, ttlMs: number): Promise<T> {
    const key = this.#settings.get('tmdb')?.key;
    if (!key) throw new AppError(400, 'tmdb-key');
    return this.#cache.get(`${path}?${new URLSearchParams(query)}`, ttlMs, () => this.#ask(key, path, query) as Promise<T>);
  }

  #image(path: string | null | undefined, size: string): string | null {
    return path ? `${this.#images}/${size}${path}` : null;
  }

  #card(raw: RawTitle, kind: Kind): BareCard {
    return {
      kind,
      id: raw.id,
      title: raw.title ?? raw.name ?? '',
      originalTitle: raw.original_title ?? raw.original_name ?? '',
      year: yearOf(raw.release_date ?? raw.first_air_date),
      poster: this.#image(raw.poster_path, 'w342'),
      rating: raw.vote_count ? Math.round((raw.vote_average ?? 0) * 10) / 10 : null,
    };
  }

  async #list(path: string, query: Record<string, string>, ttlMs: number): Promise<{ page: number; pages: number; items: BareCard[] }> {
    const raw = await this.#get<{ page: number; total_pages: number; results: RawTitle[] }>(path, query, ttlMs);
    // People are in the results too.
    const items = raw.results.flatMap((item) => (item.media_type === 'movie' || item.media_type === 'tv' ? [this.#card(item, item.media_type)] : []));
    return { page: raw.page, pages: raw.total_pages, items };
  }

  search(query: string, page: number, lang: Lang) {
    return this.#list('/search/multi', { query, page: String(page), language: LOCALE[lang], include_adult: 'false' }, 10 * MINUTE);
  }

  trending(lang: Lang) {
    return this.#list('/trending/all/week', { language: LOCALE[lang] }, 60 * MINUTE);
  }

  async detail(kind: Kind, id: number, lang: Lang): Promise<BareDetail> {
    const raw = await this.#get<RawDetail>(`/${kind}/${id}`, { language: LOCALE[lang], append_to_response: 'credits,external_ids,translations' }, 60 * MINUTE);
    const english = raw.translations?.translations?.find((item) => item.iso_639_1 === 'en')?.data?.overview;
    const directors = raw.credits?.crew?.filter((person) => person.job === 'Director') ?? [];
    return {
      ...this.#card(raw, kind),
      overview: raw.overview || english || '',
      backdrop: this.#image(raw.backdrop_path, 'w1280'),
      genres: raw.genres?.map((genre) => genre.name) ?? [],
      runtimeMinutes: raw.runtime || raw.episode_run_time?.[0] || null,
      authors: (kind === 'movie' ? directors : (raw.created_by ?? [])).map((person) => person.name),
      cast: (raw.credits?.cast ?? []).slice(0, 12).map((person) => ({ name: person.name, role: person.character ?? '', photo: this.#image(person.profile_path, 'w185') })),
      imdbId: raw.external_ids?.imdb_id || null,
      tvdbId: raw.external_ids?.tvdb_id || null,
      seasons: (raw.seasons ?? [])
        .filter((season) => season.episode_count > 0)
        .map((season) => ({ number: season.season_number, name: season.name, episodes: season.episode_count, year: yearOf(season.air_date) }))
        // Specials are number 0 and few people look for them.
        .sort((a, b) => (a.number || Infinity) - (b.number || Infinity)),
    };
  }

  /** What the title is called around the world. `search` are the few worth asking for, the best first. */
  async names(kind: Kind, id: number): Promise<{ all: string[]; search: string[] }> {
    const raw = await this.#get<RawDetail>(`/${kind}/${id}`, { language: LOCALE.en, append_to_response: 'translations,alternative_titles' }, 60 * MINUTE);
    const translations = raw.translations?.translations ?? [];
    const inLanguage = (code: string) => translations.flatMap((item) => (item.iso_639_1 === code ? [item.data?.title || item.data?.name || ''] : []));
    const main = [raw.title ?? raw.name ?? '', raw.original_title ?? raw.original_name ?? '', ...inLanguage('en').slice(0, 1), ...inLanguage('cs')];
    const others = translations.map((item) => item.data?.title || item.data?.name || '');
    const alternative = [...(raw.alternative_titles?.titles ?? []), ...(raw.alternative_titles?.results ?? [])].map((item) => item.title);
    const clean = (names: string[]) => [...new Map(names.filter(Boolean).map((name) => [name.toLowerCase(), name])).values()];
    return { all: clean([...main, ...others, ...alternative]), search: clean(main) };
  }

  async season(id: number, number: number, lang: Lang): Promise<BareEpisode[]> {
    interface Raw {
      episodes?: { episode_number: number; name?: string; overview?: string; air_date?: string | null; runtime?: number | null }[];
    }
    const raw = await this.#get<Raw>(`/tv/${id}/season/${number}`, { language: LOCALE[lang] }, 60 * MINUTE);
    return (raw.episodes ?? []).map((episode) => ({
      number: episode.episode_number,
      title: episode.name ?? '',
      overview: episode.overview ?? '',
      airDate: episode.air_date || null,
      runtimeMinutes: episode.runtime || null,
    }));
  }
}
