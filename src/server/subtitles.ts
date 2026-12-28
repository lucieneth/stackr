import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { ApiError, DownloadList, FetchedSubtitle, ImportedFile, Kind, SubtitleOffer, SubtitleOffers } from '../shared/api.ts';
import type { Db, Settings } from './db.ts';
import type { Row as DownloadRow } from './downloads.ts';
import { AppError, notFound } from './errors.ts';
import type { Jellyfin } from './jellyfin.ts';
import { Library, type Existing } from './library.ts';
import { sideSubtitle, stemOf } from './match.ts';
import { readMedia } from './media.ts';
import { hashOf, type FoundSubtitle, type OpenSubtitles } from './opensubtitles.ts';
import { readRelease } from './release.ts';
import type { Tmdb } from './tmdb.ts';

const TICK_MS = 60_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

interface Row {
  kind: Kind;
  /** From the folder of the library. */
  path: string;
  language: string;
  title_id: number;
  season: number | null;
  episode: number | null;
  release: string;
  /** Of the video, to notice that it was replaced. */
  size: number;
  state: 'waiting' | 'added' | 'none';
  /** The name of the file that Stackr made. Only this one may be replaced. */
  saved: string | null;
  tries: number;
  next_at: number;
}

/** Subtitles for new things appear within days, later it makes little sense to ask often. Null means to give up. */
export function nextTry(tries: number): number | null {
  if (tries <= 4) return 6 * HOUR;
  if (tries <= 14) return DAY;
  return tries <= 24 ? 7 * DAY : null;
}

const groupOf = (release: string) => /-([a-z0-9]+)(?:\.[a-z0-9]{2,4})?$/i.exec(release.trim())?.[1]?.toLowerCase() ?? null;

/** How well subtitles fit the video. Timing depends on the cut, so the origin matters more than the resolution. */
export function fitOf(offer: FoundSubtitle, release: string): number {
  if (offer.exact) return 100;
  const mine = readRelease(release);
  const other = readRelease(offer.release);
  const group = groupOf(release);
  return (mine.origin && mine.origin === other.origin ? 20 : 0) + (group && group === groupOf(offer.release) ? 15 : 0) + (mine.resolution && mine.resolution === other.resolution ? 3 : 0);
}

const byFit = (release: string) => (a: FoundSubtitle, b: FoundSubtitle) =>
  Number(a.foreignOnly) - Number(b.foreignOnly) || Number(a.machine) - Number(b.machine) || fitOf(b, release) - fitOf(a, release) || Number(a.hearingImpaired) - Number(b.hearingImpaired) || b.downloads - a.downloads;

/** What Stackr takes without asking. Machine translations and partial subtitles stay for picking by hand. */
export const bestOf = (offers: FoundSubtitle[], language: string, release: string): FoundSubtitle | null =>
  offers.filter((offer) => offer.language === language && !offer.foreignOnly && !offer.machine).sort(byFit(release))[0] ?? null;

const OLD_CODES: Record<string, string> = { cs: 'windows-1250', sk: 'windows-1250', pl: 'windows-1250', hu: 'windows-1250', ro: 'windows-1250', ru: 'windows-1251', uk: 'windows-1251' };

/** Players expect UTF-8, older subtitles often come in something else. */
export function readable(data: Buffer, language: string): Buffer {
  const decode = (code: string) => new TextDecoder(code, { fatal: true }).decode(data);
  let text: string;
  if (data[0] === 0xff && data[1] === 0xfe) text = decode('utf-16le');
  else
    try {
      text = decode('utf-8');
    } catch {
      text = new TextDecoder(OLD_CODES[language] ?? 'windows-1252').decode(data);
    }
  // An error page or an advertisement instead of subtitles.
  if (!/\d\d:\d\d[,.]\d{1,3}\s*-->\s*\d/.test(text)) throw new AppError(502, 'subtitles-bad');
  return Buffer.from(text, 'utf8');
}

interface Video {
  kind: Kind;
  id: number;
  season: number | null;
  episode: number | null;
}

/** Finds subtitles for videos in the library that don't have them. */
export class Subtitles {
  readonly #db: Db;
  readonly #settings: Settings;
  readonly #api: OpenSubtitles;
  readonly #tmdb: Tmdb;
  readonly #jellyfin: Jellyfin;
  #timer: NodeJS.Timeout | undefined;
  #round: Promise<void> | null = null;
  #resync: Promise<void> = Promise.resolve();
  /** Files are written one at a time. */
  #queue: Promise<unknown> = Promise.resolve();
  #stopped = false;
  #pausedUntil = 0;
  #problem: ApiError | null = null;
  #refreshDue = false;

