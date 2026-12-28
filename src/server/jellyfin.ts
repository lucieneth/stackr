import { createHash } from 'node:crypto';
import type { Kind } from '../shared/api.ts';
import { Cache } from './cache.ts';
import type { Settings, SettingValues } from './db.ts';
import { AppError } from './errors.ts';
import { ask, OutsideError, type OutsideAnswer } from './outside.ts';
import { APP_VERSION } from './version.ts';

const LIBRARY_TTL_MS = 5 * 60_000;
/** The first look into a big library can take long, and search should not wait for it. */
const LIBRARY_PATIENCE_MS = 3000;

export interface JellyfinUser {
  id: string;
  name: string;
  isAdmin: boolean;
  isDisabled: boolean;
}

interface RawUser {
  Id: string;
  Name: string;
  Policy?: { IsAdministrator?: boolean; IsDisabled?: boolean };
}

const toUser = (raw: RawUser): JellyfinUser => ({
  id: raw.Id,
  name: raw.Name,
  isAdmin: raw.Policy?.IsAdministrator === true,
  isDisabled: raw.Policy?.IsDisabled === true,
});

function authorization(device: string, token?: string): string {
  const parts = { Client: 'Stackr', Device: 'Stackr', DeviceId: device, Version: APP_VERSION, ...(token ? { Token: token } : {}) };
  return `MediaBrowser ${Object.entries(parts).map(([key, value]) => `${key}="${encodeURIComponent(value)}"`).join(', ')}`;
}

interface CallOptions {
  method?: string;
  token?: string;
  device?: string;
  body?: unknown;
  timeoutMs?: number;
}

async function call(url: string, path: string, options: CallOptions = {}): Promise<OutsideAnswer> {
  const headers: Record<string, string> = { authorization: authorization(options.device ?? 'stackr', options.token), accept: 'application/json' };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  try {
    return await ask(url + path, {
      method: options.method ?? 'GET',
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      maxBytes: 100 * 1024 * 1024,
    });
  } catch (error) {
    if (error instanceof OutsideError) throw new AppError(502, 'jellyfin-unreachable');
    throw error;
  }
}

function json<T>(answer: OutsideAnswer): T {
  if (answer.status < 200 || answer.status > 299) throw new AppError(502, 'jellyfin-error', String(answer.status));
  try {
    return JSON.parse(answer.text) as T;
  } catch {
    throw new AppError(502, 'jellyfin-error');
  }
}

export interface JellyfinServer {
  url: string;
  id: string;
  name: string;
  version: string;
}

/** Turns what somebody typed or copied from the browser into the address of a Jellyfin server. */
export async function findServer(typed: string): Promise<JellyfinServer> {
  const text = typed.trim();
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `http://${text}`);
  } catch {
    throw new AppError(400, 'jellyfin-url');
  }
  if (url.username || url.password) throw new AppError(400, 'jellyfin-url');
  const base = url.origin + url.pathname.replace(/\/web(\/.*)?$/i, '').replace(/\/+$/, '');
  const suffix = '/System/Info/Public';
  const answer = await call(base, suffix);
  let info: { Id?: string; ServerName?: string; Version?: string; ProductName?: string };
  try {
    info = json(answer);
  } catch {
    throw new AppError(400, 'jellyfin-url');
  }
  if (!info?.Id || !info.Version) throw new AppError(400, 'jellyfin-url');
  // A redirect to https would turn the later POST into a GET, so the final address is kept.
  const final = answer.url.toLowerCase().endsWith(suffix.toLowerCase()) ? answer.url.slice(0, -suffix.length) : base;
  return { url: final, id: info.Id, name: info.ServerName ?? 'Jellyfin', version: info.Version };
}

/** Checks a name and password. The session made by it in Jellyfin belongs to the caller, who has to end it. */
async function signIn(url: string, name: string, password: string): Promise<{ user: JellyfinUser; token: string; device: string }> {
  // Jellyfin keeps one session for a device, so every person gets a device of their own.
  const device = `stackr-${createHash('sha256').update(name.toLowerCase()).digest('hex').slice(0, 16)}`;
  const answer = await call(url, '/Users/AuthenticateByName', { method: 'POST', device, body: { Username: name, Pw: password } });
  if (answer.status === 401 || answer.status === 403) throw new AppError(401, 'login-wrong');
  const { User, AccessToken } = json<{ User?: RawUser; AccessToken?: string }>(answer);
  if (!User?.Id || !AccessToken) throw new AppError(502, 'jellyfin-error');
  return { user: toUser(User), token: AccessToken, device };
}

async function signOut(url: string, token: string, device: string): Promise<void> {
  await call(url, '/Sessions/Logout', { method: 'POST', token, device }).catch(() => {});
}

export async function checkPassword(url: string, name: string, password: string): Promise<JellyfinUser> {
  const { user, token, device } = await signIn(url, name, password);
  await signOut(url, token, device);
  return user;
}

/** Signs in as an administrator and makes a key for Stackr. The password is not needed again. */
export async function connect(server: JellyfinServer, name: string, password: string): Promise<{ user: JellyfinUser; settings: SettingValues['jellyfin'] }> {
  const { user, token, device } = await signIn(server.url, name, password);
  try {
    if (!user.isAdmin) throw new AppError(403, 'jellyfin-not-admin');
    const list = async () => json<{ Items: { AccessToken: string; AppName: string }[] }>(await call(server.url, '/Auth/Keys', { token, device })).Items;
    const before = new Set((await list()).map((key) => key.AccessToken));
    const made = await call(server.url, '/Auth/Keys?app=Stackr', { method: 'POST', token, device });
    if (made.status > 299) throw new AppError(502, 'jellyfin-error', String(made.status));
    const key = (await list()).find((item) => item.AppName === 'Stackr' && !before.has(item.AccessToken));
    if (!key) throw new AppError(502, 'jellyfin-error');
    return { user, settings: { url: server.url, serverId: server.id, name: server.name, apiKey: key.AccessToken } };
  } finally {
    await signOut(server.url, token, device);
  }
}

