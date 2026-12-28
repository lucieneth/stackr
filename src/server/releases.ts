import { randomBytes } from 'node:crypto';
import type { Kind, Lang, Peers, Release, ReleaseCheck, SearchEvent } from '../shared/api.ts';
import type { Settings } from './db.ts';
import { AppError } from './errors.ts';
import { guardedGet, HomeAddressError } from './guarded.ts';
import { OutsideError } from './outside.ts';
import { episodeCount, readRelease, warningsFor, wordsOf, type ReleaseInfo, type Wanted } from './release.ts';
import type { Site, Sites } from './sites.ts';
import { type FeedItem, type OpenSource, type Sources } from './sources.ts';
import type { Tmdb } from './tmdb.ts';
import { readMagnet, readTorrent, type Torrent } from './torrent.ts';
import { askTrackers, type Shared } from './trackers.ts';

const KEEP_MS = 2 * 60 * 60_000;
const KEEP_COUNT = 5000;
const PER_SOURCE = 300;

export interface Target {
  kind: Kind;
  id: number;
  season: number | null;
  episode: number | null;
}

/** What the server remembers about a release somebody has on the screen. */
export interface Held {
  release: Release;
  info: ReleaseInfo;
  target: Target;
  item: FeedItem;
  /** Where the source is, its torrents may be at home too. */
  sourceOrigin: string;
  sourceName: string;
  site: Site | null;
  torrent: Torrent | null;
  /** The file itself, qBittorrent gets exactly this. */
  file: Buffer | null;
  loading: Promise<Torrent> | null;
  expires: number;
}

type Query = Record<string, string>;

/** Values that go through a channel: many sources put them in, one answer takes them out. */
class Channel<T> {
  readonly #items: T[] = [];
  #wake: (() => void) | null = null;
  #closed = false;

  put(item: T): void {
    this.#items.push(item);
    this.#wake?.();
  }

