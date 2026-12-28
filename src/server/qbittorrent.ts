import type { DownloadState } from '../shared/api.ts';
import type { Settings, SettingValues } from './db.ts';
import { AppError } from './errors.ts';
import { ask, OutsideError, type OutsideAnswer } from './outside.ts';

/** Marks what belongs to Stackr. Nothing without it is ever changed. */
export const CATEGORY = 'stackr';

type Login = SettingValues['qbittorrent'];

export interface LiveTorrent {
  hash: string;
  category: string;
  state: DownloadState;
  progress: number;
  speed: number;
  secondsLeft: number | null;
  seeders: number;
  size: number;
  /** Everything is downloaded and nothing is being moved or checked. */
  isReady: boolean;
  savePath: string;
}

export interface TorrentFile {
  /** From the folder where the torrent is saved. */
  path: string;
  size: number;
}

interface RawTorrent {
  hash: string;
  category?: string;
  state?: string;
  progress?: number;
  dlspeed?: number;
  eta?: number;
  num_seeds?: number;
  size?: number;
  save_path?: string;
}

/** qBittorrent says this instead of "never". */
const NEVER = 8_640_000;

/** Version 5 renamed "paused" to "stopped". */
function stateOf(raw: RawTorrent): DownloadState {
  const state = raw.state ?? '';
  if (state === 'error' || state === 'missingFiles') return 'error';
  if (/UP$|^uploading$/.test(state)) return 'done';
  if (state === 'pausedDL' || state === 'stoppedDL') return 'paused';
  if (state === 'queuedDL') return 'waiting';
  if (state === 'stalledDL') return 'stalled';
  if (/DL$|^(downloading|allocating|moving|checkingResumeData)$/.test(state)) return state === 'moving' && raw.progress === 1 ? 'done' : 'downloading';
  return 'unknown';
}

export function cleanBase(value: string): string {
  const url = URL.canParse(value.trim()) ? new URL(value.trim()) : null;
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) throw new AppError(400, 'qbittorrent-url');
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

export class QBittorrent {
  readonly #settings: Settings;
  /** Older versions call the cookie SID, newer ones have their own name for every port. */
  #cookie: string | null = null;
  #signingIn: Promise<string | null> | null = null;

  constructor(settings: Settings) {
    this.#settings = settings;
  }

  get isSet(): boolean {
    return this.#settings.get('qbittorrent') !== null;
  }