/** Removes a key Stackr made earlier. A server that is gone keeps it, there is nothing to do about that. */
export async function dropKey(settings: SettingValues['jellyfin']): Promise<void> {
  await call(settings.url, `/Auth/Keys/${encodeURIComponent(settings.apiKey)}`, { method: 'DELETE', token: settings.apiKey }).catch(() => {});
}

/** What Jellyfin has, looked up by the numbers of TMDB. */
export type Library = Map<string, { id: string; path: string | null }>;
const libraryKey = (kind: Kind, tmdbId: number | string) => `${kind}:${tmdbId}`;

export class Jellyfin {
  readonly #settings: Settings;
  readonly #cache = new Cache();

  constructor(settings: Settings) {
    this.#settings = settings;
  }

  forget(): void {
    this.#cache.clear();
  }

  #connection(): SettingValues['jellyfin'] {
    const connection = this.#settings.get('jellyfin');
    if (!connection) throw new AppError(502, 'jellyfin-unreachable');
    return connection;
  }

  async #get<T>(path: string, timeoutMs?: number): Promise<T> {
    const { url, apiKey } = this.#connection();
    return json<T>(await call(url, path, { token: apiKey, ...(timeoutMs ? { timeoutMs } : {}) }));
  }

  checkPassword(name: string, password: string): Promise<JellyfinUser> {
    return checkPassword(this.#connection().url, name, password);
  }

  /** Null when the person was removed from Jellyfin. */
  async user(id: string): Promise<JellyfinUser | null> {
    const { url, apiKey } = this.#connection();
    const answer = await call(url, `/Users/${encodeURIComponent(id)}`, { token: apiKey, timeoutMs: 3000 });
    return answer.status === 404 ? null : toUser(json<RawUser>(answer));
  }

  /** Asks with the key, so it also notices that somebody removed the key. */
  async version(): Promise<string> {
    return (await this.#get<{ Version: string }>('/System/Info', 5000)).Version;
  }

  /** Null when Jellyfin doesn't answer. Search has to work without it. */
  async library(): Promise<Library | null> {
    const loading = this.#cache.get('library', LIBRARY_TTL_MS, async () => {
      const query = 'recursive=true&includeItemTypes=Movie,Series&fields=ProviderIds,Path&enableImages=false&enableUserData=false';
      const { Items } = await this.#get<{ Items: { Id: string; Type: string; Path?: string; ProviderIds?: Record<string, string> }[] }>(`/Items?${query}`, 60_000);
      const library: Library = new Map();
      for (const item of Items) {
        const tmdb = item.ProviderIds?.['Tmdb'];
        if (tmdb) library.set(libraryKey(item.Type === 'Series' ? 'tv' : 'movie', tmdb), { id: item.Id, path: item.Path ?? null });
      }
      return library;
    });
    let timer: NodeJS.Timeout | undefined;
    const patience = new Promise<null>((resolve) => (timer = setTimeout(resolve, LIBRARY_PATIENCE_MS, null)));
    return Promise.race([loading.catch(() => null), patience]).finally(() => clearTimeout(timer));
  }

  /** The name of the folder where Jellyfin has the title. The path before it can look different to Stackr. */
  async folder(kind: Kind, id: number): Promise<string | null> {
    const path = (await this.library())?.get(libraryKey(kind, id))?.path?.split(/[\\/]/).filter(Boolean);
    return path?.at(kind === 'tv' ? -1 : -2) ?? null;
  }

  /** Jellyfin looks for new files in the background, so its answer doesn't mean it found them already. */
  async refresh(): Promise<void> {
    const { url, apiKey } = this.#connection();
    const answer = await call(url, '/Library/Refresh', { method: 'POST', token: apiKey });
    if (answer.status < 200 || answer.status > 299) throw new AppError(502, 'jellyfin-error', String(answer.status));
  }

  static has(library: Library | null, kind: Kind, id: number): boolean | null {
    return library && library.has(libraryKey(kind, id));
  }

  /** The numbers of episodes that have a file, by season. Null when Jellyfin doesn't answer. */
  async episodes(tmdbId: number): Promise<Map<number, Set<number>> | null> {
    const library = await this.library();
    if (!library) return null;
    const seriesId = library.get(libraryKey('tv', tmdbId))?.id;
    if (!seriesId) return new Map();
    return this.#cache
      .get(`episodes:${seriesId}`, 60_000, async () => {
        interface RawEpisode {
          ParentIndexNumber?: number;
          IndexNumber?: number;
          IndexNumberEnd?: number;
          LocationType?: string;
        }
        const { Items } = await this.#get<{ Items: RawEpisode[] }>(`/Shows/${encodeURIComponent(seriesId)}/Episodes?isMissing=false&enableImages=false&enableUserData=false`);
        const seasons = new Map<number, Set<number>>();
        for (const item of Items) {
          if (item.LocationType === 'Virtual' || item.ParentIndexNumber === undefined || item.IndexNumber === undefined) continue;
          const season = seasons.get(item.ParentIndexNumber) ?? new Set<number>();
          // One file can hold more episodes. A broken number must not make this loop endless.
          const last = Math.min(item.IndexNumberEnd ?? item.IndexNumber, item.IndexNumber + 50);
          for (let number = item.IndexNumber; number <= last; number++) season.add(number);
          seasons.set(item.ParentIndexNumber, season);
        }
        return seasons;
      })
      .catch(() => null);
  }
}
