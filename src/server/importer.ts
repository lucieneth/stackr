import path from 'node:path';
import type { ImportChoice, ImportedFile, ImportOptions } from '../shared/api.ts';
import type { Settings } from './db.ts';
import type { Downloads, Row } from './downloads.ts';
import { AppError } from './errors.ts';
import type { Jellyfin } from './jellyfin.ts';
import { Library, sourceOf, videoName, type Existing, type Title } from './library.ts';
import { isVideo, matchFiles, subtitlesFor, type SubtitleFile, type Wanted } from './match.ts';
import { readMedia } from './media.ts';
import type { LiveTorrent, QBittorrent, TorrentFile } from './qbittorrent.ts';
import { readRelease } from './release.ts';
import type { Subtitles } from './subtitles.ts';
import type { Tmdb } from './tmdb.ts';

const TICK_MS = 15_000;
/** How long to wait after something didn't answer. */
const RETRY_MS = 60_000;
/** Jellyfin needs time to find the new files, so its list is loaded again a few times. */
const LOOK_AGAIN_MS = [20_000, 60_000, 180_000, 600_000];

interface Item {
  choice: ImportChoice;
  source: string;
  /** What has to go away first. */
  replace: string[];
  /** Where the library already has exactly this file. */
  already: string | null;
  subtitles: SubtitleFile[];
}

interface Job {
  row: Row;
  library: Library;
  title: Title;
  savePath: string;
  folder: string;
  items: Item[];
}

/** Something is only switched off, so it makes sense to try again. */
const isTemporary = (error: AppError) => error.status === 502 || error.status === 503;
/** A person can solve these by picking. */
const isChoice = (error: AppError) => error.code === 'import-unclear' || error.code === 'import-exists' || error.code === 'import-covers-more';

/** Puts finished downloads into the library. */
export class Importer {
  readonly #settings: Settings;
  readonly #downloads: Downloads;
  readonly #qbittorrent: QBittorrent;
  readonly #tmdb: Tmdb;
  readonly #jellyfin: Jellyfin;
  readonly #subtitles: Subtitles;
  readonly #stop = new AbortController();
  readonly #retryAt = new Map<number, number>();
  /** Copying two big files at once would only be slower. */
  #queue: Promise<void> = Promise.resolve();
  #timer: NodeJS.Timeout | undefined;
  #round: Promise<void> | null = null;
  #refreshDue = false;
  #lookAgain: number[] = [];

  constructor(settings: Settings, downloads: Downloads, qbittorrent: QBittorrent, tmdb: Tmdb, jellyfin: Jellyfin, subtitles: Subtitles) {
    this.#settings = settings;
    this.#downloads = downloads;
    this.#qbittorrent = qbittorrent;
    this.#tmdb = tmdb;
    this.#jellyfin = jellyfin;
    this.#subtitles = subtitles;
  }

  start(): void {
    this.#timer = setInterval(() => void this.tick(), TICK_MS);
    this.#timer.unref();
  }