  close(): void {
    this.#closed = true;
    this.#wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<T> {
    for (;;) {
      while (this.#items.length > 0) yield this.#items.shift()!;
      if (this.#closed) return;
      await new Promise<void>((resolve) => (this.#wake = resolve));
      this.#wake = null;
    }
  }
}

const pad = (value: number) => String(value).padStart(2, '0');

/** Numbers of the title first, they can't be mistaken. Names are for sources that know no numbers. */
export function queriesFor(source: OpenSource, target: Target, wanted: Wanted, searchNames: string[], ids: { imdbId: string | null; tvdbId: number | null }): { byId: Query[]; byName: Query[] } {
  const abilities = source.abilities;
  const { kind, season, episode } = target;
  const category = { cat: kind === 'movie' ? '2000' : '5000', limit: '100' };
  const known: Query = {};
  const offered = (kind === 'movie' ? abilities?.movieIds : abilities?.tvIds) ?? [];
  if (offered.includes('imdbid') && ids.imdbId) known['imdbid'] = ids.imdbId;
  if (offered.includes('tmdbid')) known['tmdbid'] = String(target.id);
  if (offered.includes('tvdbid') && ids.tvdbId) known['tvdbid'] = String(ids.tvdbId);
  // One number is enough, and more of them confuse some sites.
  const [best] = ['tvdbid', 'imdbid', 'tmdbid'].filter((name) => name in known);

  // Sites rarely search well with accents or punctuation.
  const names = [...new Map(searchNames.map((name) => [wordsOf(name).join(' '), wordsOf(name).join(' ')])).values()].filter(Boolean).slice(0, 3);
  if (kind === 'movie') {
    return {
      byId: best ? [{ t: 'movie', [best]: known[best]!, ...category }] : [],
      byName: names.map((name) => ({ t: 'search', q: wanted.year ? `${name} ${wanted.year}` : name, ...category })),
    };
  }

  const place = (withEpisode: boolean): Query => ({ ...(season !== null ? { season: String(season) } : {}), ...(withEpisode && episode !== null ? { ep: String(episode) } : {}) });
  const code = (withEpisode: boolean) => `${season !== null ? ` S${pad(season)}` : ''}${withEpisode && episode !== null ? `E${pad(episode)}` : ''}`;
  // A single episode can also come in a pack of the season.
  const scopes = episode !== null ? [true, false] : [false];
  return {
    byId: best ? scopes.map((withEpisode) => ({ t: 'tvsearch', [best]: known[best]!, ...place(withEpisode), ...category })) : [],
    byName: [
      ...names.slice(0, 2).flatMap((name) => scopes.map((withEpisode) => (abilities?.tvSearch ? { t: 'tvsearch', q: name, ...place(withEpisode), ...category } : { t: 'search', q: `${name}${code(withEpisode)}`, ...category }))),
      // Czech sites write "1. série" and no search for S01 finds that.
      ...names.slice(-1).map((name) => ({ t: 'search', q: name, ...category })),
    ],
  };
}

export class Releases {
  readonly #settings: Settings;
  readonly #sources: Sources;
  readonly #sites: Sites;
  readonly #tmdb: Tmdb;
  readonly #allowLocal: boolean;
  readonly #held = new Map<string, Held>();

  constructor(settings: Settings, sources: Sources, sites: Sites, tmdb: Tmdb, allowLocal: boolean) {
    this.#settings = settings;
    this.#sites = sites;
    this.#sources = sources;
    this.#tmdb = tmdb;
    this.#allowLocal = allowLocal;
  }

  get verifyPeers(): boolean {
    return this.#settings.get('options')?.verifyPeers ?? true;
  }

  async #wanted(target: Target, lang: Lang) {
    const { kind, id, season, episode } = target;
    const [detail, names, episodes] = await Promise.all([this.#tmdb.detail(kind, id, lang), this.#tmdb.names(kind, id), kind === 'tv' && season !== null ? this.#tmdb.season(id, season, lang).catch(() => []) : []]);
    const one = episodes.find((item) => item.number === episode);
    const lengths = episodes.flatMap((item) => (item.runtimeMinutes ? [item.runtimeMinutes] : []));
    const average = lengths.length > 0 ? lengths.reduce((sum, length) => sum + length, 0) / lengths.length : null;
    const wanted: Wanted = {
      kind,
      names: names.all,
      year: detail.year,
      runtimeMinutes: one?.runtimeMinutes ?? average ?? detail.runtimeMinutes,
      season,
      episode,
      airDate: one?.airDate ?? null,
      seasonSizes: new Map(detail.seasons.map((item) => [item.number, item.episodes])),
    };
    return { wanted, detail, search: names.search };
  }

  /** Gives answers as they come, so that one slow source doesn't hold up the rest. */
  async search(target: Target, lang: Lang, signal: AbortSignal): Promise<AsyncIterable<SearchEvent>> {
    // Problems with TMDB are found out here, while the answer can still be an error.
    const { wanted, detail, search } = await this.#wanted(target, lang);
    const sources = this.#sources.open();
    const channel = new Channel<SearchEvent>();
    signal.addEventListener('abort', () => channel.close());
    channel.put({ type: 'sources', sources: sources.map(({ id, name }) => ({ id, name })) });

    void Promise.all(
      sources.map(async (source) => {
        const { items, error } = await this.#ask(source, target, wanted, queriesFor(source, target, wanted, search, detail), signal);
        if (signal.aborted) return;
        const held = items.map((item) => this.#hold(item, source, target, wanted));
        channel.put({ type: 'releases', sourceId: source.id, releases: held.map((one) => one.release), error: error?.toApi() ?? null });
        // Nobody needs to hear how popular a different film is.
        await this.#verify(held.filter((one) => !one.release.warnings.includes('other-title')), signal, (one) => channel.put({ type: 'peers', id: one.release.id, peers: one.release.peers }));
      }),
    )
      .catch((error: unknown) => console.error('A search failed:', error))
      .finally(() => channel.close());
    return channel;
  }

  async #ask(source: OpenSource, target: Target, wanted: Wanted, queries: ReturnType<typeof queriesFor>, signal: AbortSignal): Promise<{ items: FeedItem[]; error: AppError | null }> {
    const found = new Map<string, FeedItem>();
    const run = async (query: Query): Promise<AppError | null> => {
      try {
        for (const item of await this.#sources.ask(source, query, signal)) found.set(item.hash ?? `${item.name} ${item.size}`, item);
        return null;
      } catch (error) {
        if (error instanceof AppError) return error;
        throw error;
      }
    };
    const fits = (item: FeedItem) => !warningsFor(readRelease(item.name), item.size, item.seeders, wanted).some((warning) => warning === 'other-title' || warning === 'other-episode');

    let error: AppError | null = null;
    if (source.type === 'rss') {
      // A feed is only the newest things, most of them have nothing to do with the question.
      error = await run({});
      return { items: [...found.values()].filter(fits), error };
    }
    for (const group of [queries.byId, queries.byName]) {
      for (const query of group) {
        if (signal.aborted) return { items: [], error: null };
        error = await run(query);
        if (error) break;
      }
      // Names are asked even after an error: some sites only fail at numbers. Not when the source is gone, though.
      if (error && error.code !== 'source-refused' && error.code !== 'source-status') break;
      if ([...found.values()].some(fits)) break;
    }
    const items = [...found.values()].sort((a, b) => Number(fits(b)) - Number(fits(a)) || (b.seeders ?? 0) - (a.seeders ?? 0));
    return { items: items.slice(0, PER_SOURCE), error };
  }

  #hold(item: FeedItem, source: OpenSource, target: Target, wanted: Wanted): Held {
    const info = readRelease(item.name);
    const id = randomBytes(12).toString('base64url');
    const release: Release = {
      id,
      sourceId: source.id,
      name: item.name,
      size: item.size,
      publishedAt: item.publishedAt,
      peers: { seeders: item.seeders, leechers: item.leechers, verified: false },
      isPrivate: item.isPrivate === true,
      resolution: info.resolution,
      origin: info.origin,
      codec: info.codec,
      hdr: info.hdr,
      audio: info.audio,
      languages: info.languages,
      subtitles: info.subtitles,
      seasons: info.seasons,
      episodes: info.episodes,
      complete: info.complete,
      episodeCount: episodeCount(info, wanted),
      warnings: warningsFor(info, item.size, item.seeders, wanted),
    };
    let torrent: Torrent | null = null;
    if (/^magnet:/i.test(item.link)) {
      try {
        torrent = readMagnet(item.link);
      } catch {
        // It says so when somebody chooses it.
      }
    }
    const held: Held = { release, info, target, item, sourceOrigin: new URL(source.url).origin, sourceName: source.name, site: source.site, torrent, file: null, loading: null, expires: Date.now() + KEEP_MS };
    this.#held.set(id, held);
    for (const [key, old] of this.#held) {
      if (this.#held.size <= KEEP_COUNT && old.expires > Date.now()) break;
      this.#held.delete(key);
    }
    return held;
  }

  /** What trackers may be asked about. A private torrent must never get to them, not even its hash. */
  #shared(held: Held): Shared | null {
    const { torrent, item } = held;
    if (!torrent || torrent.isPrivate || item.isPrivate === true || torrent.trackers.length === 0) return null;
    return { hash: torrent.hash, trackers: torrent.trackers };
  }

  async #verify(all: Held[], signal: AbortSignal, changed: (held: Held) => void): Promise<void> {
    if (!this.verifyPeers) return;
    const byHash = new Map<string, Held[]>();
    const torrents = all.flatMap((held) => {
      const shared = this.#shared(held);
      if (!shared) return [];
      byHash.set(shared.hash, [...(byHash.get(shared.hash) ?? []), held]);
      return [shared];
    });
    await askTrackers(torrents, this.#allowLocal, signal, (hash, counts) => {
      for (const held of byHash.get(hash) ?? []) {
        const peers: Peers = { ...counts, verified: true };
        const warnings = held.release.warnings.filter((warning) => warning !== 'no-seeders');
        held.release = { ...held.release, peers, warnings: counts.seeders === 0 ? [...warnings, 'no-seeders'] : warnings };
        changed(held);
      }
    });
  }

  get(id: string): Held {
    const held = this.#held.get(id);
    if (!held || held.expires < Date.now()) throw new AppError(410, 'release-gone');
    return held;
  }

  /** Gets the torrent, once. Sources count it as a download. */
  async load(held: Held): Promise<Torrent> {
    if (held.torrent) return held.torrent;
    held.loading ??= this.#fetch(held).finally(() => (held.loading = null));
    return held.loading;
  }

  async #fetch(held: Held): Promise<Torrent> {
    // A site wants its cookies, and sometimes hides the torrent one page further.
    const asked = held.site ? this.#sites.fetch(held.site, held.item.link) : guardedGet(held.item.link, { trusted: held.sourceOrigin, allowLocal: this.#allowLocal, timeoutMs: 45_000, maxBytes: 20 * 1024 * 1024 });
    const answer = await asked.catch((error: unknown) => {
      if (error instanceof HomeAddressError) throw new AppError(400, 'torrent-local-address');
      if (error instanceof OutsideError) throw new AppError(502, error.problem === 'timeout' ? 'source-timeout' : 'source-unreachable');
      throw error;
    });
    if ('magnet' in answer) {
      held.item = { ...held.item, link: answer.magnet };
      held.torrent = readMagnet(answer.magnet);
    } else {
      if (answer.status === 429) throw new AppError(502, 'source-limit');
      if (answer.status === 404 || answer.status === 410) throw new AppError(502, 'torrent-gone');
      if (answer.status !== 200) throw new AppError(502, 'source-status', String(answer.status));
      held.torrent = readTorrent(answer.body);
      held.file = answer.body;
    }
    return held.torrent;
  }

  /** A closer look before the download. */
  async check(id: string): Promise<ReleaseCheck> {
    const held = this.get(id);
    // Private sites watch how much people download, so the file is fetched only when it is really wanted.
    if (held.item.isPrivate !== true) await this.load(held);
    await this.#verify([held], AbortSignal.timeout(6000), () => {});
    const files = held.torrent?.files ?? null;
    const subtitleFiles = (files ?? []).filter((file) => /\.(srt|ass|ssa|sub|vtt|sup)$/i.test(file.path));
    const languages = subtitleFiles.flatMap((file) => languageOfFile(file.path));
    return { peers: held.release.peers, files: files && [...files].sort((a, b) => b.size - a.size).slice(0, 200), size: held.torrent?.size ?? held.release.size, subtitleFiles: [...new Set(languages)] };
  }
}

/** "Film.cs.srt" or "Subs/Czech.srt". */
function languageOfFile(path: string): string[] {
  const name = path.split('/').at(-1)!.replace(/\.[^.]+$/, '');
  // The same reading as in names of releases, which knows short codes only in capitals and after the title.
  const word = (/(?:^|[._ -])([a-z]{2,10})(?:[._ -](?:forced|sdh|cc|hi))?$/i.exec(name)?.[1] ?? '').toLowerCase();
  const { languages } = readRelease(`x 480p ${word.length <= 3 ? word.toUpperCase() : word}`);
  return languages;
}

