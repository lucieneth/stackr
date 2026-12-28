import type { ApiError, Download, DownloadImport, DownloadList, DownloadStage, DownloadState, ImportedFile, ImportState, Kind, Lang } from '../shared/api.ts';
import { Cache } from './cache.ts';
import type { Db } from './db.ts';
import { AppError, notFound } from './errors.ts';
import { CATEGORY, type LiveTorrent, type QBittorrent } from './qbittorrent.ts';
import { readRelease } from './release.ts';
import type { Releases } from './releases.ts';
import type { Tmdb } from './tmdb.ts';

export interface Row {
  id: number;
  hashes: string;
  kind: Kind;
  title_id: number;
  title: string;
  year: number | null;
  poster: string | null;
  seasons: string;
  episodes: string;
  complete: number;
  release: string;
  source: string;
  size: number | null;
  added_by: string;
  added_at: number;
  finished_at: number | null;
  state: DownloadState;
  /** Null until the import starts. */
  import_state: ImportState | null;
  import_error: string | null;
  imported: string;
}

const hashesOf = (row: Row) => row.hashes.split(',');

/** What to show about the import. */
function importOf(row: Row): DownloadImport {
  const files = JSON.parse(row.imported) as ImportedFile[];
  const audio = files.map((file) => file.audio);
  // When a single track doesn't say its language, it can be the missing one.
  const isSure = files.length > 0 && audio.every((codes) => codes !== null && !codes.includes('und'));
  const promised = readRelease(row.release).languages.filter((code) => code !== 'multi');
  return {
    state: row.import_state ?? 'waiting',
    error: row.import_error ? (JSON.parse(row.import_error) as ApiError) : null,
    files,
    fetched: [],
    missing: isSure ? promised.filter((code) => audio.some((codes) => !codes!.includes(code))) : [],
  };
}

/** What Stackr has sent to qBittorrent, and how it goes there. */
export class Downloads {
  readonly #db: Db;
  readonly #qbittorrent: QBittorrent;
  readonly #releases: Releases;
  readonly #tmdb: Tmdb;
  readonly #cache = new Cache();
  /** Two clicks at once must not add the same torrent twice. */
  #adding: Promise<unknown> = Promise.resolve();

  /** Whether finished downloads go to the library. */
  readonly #imports: () => boolean;

  constructor(db: Db, qbittorrent: QBittorrent, releases: Releases, tmdb: Tmdb, imports: () => boolean) {
    this.#db = db;
    this.#qbittorrent = qbittorrent;
    this.#releases = releases;
    this.#tmdb = tmdb;
    this.#imports = imports;
    // The server stopped in the middle.
    db.prepare("UPDATE downloads SET import_state = NULL WHERE import_state = 'running'").run();
  }