  async stop(): Promise<void> {
    clearInterval(this.#timer);
    this.#stop.abort();
    await this.#round;
    await this.#queue;
  }

  /** One round of work. Never throws and never runs twice at once. */
  tick(): Promise<void> {
    this.#round ??= this.#work()
      .catch((error: unknown) => {
        // qBittorrent is off. The page with downloads says it.
        if (!(error instanceof AppError)) console.error(error);
      })
      .finally(() => (this.#round = null));
    return this.#round;
  }

  async #work(): Promise<void> {
    if (this.#settings.get('library') && this.#qbittorrent.isSet) {
      for (const { row, torrent } of await this.#downloads.waiting()) {
        if (this.#stop.signal.aborted) return;
        if ((this.#retryAt.get(row.id) ?? 0) > Date.now()) continue;
        try {
          const job = await this.#plan(row, torrent, null, false);
          // It could have been removed or started by hand in the meantime.
          const now = this.#downloads.get(row.id);
          if (now.import_state === null || now.import_state === 'waiting') await this.#run(job);
        } catch (error) {
          this.#fail(row, error);
        }
      }
    }
    await this.#refresh();
  }

  async #refresh(): Promise<void> {
    if (this.#refreshDue) {
      await this.#jellyfin.refresh();
      this.#refreshDue = false;
      this.#lookAgain = LOOK_AGAIN_MS.map((delay) => Date.now() + delay);
    }
    const due = this.#lookAgain.filter((time) => time <= Date.now());
    if (due.length === 0) return;
    this.#lookAgain = this.#lookAgain.slice(due.length);
    this.#jellyfin.forget();
  }

  #fail(row: Row, error: unknown): void {
    if (this.#stop.signal.aborted) return;
    if (!(error instanceof AppError)) console.error(error);
    const problem = error instanceof AppError ? error : new AppError(500, 'internal');
    if (problem.code === 'not-found') return;
    if (isTemporary(problem) || problem.code === 'import-not-ready') {
      this.#retryAt.set(row.id, Date.now() + RETRY_MS);
      this.#downloads.setImport(row.id, 'waiting', problem);
    } else this.#downloads.setImport(row.id, isChoice(problem) ? 'choose' : 'failed', problem);
  }

  #library(): Library {
    const folders = this.#settings.get('library');
    if (!folders) throw new AppError(400, 'library-missing');
    return new Library(folders);
  }

  #wanted(row: Row): Wanted {
    const seasons = row.complete ? [] : (JSON.parse(row.seasons) as number[]);
    const load = async (season: number) => {
      try {
        return await this.#tmdb.season(row.title_id, season, 'en');
      } catch (error) {
        // There is no such season.
        if (error instanceof AppError && error.code === 'not-found') return [];
        throw error;
      }
    };
    return {
      kind: row.kind,
      seasons,
      episodes: JSON.parse(row.episodes) as number[],
      episodesOf: async (season) => new Set((await load(season)).map((episode) => episode.number)),
      aired: async (date) => {
        const all = seasons.length > 0 ? seasons : (await this.#tmdb.detail('tv', row.title_id, 'en')).seasons.map((season) => season.number).toReversed();
        for (const season of all) {
          const episode = (await load(season)).find((item) => item.airDate === date);
          if (episode) return { season, episode: episode.number };
        }
        return null;
      },
    };
  }

  async #title(row: Row): Promise<Title> {
    const [names, jellyfinFolder] = await Promise.all([this.#tmdb.names(row.kind, row.title_id), this.#jellyfin.folder(row.kind, row.title_id)]);
    return { kind: row.kind, id: row.title_id, title: row.title, year: row.year, names: [row.title, ...names.all], jellyfinFolder };
  }

  /** Decides everything before the first file moves. */
  async #plan(row: Row, torrent: LiveTorrent, choices: ImportChoice[] | null, replace: boolean): Promise<Job> {
    const library = this.#library();
    const files = await this.#qbittorrent.files(torrent.hash);
    const wanted = this.#wanted(row);
    if (choices) await this.#check(choices, files, wanted);
    else {
      const match = await matchFiles(files, wanted);
      if (match.problem) throw new AppError(409, match.problem);
      choices = match.files;
    }
    const title = await this.#title(row);
    const folder = await library.titleFolder(title);
    const existing = await library.existing(folder, row.kind);
    const subtitles = subtitlesFor(files, choices);
    const items: Item[] = [];
    for (const choice of choices) {
      const source = await sourceOf(library.folders, torrent.savePath, choice.path);
      const there = existing.filter((item) => row.kind === 'movie' || (item.season === choice.season && item.episodes.some((episode) => choice.episodes.includes(episode))));
      let already: string | null = null;
      for (const item of there) if (await library.isSame(source, item.file)) already = item.file;
      if (!already && there.length > 0) this.#checkReplace(there, choice, replace);
      items.push({ choice, source, replace: already ? [] : there.map((item) => item.file), already, subtitles: subtitles.get(choice.path) ?? [] });
    }
    return { row, library, title, savePath: torrent.savePath, folder, items };
  }

  #checkReplace(there: Existing[], choice: ImportChoice, replace: boolean): void {
    const [first] = there;
    // More versions of one film, or a file with two episodes when only one of them came.
    if (there.length > 1 || first!.episodes.some((episode) => !choice.episodes.includes(episode))) throw new AppError(409, 'import-covers-more', path.basename(first!.file));
    if (!replace) throw new AppError(409, 'import-exists', path.basename(first!.file));
  }

  async #check(choices: ImportChoice[], files: TorrentFile[], wanted: Wanted): Promise<void> {
    const wrong = () => new AppError(400, 'import-choice');
    const known = new Set(files.filter((file) => isVideo(file.path)).map((file) => file.path));
    if (choices.length === 0 || new Set(choices.map((choice) => choice.path)).size !== choices.length || choices.some((choice) => !known.has(choice.path))) throw wrong();
    if (wanted.kind === 'movie') {
      if (choices.length !== 1 || choices[0]!.season !== null || choices[0]!.episodes.length > 0) throw wrong();
      return;
    }
    const taken = new Set<string>();
    for (const { season, episodes } of choices) {
      if (season === null || episodes.length === 0) throw wrong();
      const real = await wanted.episodesOf(season);
      for (const [index, episode] of episodes.entries()) {
        // The name of a file can only say "from - to".
        if (!real.has(episode) || taken.has(`${season}:${episode}`) || (index > 0 && episode !== episodes[index - 1]! + 1)) throw wrong();
        taken.add(`${season}:${episode}`);
      }
    }
  }

  #run(job: Job): Promise<void> {
    this.#downloads.setImport(job.row.id, 'running');
    const result = this.#queue.then(async () => {
      if (this.#stop.signal.aborted) return;
      const files: ImportedFile[] = [];
      try {
        for (const item of job.items) files.push(await this.#place(job, item));
        this.#downloads.setImport(job.row.id, 'done', null, files);
        // The import is done even when this fails.
        await this.#subtitles.want(job.row, files).catch((error: unknown) => console.error(error));
        void this.#subtitles.tick();
      } catch (error) {
        this.#fail(job.row, error);
      }
      if (files.length > 0) this.#refreshDue = true;
    });
    this.#queue = result;
    return result;
  }