  #login(): Login {
    const login = this.#settings.get('qbittorrent');
    if (!login) throw new AppError(400, 'qbittorrent-missing');
    return login;
  }

  async #ask(login: Login, path: string, cookie: string | null, body?: string | FormData): Promise<OutsideAnswer> {
    return ask(`${login.url}/api/v2/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      // It refuses requests that look like they come from another website.
      headers: { referer: login.url, ...(cookie ? { cookie } : {}), ...(typeof body === 'string' ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
      ...(body === undefined ? {} : { body }),
      // The password must not follow a redirect to somewhere else.
      follow: false,
    }).catch((error: unknown) => {
      throw error instanceof OutsideError ? new AppError(502, 'qbittorrent-unreachable') : error;
    });
  }

  async #signIn(login: Login): Promise<string | null> {
    const answer = await this.#ask(login, 'auth/login', null, new URLSearchParams({ username: login.name, password: login.password }).toString());
    if (answer.status === 403) throw new AppError(400, 'qbittorrent-banned');
    if (answer.status === 401 || (answer.status === 200 && answer.text.trim() === 'Fails.')) throw new AppError(400, 'qbittorrent-login');
    if (answer.status !== 204 && !(answer.status === 200 && answer.text.trim() === 'Ok.')) throw new AppError(400, 'qbittorrent-error', String(answer.status));
    // There is none when qBittorrent trusts this address without a password.
    return answer.headers.getSetCookie().map((cookie) => cookie.split(';')[0]!).join('; ') || null;
  }

  /** Signs in and gives the version. Doesn't store anything. */
  async check(login: Login): Promise<string> {
    const cookie = await this.#signIn(login);
    const answer = await this.#ask(login, 'app/version', cookie);
    if (answer.status !== 200 || !/^v?\d+\./.test(answer.text.trim())) throw new AppError(400, 'qbittorrent-error', String(answer.status));
    return answer.text.trim().replace(/^v/, '');
  }

  async #call(path: string, body?: () => string | FormData): Promise<OutsideAnswer> {
    const login = this.#login();
    const known = this.#cookie;
    let answer = known ? await this.#ask(login, path, known, body?.()) : null;
    // It forgets who is signed in after an hour or a restart.
    if (!answer || answer.status === 403 || answer.status === 401) {
      answer = await this.#ask(login, path, await this.#freshCookie(login, known), body?.());
    }
    return answer;
  }

  /** One sign-in for everything that asks at the same time. A few wrong ones in a row would get Stackr banned. */
  async #freshCookie(login: Login, refused: string | null): Promise<string | null> {
    if (this.#cookie && this.#cookie !== refused) return this.#cookie;
    const signingIn = (this.#signingIn ??= this.#signIn(login));
    try {
      const cookie = await signingIn;
      // The login may have changed in the meantime.
      if (this.#signingIn === signingIn) this.#cookie = cookie;
      return cookie;
    } finally {
      if (this.#signingIn === signingIn) this.#signingIn = null;
    }
  }

  /** For after the login changes. */
  forget(): void {
    this.#cookie = null;
    this.#signingIn = null;
  }

  async version(): Promise<string> {
    const answer = await this.#call('app/version');
    if (answer.status !== 200) throw new AppError(502, 'qbittorrent-error', String(answer.status));
    return answer.text.trim().replace(/^v/, '');
  }

  async #list(query: Record<string, string>): Promise<LiveTorrent[]> {
    const answer = await this.#call(`torrents/info?${new URLSearchParams(query)}`);
    if (answer.status !== 200) throw new AppError(502, 'qbittorrent-error', String(answer.status));
    let raw: RawTorrent[];
    try {
      raw = JSON.parse(answer.text) as RawTorrent[];
    } catch {
      throw new AppError(502, 'qbittorrent-error');
    }
    return raw.map((item) => ({
      hash: item.hash.toLowerCase(),
      category: item.category ?? '',
      state: stateOf(item),
      progress: item.progress ?? 0,
      speed: item.dlspeed ?? 0,
      secondsLeft: item.eta !== undefined && item.eta >= 0 && item.eta < NEVER ? item.eta : null,
      seeders: item.num_seeds ?? 0,
      size: item.size ?? 0,
      isReady: item.progress === 1 && stateOf(item) === 'done' && item.state !== 'moving' && item.state !== 'checkingUP',
      savePath: item.save_path ?? '',
    }));
  }

  /** The files that were wanted and are complete. */
  async files(hash: string): Promise<TorrentFile[]> {
    const answer = await this.#call(`torrents/files?${new URLSearchParams({ hash })}`);
    if (answer.status !== 200) throw new AppError(502, 'qbittorrent-error', String(answer.status));
    try {
      const raw = JSON.parse(answer.text) as { name: string; size: number; progress: number; priority: number }[];
      return raw.filter((file) => file.progress === 1 && file.priority !== 0).map((file) => ({ path: file.name.replaceAll('\\', '/'), size: file.size }));
    } catch {
      throw new AppError(502, 'qbittorrent-error');
    }
  }

  async defaultSavePath(): Promise<string> {
    const answer = await this.#call('app/defaultSavePath');
    if (answer.status !== 200) throw new AppError(502, 'qbittorrent-error', String(answer.status));
    return answer.text.trim();
  }

  ours(): Promise<LiveTorrent[]> {
    return this.#list({ category: CATEGORY });
  }

  /** Whatever category they have. */
  async find(hashes: string[]): Promise<LiveTorrent[]> {
    const result: LiveTorrent[] = [];
    for (let i = 0; i < hashes.length; i += 50) result.push(...(await this.#list({ hashes: hashes.slice(i, i + 50).join('|') })));
    return result;
  }

  async add(torrent: { hashes: string[]; magnet: string } | { hashes: string[]; file: Buffer }): Promise<void> {
    // 409 means it already exists.
    const category = await this.#call('torrents/createCategory', () => new URLSearchParams({ category: CATEGORY, savePath: '' }).toString());
    if (category.status !== 200 && category.status !== 204 && category.status !== 409) throw new AppError(502, 'qbittorrent-error', String(category.status));
    const answer = await this.#call('torrents/add', () => {
      const form = new FormData();
      if ('magnet' in torrent) form.set('urls', torrent.magnet);
      else form.set('torrents', new Blob([new Uint8Array(torrent.file)], { type: 'application/x-bittorrent' }), 'stackr.torrent');
      form.set('category', CATEGORY);
      return form;
    });
    if (answer.status === 415 || answer.text.trim() === 'Fails.') throw new AppError(502, 'qbittorrent-refused');
    if (answer.status < 200 || answer.status > 299) throw new AppError(502, 'qbittorrent-error', String(answer.status));
    // Versions differ in how they answer, so the only proof is that the torrent is there. It appears after a moment.
    for (let attempt = 0; attempt < 12; attempt++) {
      if ((await this.find(torrent.hashes)).length > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    throw new AppError(502, 'qbittorrent-refused');
  }

  async remove(hash: string, deleteFiles: boolean): Promise<void> {
    const answer = await this.#call('torrents/delete', () => new URLSearchParams({ hashes: hash, deleteFiles: String(deleteFiles) }).toString());
    if (answer.status < 200 || answer.status > 299) throw new AppError(502, 'qbittorrent-error', String(answer.status));
  }
}