  #rows(): Row[] {
    return this.#db.prepare('SELECT * FROM downloads ORDER BY added_at DESC, id DESC').all() as Row[];
  }

  send(releaseId: string, by: string, lang: Lang): Promise<{ id: number }> {
    const result = this.#adding.then(() => this.#send(releaseId, by, lang));
    this.#adding = result.catch(() => {});
    return result;
  }

  async #send(releaseId: string, by: string, lang: Lang): Promise<{ id: number }> {
    const held = this.#releases.get(releaseId);
    // Before the torrent is fetched, a private site would count that.
    if (!this.#qbittorrent.isSet) throw new AppError(400, 'qbittorrent-missing');
    await this.#qbittorrent.version();
    const { target, info } = held;
    const [title, torrent] = await Promise.all([this.#tmdb.detail(target.kind, target.id, lang), this.#releases.load(held)]);

    const old = this.#rows().filter((row) => hashesOf(row).some((hash) => torrent.hashes.includes(hash)));
    if ((await this.#qbittorrent.find(torrent.hashes)).length > 0) throw new AppError(409, old.length > 0 ? 'torrent-added' : 'torrent-foreign');
    await this.#qbittorrent.add(held.file ? { hashes: torrent.hashes, file: held.file } : { hashes: torrent.hashes, magnet: held.item.link });

    const isKnown = info.complete || info.seasons.length > 0;
    const seasons = target.kind === 'movie' ? [] : isKnown ? info.seasons : target.season === null ? [] : [target.season];
    const episodes = target.kind === 'movie' ? [] : isKnown ? info.episodes : target.episode === null ? [] : [target.episode];
    // Somebody deleted it in qBittorrent and wants it back.
    for (const row of old) this.#db.prepare('DELETE FROM downloads WHERE id = ?').run(row.id);
    const { lastInsertRowid } = this.#db
      .prepare(
        `INSERT INTO downloads (hashes, kind, title_id, title, year, poster, seasons, episodes, complete, release, source, size, added_by, added_at, state)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting')`,
      )
      .run(torrent.hashes.join(','), target.kind, target.id, title.title, title.year, title.poster, JSON.stringify(seasons), JSON.stringify(episodes), info.complete && info.seasons.length === 0 ? 1 : 0, held.release.name, held.sourceName, torrent.size ?? held.release.size, by, Date.now());
    this.#cache.clear();
    return { id: Number(lastInsertRowid) };
  }

  /** Asks qBittorrent and remembers what finished or disappeared. */
  #sync(): Promise<Map<string, LiveTorrent>> {
    return this.#cache.get('live', 2000, async () => {
      const rows = this.#rows();
      if (rows.length === 0) return new Map<string, LiveTorrent>();
      const live = new Map((await this.#qbittorrent.ours()).map((torrent) => [torrent.hash, torrent]));
      const lost = rows.flatMap((row) => (hashesOf(row).some((hash) => live.has(hash)) ? [] : hashesOf(row)));
      for (const torrent of lost.length > 0 ? await this.#qbittorrent.find(lost) : []) live.set(torrent.hash, torrent);
      const save = this.#db.prepare('UPDATE downloads SET state = ?, finished_at = CASE WHEN ? THEN COALESCE(finished_at, ?) ELSE finished_at END, size = COALESCE(size, ?) WHERE id = ?');
      this.#db.transaction(() => {
        for (const row of rows) {
          const torrent = this.#liveOf(row, live);
          const state = this.#stateOf(torrent);
          save.run(state, state === 'done' ? 1 : 0, Date.now(), torrent?.size || null, row.id);
        }
      })();
      return live;
    });
  }

  #liveOf(row: Row, live: Map<string, LiveTorrent>): LiveTorrent | undefined {
    return hashesOf(row).flatMap((hash) => live.get(hash) ?? [])[0];
  }

  /** Somebody gave it another category by hand, so it isn't for Stackr to touch any more. */
  #stateOf(torrent: LiveTorrent | undefined): DownloadState {
    return !torrent ? 'missing' : torrent.category !== CATEGORY ? 'foreign' : torrent.state;
  }

  async list(): Promise<DownloadList> {
    let live: Map<string, LiveTorrent> | null = null;
    let error: AppError | null = null;
    try {
      live = await this.#sync();
    } catch (problem) {
      if (!(problem instanceof AppError)) throw problem;
      error = problem;
    }
    const downloads = this.#rows().map((row): Download => {
      const torrent = live ? this.#liveOf(row, live) : undefined;
      return {
        id: row.id,
        kind: row.kind,
        titleId: row.title_id,
        title: row.title,
        year: row.year,
        poster: row.poster,
        seasons: JSON.parse(row.seasons) as number[],
        episodes: JSON.parse(row.episodes) as number[],
        complete: row.complete === 1,
        release: row.release,
        source: row.source,
        size: row.size,
        addedBy: row.added_by,
        addedAt: row.added_at,
        finishedAt: row.finished_at,
        state: live ? this.#stateOf(torrent) : 'unknown',
        progress: torrent?.progress ?? null,
        speed: torrent?.speed ?? null,
        secondsLeft: torrent?.secondsLeft ?? null,
        seeders: torrent?.seeders ?? null,
        import: row.import_state || (this.#imports() && row.finished_at !== null && row.state === 'done') ? importOf(row) : null,
      };
    });
    return { downloads, error: error?.toApi() ?? null, subtitlesError: null };
  }

  get(id: number): Row {
    const row = this.#db.prepare('SELECT * FROM downloads WHERE id = ?').get(id) as Row | undefined;
    if (!row) throw notFound();
    return row;
  }

  /** Those that wait for the import, with their torrents when they are ready for it. */
  async waiting(): Promise<{ row: Row; torrent: LiveTorrent }[]> {
    const isWaiting = (row: Row) => (row.import_state === null || row.import_state === 'waiting') && row.state !== 'missing' && row.state !== 'foreign';
    if (!this.#rows().some(isWaiting)) return [];
    const live = await this.#sync();
    return this.#rows()
      .filter(isWaiting)
      .toReversed()
      .flatMap((row) => {
        const torrent = this.#liveOf(row, live);
        return torrent?.isReady && torrent.category === CATEGORY ? [{ row, torrent }] : [];
      });
  }

  async ready(row: Row): Promise<LiveTorrent> {
    const [torrent] = await this.#qbittorrent.find(hashesOf(row));
    if (!torrent?.isReady) throw new AppError(409, 'import-not-ready');
    return torrent;
  }

  setImport(id: number, state: ImportState, error: AppError | null = null, files: ImportedFile[] = []): void {
    this.#db.prepare('UPDATE downloads SET import_state = ?, import_error = ?, imported = ? WHERE id = ?').run(state, error ? JSON.stringify(error.toApi()) : null, JSON.stringify(files), id);
  }

  /** After the folders change, what failed because of them can work. */
  retryImports(): void {
    this.#db.prepare("UPDATE downloads SET import_state = NULL, import_error = NULL WHERE import_state = 'failed'").run();
  }

  async remove(id: number, deleteFiles: boolean): Promise<void> {
    const row = this.get(id);
    if (this.#qbittorrent.isSet) {
      const [torrent] = await this.#qbittorrent.find(hashesOf(row));
      if (torrent?.category === CATEGORY) await this.#qbittorrent.remove(torrent.hash, deleteFiles);
    }
    this.#db.prepare('DELETE FROM downloads WHERE id = ?').run(id);
    this.#cache.clear();
  }

  /**
   * A quick answer from the database for every page with titles. qBittorrent is asked in the background,
   * because when it is off, nobody should wait for it.
   */
  stages(): { title: (kind: Kind, id: number) => DownloadStage | null; season: (id: number, season: number) => DownloadStage | null; episode: (id: number, season: number, episode: number) => DownloadStage | null } {
    if (this.#qbittorrent.isSet) this.#sync().catch(() => {});
    const rows = this.#rows().filter((row) => row.state !== 'missing' && row.state !== 'foreign');
    const stage = (found: Row[]) => (found.length === 0 ? null : found.some((row) => row.finished_at === null) ? 'downloading' : 'done');
    const covers = (row: Row, season: number) => row.complete === 1 || (JSON.parse(row.seasons) as number[]).includes(season);
    const episodes = (row: Row) => JSON.parse(row.episodes) as number[];
    return {
      title: (kind, id) => stage(rows.filter((row) => row.kind === kind && row.title_id === id)),
      season: (id, season) => stage(rows.filter((row) => row.kind === 'tv' && row.title_id === id && covers(row, season) && episodes(row).length === 0)),
      episode: (id, season, episode) => stage(rows.filter((row) => row.kind === 'tv' && row.title_id === id && covers(row, season) && (episodes(row).length === 0 || episodes(row).includes(episode)))),
    };
  }
}