  async #place({ row, library, title, savePath, folder }: Job, item: Item): Promise<ImportedFile> {
    const { season, episodes } = item.choice;
    const media = await readMedia(item.source);
    const resolution = media?.resolution ?? readRelease(path.basename(item.source)).resolution ?? readRelease(row.release).resolution;
    const where = await library.seasonFolder(folder, season);
    const base = item.already ? item.already.slice(0, -path.extname(item.already).length) : path.join(where, videoName(title, season, episodes, resolution));
    const target = item.already ?? base + path.extname(item.source).toLowerCase();
    if (!item.already) {
      await library.prepare(row.kind, where);
      await library.place(item.source, target, item.replace, this.#stop.signal);
    }
    const languages = [...(media?.subtitles ?? [])];
    for (const subtitle of item.subtitles) {
      try {
        const source = await sourceOf(library.folders, savePath, subtitle.path);
        if (!(await library.isSame(source, base + subtitle.suffix))) await library.place(source, base + subtitle.suffix, [], this.#stop.signal);
        languages.push(subtitle.language ?? 'und');
      } catch (error) {
        // The video is more important, and older subtitles stay as they were.
        if (!(error instanceof AppError)) throw error;
      }
    }
    return { path: library.shown(row.kind, target), season, episodes, audio: media?.audio ?? null, subtitles: media || languages.length > 0 ? [...new Set(languages)] : null };
  }

  /** What can be picked by hand, with what Stackr thinks about it. */
  async options(id: number): Promise<ImportOptions> {
    const row = this.#downloads.get(id);
    const library = this.#library();
    const torrent = await this.#downloads.ready(row);
    const files = (await this.#qbittorrent.files(torrent.hash)).filter((file) => isVideo(file.path));
    const { files: matched } = await matchFiles(files, this.#wanted(row));
    const title = await this.#title(row);
    const existing = await library.existing(await library.titleFolder(title), row.kind);
    const known = new Set(matched.map((file) => file.path));
    const rest = files.filter((file) => !known.has(file.path)).map((file) => ({ path: file.path, size: file.size, season: null, episodes: [] }));
    const seasons = row.kind === 'tv' ? (await this.#tmdb.detail('tv', row.title_id, 'en')).seasons : [];
    return {
      files: [...matched, ...rest].map((file) => {
        const old = existing.find((item) => row.kind === 'movie' || (item.season === file.season && item.episodes.some((episode) => file.episodes.includes(episode))));
        return { ...file, existing: old ? library.shown(row.kind, old.file) : null };
      }),
      seasons: seasons.map((season) => ({ number: season.number, episodes: season.episodes })),
    };
  }

  /** Starts an import by hand. Problems with the choice are known at once, copying goes on in the background. */
  async import(id: number, choices: ImportChoice[] | null, replace: boolean): Promise<void> {
    const row = this.#downloads.get(id);
    if (row.import_state === 'running') throw new AppError(409, 'import-not-ready');
    const job = await this.#plan(row, await this.#downloads.ready(row), choices, replace);
    if (this.#downloads.get(id).import_state === 'running') throw new AppError(409, 'import-not-ready');
    void this.#run(job).then(() => this.#refresh()).catch(() => {});
  }
}