  constructor(db: Db, settings: Settings, api: OpenSubtitles, tmdb: Tmdb, jellyfin: Jellyfin) {
    this.#db = db;
    this.#settings = settings;
    this.#api = api;
    this.#tmdb = tmdb;
    this.#jellyfin = jellyfin;
  }

  /** Why nothing is being added right now. */
  get problem(): ApiError | null {
    return this.#problem;
  }

  start(): void {
    this.#timer = setInterval(() => void this.tick(), TICK_MS);
    this.#timer.unref();
  }

  async stop(): Promise<void> {
    clearInterval(this.#timer);
    this.#stopped = true;
    await this.#resync;
    await this.#round;
    await this.#queue;
  }

  #library(): Library {
    const folders = this.#settings.get('library');
    if (!folders) throw new AppError(400, 'library-missing');
    return new Library(folders);
  }

  #row(kind: Kind, name: string, language: string): Row | undefined {
    return this.#db.prepare('SELECT * FROM subtitles WHERE kind = ? AND path = ? AND language = ?').get(kind, name, language) as Row | undefined;
  }

  #put(row: Row): void {
    this.#db
      .prepare(
        `INSERT OR REPLACE INTO subtitles (kind, path, language, title_id, season, episode, release, size, state, saved, tries, next_at)
         VALUES (@kind, @path, @language, @title_id, @season, @episode, @release, @size, @state, @saved, @tries, @next_at)`,
      )
      .run(row);
  }

  #drop({ kind, path: name, language }: Row): void {
    this.#db.prepare('DELETE FROM subtitles WHERE kind = ? AND path = ? AND language = ?').run(kind, name, language);
  }

  /** Languages of full subtitles in a video and next to it. `except` is a file that doesn't count. */
  async #present(file: string, except: string | null = null): Promise<{ subtitles: Set<string>; audio: string[] }> {
    const media = await readMedia(file);
    const subtitles = new Set(media?.subtitles ?? []);
    for (const name of await readdir(path.dirname(file))) {
      const side = name === except ? null : sideSubtitle(name, stemOf(path.basename(file)));
      if (side && !side.forced) subtitles.add(side.language ?? 'und');
    }
    return { subtitles, audio: media?.audio ?? [] };
  }

  /** Remembers which subtitles freshly imported videos should get. */
  async want(download: Pick<DownloadRow, 'kind' | 'title_id' | 'release'>, files: ImportedFile[]): Promise<void> {
    const setup = this.#settings.get('opensubtitles');
    if (!setup?.auto) return;
    const library = this.#library();
    for (const { path: name, season, episodes } of files) {
      // Subtitles for one episode would end in the middle of a file with two.
      if (episodes.length > 1) continue;
      const file = path.join(library.root(download.kind), name);
      const size = (await stat(file).catch(() => null))?.size;
      if (size === undefined) continue;
      for (const language of setup.languages) {
        const old = this.#row(download.kind, name, language);
        // Decided already for this very video.
        if (old?.size === size) continue;
        const { subtitles, audio } = await this.#present(file, old?.saved);
        if (subtitles.has(language) || (setup.skipSpoken && audio.includes(language))) {
          if (old) this.#drop(old);
          continue;
        }
        this.#put({ kind: download.kind, path: name, language, title_id: download.title_id, season, episode: episodes[0] ?? null, release: download.release, size, state: 'waiting', saved: old?.saved ?? null, tries: 0, next_at: 0 });
      }
    }
  }

  /** After a change of the settings: also for what was imported earlier. */
  resync(): Promise<void> {
    const result = this.#resync.then(() => this.#compare());
    this.#resync = result.catch(() => {});
    return result;
  }

  async #compare(): Promise<void> {
    if (this.#stopped) return;
    this.#pausedUntil = 0;
    this.#problem = null;
    const setup = this.#settings.get('opensubtitles');
    const wanted = setup?.auto ? setup.languages : [];
    for (const row of this.#db.prepare("SELECT * FROM subtitles WHERE state <> 'added'").all() as Row[]) if (!wanted.includes(row.language)) this.#drop(row);
    if (wanted.length === 0 || !this.#settings.get('library')) return;
    // The newest first, so that an older download of the same file doesn't decide.
    for (const row of this.#db.prepare("SELECT * FROM downloads WHERE import_state = 'done' ORDER BY added_at DESC, id DESC").all() as DownloadRow[]) {
      if (this.#stopped) return;
      await this.want(row, JSON.parse(row.imported) as ImportedFile[]);
    }
  }

  /** One round of work. Never throws and never runs twice at once. */
  tick(): Promise<void> {
    this.#round ??= this.#work()
      .catch((error: unknown) => console.error(error))
      .finally(() => (this.#round = null));
    return this.#round;
  }

  async #work(): Promise<void> {
    const next = this.#db.prepare("SELECT * FROM subtitles WHERE state = 'waiting' AND next_at <= ? ORDER BY next_at, path, language LIMIT 1");
    while (!this.#stopped && this.#pausedUntil <= Date.now() && this.#settings.get('opensubtitles')?.auto && this.#settings.get('library')) {
      const row = next.get(Date.now()) as Row | undefined;
      if (!row) break;
      try {
        await this.#serial(() => this.#fetch(row));
      } catch (error) {
        this.#fail(row, error);
      }
    }
    if (!this.#refreshDue) return;
    // Jellyfin may be off, the next round tries again.
    await this.#jellyfin.refresh().then(() => (this.#refreshDue = false), () => {});
  }

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(work);
    this.#queue = result.catch(() => {});
    return result;
  }

  async #fetch(row: Row): Promise<void> {
    const library = this.#library();
    const root = library.root(row.kind);
    // When the disk isn't there, the videos aren't gone.
    if (!(await stat(root).catch(() => null))) throw new AppError(503, 'library-folder', root);
    const file = path.join(root, row.path);
    const size = (await stat(file).catch(() => null))?.size;
    if (size === undefined) return this.#drop(row);
    // Somebody could have added them in the meantime.
    const { subtitles, audio } = await this.#present(file, row.saved);
    if (subtitles.has(row.language) || (this.#settings.get('opensubtitles')?.skipSpoken && audio.includes(row.language))) return this.#drop(row);
    const offers = await this.#search({ kind: row.kind, id: row.title_id, season: row.season, episode: row.episode }, file, [row.language]);
    this.#problem = null;
    const best = bestOf(offers, row.language, row.release);
    if (!best) return this.#later(row);
    await this.#save(library, file, { ...row, size }, best.fileId);
  }

  async #search(video: Video, file: string, languages: string[]): Promise<FoundSubtitle[]> {
    const [{ imdbId }, hash] = await Promise.all([this.#tmdb.detail(video.kind, video.id, 'en'), hashOf(file)]);
    return this.#api.search({ kind: video.kind, imdbId, tmdbId: video.id, season: video.season, episode: video.episode, languages, hash });
  }

  async #save(library: Library, file: string, row: Row, fileId: number): Promise<void> {
    const { data } = await this.#api.download(fileId);
    const saved = await library.saveSubtitle(row.kind, file, row.language, readable(data, row.language), row.saved);
    this.#put({ ...row, state: 'added', saved });
    this.#refreshDue = true;
  }

  #later(row: Row): void {
    const tries = row.tries + 1;
    const wait = nextTry(tries);
    this.#db
      .prepare('UPDATE subtitles SET tries = ?, state = ?, next_at = ? WHERE kind = ? AND path = ? AND language = ?')
      .run(tries, wait === null ? 'none' : 'waiting', Date.now() + (wait ?? 0), row.kind, row.path, row.language);
  }

  #fail(row: Row, error: unknown): void {
    if (this.#stopped) return;
    if (!(error instanceof AppError)) console.error(error);
    const problem = error instanceof AppError ? error : new AppError(500, 'internal');
    // One bad file must not stop the others.
    if (problem.code === 'subtitles-bad' || problem.code === 'not-found' || problem.code === 'internal') return this.#later(row);
    this.#problem = problem.toApi();
    const reset = problem.code === 'opensubtitles-limit' && problem.detail ? Date.parse(problem.detail) : NaN;
    const wait = problem.code === 'opensubtitles-busy' ? MINUTE : problem.code === 'opensubtitles-limit' || problem.status === 400 || problem.code === 'import-write' ? HOUR : 5 * MINUTE;
    // Never sooner than in a minute, the clocks can differ.
    this.#pausedUntil = Math.max(Number.isNaN(reset) ? Date.now() + wait : Math.min(reset, Date.now() + 2 * DAY), Date.now() + MINUTE);
  }

  /** Adds to the list of downloads how it goes with their subtitles. */
  annotate(list: DownloadList): DownloadList {
    const setup = this.#settings.get('opensubtitles');
    const find = this.#db.prepare('SELECT language, state FROM subtitles WHERE kind = ? AND path = ? ORDER BY language');
    for (const { kind, import: done } of list.downloads) for (const file of done?.files ?? []) done!.fetched.push(...(find.all(kind, file.path) as Omit<FetchedSubtitle, 'path'>[]).map((item) => ({ ...item, path: file.path })));
    const isWaiting = list.downloads.some((item) => item.import?.fetched.some(({ state }) => state === 'waiting'));
    return { ...list, subtitlesError: setup?.auto && isWaiting ? this.#problem : null };
  }

  async #videos(video: Video, library: Library): Promise<Existing[]> {
    const [detail, names, jellyfinFolder] = await Promise.all([this.#tmdb.detail(video.kind, video.id, 'en'), this.#tmdb.names(video.kind, video.id), this.#jellyfin.folder(video.kind, video.id)]);
    const folder = await library.titleFolder({ kind: video.kind, id: video.id, title: detail.title, year: detail.year, names: [detail.title, ...names.all], jellyfinFolder });
    const all = await library.existing(folder, video.kind);
    return video.kind === 'movie' ? all : all.filter((item) => item.season === video.season && item.episodes.includes(video.episode!));
  }

  #pick(videos: Existing[], kind: Kind, library: Library, name: string | null): Existing {
    const video = name === null ? videos[0] : videos.find((item) => library.shown(kind, item.file) === name);
    if (!video) throw new AppError(404, 'subtitles-video');
    return video;
  }

  /** The name that the video was downloaded under says more than the one in the library. */
  #releaseOf(kind: Kind, id: number, name: string): string {
    const rows = this.#db.prepare("SELECT release, imported FROM downloads WHERE kind = ? AND title_id = ? AND import_state = 'done' ORDER BY added_at DESC, id DESC").all(kind, id) as { release: string; imported: string }[];
    return rows.find((row) => (JSON.parse(row.imported) as ImportedFile[]).some((file) => file.path === name))?.release ?? stemOf(name);
  }

  /** For picking by hand. */
  async offers(video: Video, name: string | null): Promise<SubtitleOffers> {
    const setup = this.#settings.get('opensubtitles');
    if (!setup) throw new AppError(400, 'opensubtitles-missing');
    const library = this.#library();
    const videos = await this.#videos(video, library);
    const { file } = this.#pick(videos, video.kind, library, name);
    const shown = library.shown(video.kind, file);
    const release = this.#releaseOf(video.kind, video.id, shown);
    const [present, found] = await Promise.all([this.#present(file), this.#search(video, file, setup.languages)]);
    const order = (language: string) => setup.languages.indexOf(language);
    const offers = found.sort((a, b) => order(a.language) - order(b.language) || byFit(release)(a, b)).map((offer): SubtitleOffer => ({ ...offer, sameOrigin: !offer.exact && fitOf(offer, release) >= 20 }));
    return { videos: videos.map((item) => library.shown(video.kind, item.file)), video: shown, present: [...present.subtitles], offers };
  }

  /** Saves the picked ones. Those that Stackr added earlier in the same language are replaced. */
  async add(video: Video, name: string, fileId: number, language: string): Promise<void> {
    const library = this.#library();
    const { file } = this.#pick(await this.#videos(video, library), video.kind, library, name);
    await this.#serial(async () => {
      const size = (await stat(file).catch(() => null))?.size;
      if (size === undefined) throw notFound();
      const old = this.#row(video.kind, name, language);
      const row: Row = { kind: video.kind, path: name, language, title_id: video.id, season: video.season, episode: video.episode, release: this.#releaseOf(video.kind, video.id, name), size, state: 'added', saved: old?.saved ?? null, tries: old?.tries ?? 0, next_at: 0 };
      await this.#save(library, file, row, fileId);
    });
    void this.tick();
  }
}
