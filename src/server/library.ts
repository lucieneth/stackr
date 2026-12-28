import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { constants, createReadStream, createWriteStream, type BigIntStats } from 'node:fs';
import { access, link, lstat, mkdir, readdir, realpath, rename, rm, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import type { Kind, LibraryFolders, Resolution } from '../shared/api.ts';
import { AppError } from './errors.ts';
import { isVideo, stemOf } from './match.ts';
import { readRelease, wordsOf } from './release.ts';

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code ?? '';
/** For errors that only the name of the problem describes. */
const writeError = (error: unknown) => (error instanceof AppError ? error : new AppError(500, 'import-write', codeOf(error) || String(error)));

/** Null when there is nothing. Big numbers, because on Windows the number of a file doesn't fit into a normal one. */
const look = (name: string): Promise<BigIntStats | null> =>
  lstat(name, { bigint: true }).catch((error: unknown) => {
    if (codeOf(error) === 'ENOENT') return null;
    throw error;
  });

/**
 * On Linux `cp` lets the file system share the data of both files when it can. ZFS does that even between
 * datasets of one pool, where hardlinks don't work, so the copy is quick and takes no more space.
 */
async function copyFile(source: string, target: string, signal: AbortSignal): Promise<void> {
  if (process.platform === 'linux') {
    await promisify(execFile)('cp', ['--reflink=auto', '--preserve=timestamps', '--', source, target], { signal, env: { ...process.env, LC_ALL: 'C' } }).catch((error: { stderr?: string; code?: unknown }) => {
      const text = error.stderr ?? '';
      const code = /No space left/.test(text) ? 'ENOSPC' : /quota/i.test(text) ? 'EDQUOT' : /Permission denied|not permitted/.test(text) ? 'EACCES' : /Read-only/.test(text) ? 'EROFS' : /No such file/.test(text) ? 'ENOENT' : null;
      throw code ? Object.assign(new Error(text.trim()), { code }) : error;
    });
    return;
  }
  await pipeline(createReadStream(source, { highWaterMark: 4 * 1024 * 1024 }), createWriteStream(target, { flags: 'wx', highWaterMark: 4 * 1024 * 1024 }), { signal });
  const { atime, mtime } = await stat(source);
  await utimes(target, atime, mtime).catch(() => {});
}

/** Makes one part of a path from a title. It has to work on Linux, Windows and over a network. */
export function safeName(title: string): string {
  let name = title
    .normalize('NFC')
    .replace(/\s*:\s+/g, ' - ')
    .replace(/[/\\|:]/g, '-')
    // Also characters that nobody sees and that can turn the text around.
    .replace(/[<>"?*\p{Cc}\p{Cf}]/gu, '')
    .replace(/\s+/g, ' ')
    .replace(/^[. ]+/, '');
  // Folders and files can have 255 bytes, and the number of the episode still has to fit.
  while (Buffer.byteLength(name) > 180) name = [...name].slice(0, -1).join('');
  name = name.replace(/[. ]+$/, '');
  if (!name) return 'Untitled';
  return /^(?:con|prn|aux|nul|com\d|lpt\d)$/i.test(name) ? `${name}_` : name;
}

const two = (number: number) => String(number).padStart(2, '0');

export interface Title {
  kind: Kind;
  id: number;
  title: string;
  year: number | null;
  /** All the names it has, to find a folder that is there already. */
  names: string[];
  /** The folder where Jellyfin has it. */
  jellyfinFolder: string | null;
}

const titleName = (title: Title) => safeName(title.title) + (title.year ? ` (${title.year})` : '');

/** The name of a video without the extension. */
export function videoName(title: Title, season: number | null, episodes: number[], resolution: Resolution | null): string {
  const part = season === null ? '' : ` S${two(season)}E${two(episodes[0]!)}${episodes.length > 1 ? `-E${two(episodes.at(-1)!)}` : ''}`;
  return titleName(title) + part + (resolution ? ` [${resolution}]` : '');
}

/** Whether a path is inside a folder. */
function isInside(folder: string, name: string): boolean {
  const relative = path.relative(folder, name);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

const slashes = (value: string) => value.replaceAll('\\', '/').replace(/\/+$/, '');

/** Finds a downloaded file. The path comes from a torrent, so it must not lead anywhere else. */
export async function sourceOf(folders: LibraryFolders, savePath: string, file: string): Promise<string> {
  const there = slashes(folders.downloadsThere);
  const saved = slashes(savePath);
  const isWindows = /^[a-z]:/i.test(there);
  const [a, b] = isWindows ? [there.toLowerCase(), saved.toLowerCase()] : [there, saved];
  if (b !== a && !b.startsWith(`${a}/`)) throw new AppError(409, 'library-outside', savePath);
  const root = path.resolve(folders.downloadsHere);
  const name = path.resolve(root, `.${saved.slice(there.length)}`, file);
  if (!isInside(root, name)) throw new AppError(409, 'import-file-missing', file);
  const found = await look(name).catch(() => null);
  if (!found) {
    if (!(await look(root).catch(() => null))) throw new AppError(503, 'library-folder', folders.downloadsHere);
    throw new AppError(409, 'import-file-missing', file);
  }
  // Links could point to any file on the server.
  if (!found.isFile() || !isInside(await realpath(root), await realpath(name))) throw new AppError(409, 'import-file-missing', file);
  return name;
}

const dirs = async (folder: string) => (await readdir(folder, { withFileTypes: true })).filter((item) => item.isDirectory()).map((item) => item.name);

/** The folder of a title in the library. It can already be there under another name. */
async function titleFolder(root: string, title: Title): Promise<string> {
  const all = await dirs(root).catch(() => {
    throw new AppError(503, 'library-folder', root);
  });
  if (title.jellyfinFolder && all.includes(title.jellyfinFolder)) return title.jellyfinFolder;
  const names = new Set(title.names.map((name) => wordsOf(name).join(' ')));
  const found = all.find((folder) => {
    const tag = /[[{]tmdb(?:id)?[-=](\d+)[\]}]/i.exec(folder);
    if (tag) return Number(tag[1]) === title.id;
    const match = /^(.+?) *\((\d{4})\)/.exec(folder);
    return match !== null && title.year !== null && Number(match[2]) === title.year && names.has(wordsOf(match[1]!).join(' '));
  });
  return found ?? titleName(title);
}

async function seasonFolder(folder: string, season: number): Promise<string> {
  const all = await dirs(folder).catch(() => []);
  const found = all.find((name) => (season === 0 && /^specials$/i.test(name)) || Number(/^(?:season|series|serie|série|sezona|sezóna|řada|staffel|s) ?0*(\d{1,3})$/i.exec(name)?.[1] ?? /^0*(\d{1,3})\. ?(?:série|serie|sezóna|řada)$/i.exec(name)?.[1] ?? -1) === season);
  return found ?? `Season ${two(season)}`;
}

export interface Existing {
  /** The whole path. */
  file: string;
  season: number | null;
  episodes: number[];
}

/** Videos of the title that the library already has. */
async function existingVideos(folder: string, kind: Kind): Promise<Existing[]> {
  const read = async (where: string) => readdir(where, { withFileTypes: true }).catch((error: unknown) => (codeOf(error) === 'ENOENT' ? [] : Promise.reject(writeError(error))));
  const top = await read(folder);
  const isMain = (name: string) => isVideo(name) && !/-(?:trailer|sample|featurette|behindthescenes|deleted|interview|scene|short|clip|other|extra)$/i.test(stemOf(name));
  if (kind === 'movie') return top.filter((item) => !item.isDirectory() && isMain(item.name)).map((item) => ({ file: path.join(folder, item.name), season: null, episodes: [] }));
  const result: Existing[] = [];
  const add = (where: string, name: string, season: number | null) => {
    const info = readRelease(stemOf(name));
    if (isMain(name) && info.episodes.length > 0) result.push({ file: path.join(where, name), season: info.seasons[0] ?? season, episodes: info.episodes });
  };
  for (const item of top) {
    if (!item.isDirectory()) {
      add(folder, item.name, null);
      continue;
    }
    const season = /^specials$/i.test(item.name) ? 0 : (readRelease(item.name).seasons[0] ?? null);
    for (const inner of await read(path.join(folder, item.name))) if (!inner.isDirectory()) add(path.join(folder, item.name), inner.name, season);
  }
  return result;
}

export class Library {
  readonly folders: LibraryFolders;
  constructor(folders: LibraryFolders) {
    this.folders = folders;
  }

  root(kind: Kind): string {
    return path.resolve(kind === 'movie' ? this.folders.movies : this.folders.series);
  }

  /** The path to show, the same on every system. */
  shown(kind: Kind, name: string): string {
    return path.relative(this.root(kind), name).replaceAll('\\', '/');
  }

  async titleFolder(title: Title): Promise<string> {
    const root = this.root(title.kind);
    const folder = path.resolve(root, await titleFolder(root, title));
    if (!isInside(root, folder)) throw new AppError(500, 'import-write', 'path');
    return folder;
  }

  seasonFolder = async (folder: string, season: number | null) => (season === null ? folder : path.join(folder, await seasonFolder(folder, season)));

  existing = existingVideos;

  /** Whether the library already has exactly this file, for example after an import that was interrupted. */
  async isSame(source: string, target: string): Promise<boolean> {
    const [a, b] = await Promise.all([look(source), look(target)]);
    if (!a || !b?.isFile()) return false;
    return (a.ino === b.ino && a.dev === b.dev) || (this.folders.copy && a.size === b.size && a.mtimeMs / 1000n === b.mtimeMs / 1000n);
  }

  async prepare(kind: Kind, folder: string): Promise<void> {
    const root = this.root(kind);
    if (!(await look(root).catch(() => null))) throw new AppError(503, 'library-folder', root);
    try {
      await mkdir(folder, { recursive: true });
      // A link in the library could lead out of it.
      if (!isInside(await realpath(root), await realpath(folder))) throw new AppError(500, 'import-write', 'path');
    } catch (error) {
      throw writeError(error);
    }
  }

  /** Puts a file into the library. What is there stays, unless it is in `replace`. */
  async place(source: string, target: string, replace: string[], signal: AbortSignal): Promise<void> {
    const part = `${target}.stackr-part`;
    let from = source;
    const moved: { from: string; to: string }[] = [];
    try {
      // Copied first, so that the old file is away only for a moment.
      if (!(await this.#canLink(source, `${target}.stackr-test`))) {
        if (!this.folders.copy) throw new AppError(409, 'library-links');
        await rm(part, { force: true });
        await copyFile(source, part, signal);
        from = part;
      }
      for (const old of replace) {
        const aside = `${old}.stackr-old`;
        if (await look(aside)) throw new AppError(409, 'import-exists', path.basename(aside));
        await rename(old, aside);
        moved.push({ from: old, to: aside });
      }
      // Renaming would silently overwrite.
      if (await look(target)) throw new AppError(409, 'import-exists', path.basename(target));
      if (from === source) await link(source, target);
      else await rename(part, target);
    } catch (error) {
      for (const { from: old, to } of moved) await rename(to, old).catch(() => {});
      await rm(part, { force: true }).catch(() => {});
      throw writeError(codeOf(error) === 'EEXIST' ? new AppError(409, 'import-exists', path.basename(target)) : error);
    }
    for (const { to } of moved) await rm(to, { force: true }).catch(() => {});
  }

  /** Saves subtitles next to a video. Replaces only `own`, the file that Stackr made there before. Returns the name. */
  async saveSubtitle(kind: Kind, video: string, language: string, data: Buffer, own: string | null): Promise<string> {
    const folder = path.dirname(video);
    await this.prepare(kind, folder);
    try {
      let name = own;
      for (let number = 1; name === null; number++) {
        const candidate = `${stemOf(path.basename(video))}.${language}${number > 1 ? `.${number}` : ''}.srt`;
        if (!(await look(path.join(folder, candidate)))) name = candidate;
      }
      const part = path.join(folder, `${name}.stackr-part`);
      try {
        await writeFile(part, data);
        await rename(part, path.join(folder, name));
      } finally {
        await rm(part, { force: true }).catch(() => {});
      }
      return name;
    } catch (error) {
      throw writeError(error);
    }
  }

  async #canLink(source: string, test: string): Promise<boolean> {
    try {
      await rm(test, { force: true });
      await link(source, test);
    } catch (error) {
      if (['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EMLINK', 'EINVAL', 'EISDIR', 'UNKNOWN'].includes(codeOf(error))) return false;
      throw error;
    }
    await unlink(test);
    return true;
  }
}

const isFolder = async (name: string) => (await stat(name).catch(() => null))?.isDirectory() === true;

/** A quick look for the settings page, writes nothing. */
export async function lookAtFolders(folders: LibraryFolders): Promise<AppError | null> {
  for (const folder of [folders.downloadsHere, folders.movies, folders.series]) if (!(await isFolder(folder))) return new AppError(400, 'library-folder', folder);
  for (const folder of [folders.movies, folders.series]) if (!(await access(folder, constants.W_OK).then(() => true, () => false))) return new AppError(400, 'library-readonly', folder);
  return null;
}

/** Really tries it with a small file, because only that shows whether hardlinks work between the folders. */
export async function checkFolders(folders: LibraryFolders): Promise<void> {
  for (const folder of [folders.downloadsHere, folders.movies, folders.series]) if (!path.isAbsolute(folder)) throw new AppError(400, 'library-folder', folder);
  const problem = await lookAtFolders(folders);
  if (problem) throw problem;
  // Downloads inside the library would show up in Jellyfin twice, and the other way round it could import itself.
  const [downloads, movies, series] = await Promise.all([folders.downloadsHere, folders.movies, folders.series].map((folder) => realpath(folder)));
  const overlap = (a: string, b: string) => a === b || isInside(a, b) || isInside(b, a);
  if (overlap(downloads!, movies!) || overlap(downloads!, series!) || movies === series) throw new AppError(400, 'library-same');

  const name = `.stackr-${randomBytes(6).toString('hex')}`;
  for (const root of [movies!, series!]) {
    const own = path.join(root, `${name}-test`);
    await writeFile(own, '', { flag: 'wx' }).catch(() => {
      throw new AppError(400, 'library-readonly', root);
    });
    await rm(own, { force: true });
  }
  if (folders.copy) return;
  const probe = path.join(downloads!, name);
  try {
    const canWrite = await writeFile(probe, '', { flag: 'wx' }).then(() => true, () => false);
    for (const root of [movies!, series!]) {
      if (canWrite) {
        const target = path.join(root, name);
        await link(probe, target).catch(() => {
          throw new AppError(400, 'library-links', root);
        });
        await rm(target, { force: true });
        // Downloads can be read only for Stackr. Then at least the disk has to be the same.
      } else if ((await stat(downloads!)).dev !== (await stat(root)).dev) throw new AppError(400, 'library-links', root);
    }
  } finally {
    await rm(probe, { force: true }).catch(() => {});
  }
}
