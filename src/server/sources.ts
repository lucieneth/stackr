import { XMLParser } from 'fast-xml-parser';
import type { ApiError, Source, SourceAbilities, SourceType } from '../shared/api.ts';
import type { Db } from './db.ts';
import { AppError, notFound } from './errors.ts';
import { ask, OutsideError } from './outside.ts';

/** Prowlarr asks the site behind it first, and that takes a while. */
const TIMEOUT_MS = 45_000;

export interface SourceInput {
  name: string;
  type: SourceType;
  url: string;
  apiKey: string;
  enabled: boolean;
}

interface SourceRow {
  id: number;
  name: string;
  type: SourceType;
  url: string;
  api_key: string;
  enabled: number;
  abilities: string | null;
  checked_at: number | null;
  error: string | null;
}

type Xml = Record<string, unknown>;
const isXml = (value: unknown): value is Xml => typeof value === 'object' && value !== null;
const child = (node: unknown, name: string): Xml => {
  const value = isXml(node) ? node[name] : undefined;
  return isXml(value) ? value : {};
};
const text = (value: unknown): string => (typeof value === 'string' ? value : isXml(value) && typeof value['#text'] === 'string' ? value['#text'] : '');
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === undefined ? [] : [value]);

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', removeNSPrefix: true, parseTagValue: false, parseAttributeValue: false, htmlEntities: true });

export function parseXml(content: string): Xml {
  // No feed needs its own entities, and they are a known way to eat all memory.
  if (!content.trimStart().startsWith('<') || /<!ENTITY/i.test(content)) throw new AppError(400, 'source-not-xml');
  try {
    return parser.parse(content) as Xml;
  } catch {
    throw new AppError(400, 'source-not-xml');
  }
}

/** The address of the torrent of one item in a feed: a magnet link or a .torrent file. */
export function torrentLink(item: unknown): string | null {
  if (!isXml(item)) return null;
  const attributes = list(item['attr']).filter(isXml);
  const magnet = attributes.find((attribute) => text(attribute['@name']).toLowerCase() === 'magneturl');
  if (magnet && text(magnet['@value'])) return text(magnet['@value']);
  if (isTorrentAddress(text(item['magnetURI']))) return text(item['magnetURI']);
  for (const enclosure of list(item['enclosure'])) {
    const url = isXml(enclosure) ? text(enclosure['@url']) : '';
    if (url && isXml(enclosure) && (text(enclosure['@type']).includes('bittorrent') || isTorrentAddress(url))) return url;
  }
  return [text(item['link']), text(item['guid'])].find(isTorrentAddress) ?? null;
}

const isTorrentAddress = (url: string) => /^magnet:\?/i.test(url) || /^https?:\/\/[^?#]+\.torrent([?#]|$)/i.test(url);

export interface FeedItem {
  name: string;
  link: string;
  size: number | null;
  publishedAt: number | null;
  seeders: number | null;
  leechers: number | null;
  hash: string | null;
  /** Null when the source doesn't say. */
  isPrivate: boolean | null;
}

const number = (value: string): number | null => (/^\d+$/.test(value.trim()) ? Number(value) : null);

/** Bytes, or "1.4 GiB" the way some feeds write it. */
function readSize(value: string): number | null {
  const match = /^\s*([\d.]+)\s*([KMGT]?)(i?)B?\s*$/i.exec(value);
  if (!match || Number.isNaN(Number(match[1]))) return null;
  const power = ['', 'K', 'M', 'G', 'T'].indexOf(match[2]!.toUpperCase());
  return Math.round(Number(match[1]) * (match[3] ? 1024 : 1000) ** power) || null;
}

/** Everything in a feed that has a torrent. */
export function readItems(xml: Xml): FeedItem[] {
  return list(child(xml['rss'], 'channel')['item']).flatMap((item) => {
    const link = torrentLink(item);
    if (!isXml(item) || !link) return [];
    const attributes = new Map(list(item['attr']).filter(isXml).map((attribute) => [text(attribute['@name']).toLowerCase(), text(attribute['@value'])]));
    // Torznab has attributes, plain feeds have elements of their own.
    const read = (...names: string[]) => names.map((name) => attributes.get(name.toLowerCase()) || text(item[name])).find(Boolean) ?? '';
    const enclosure = list(item['enclosure']).filter(isXml)[0];
    const seeders = number(read('seeders', 'seeds'));
    const peers = number(read('peers'));
    const hash = read('infohash', 'infoHash').toLowerCase();
    const date = Date.parse(text(item['pubDate']));
    // Prowlarr and Jackett both say it, each in its own place.
    const type = [text(child(item, 'prowlarrindexer')['@type']), text(item['type'])].map((value) => value.toLowerCase()).find((value) => ['public', 'semi-private', 'private'].includes(value));
    return [
      {
        name: text(item['title']).trim().slice(0, 500),
        link,
        size: readSize(read('size', 'contentLength')) ?? readSize(text(enclosure?.['@length'])),
        publishedAt: Number.isNaN(date) ? null : date,
        seeders,
        leechers: number(read('leechers')) ?? (peers !== null && seeders !== null ? Math.max(0, peers - seeders) : null),
        hash: /^[0-9a-f]{40}$/.test(hash) ? hash : null,
        isPrivate: type ? type !== 'public' : null,
      },
    ];
  });
}

/** A source with its secrets, only for asking it. */
export interface OpenSource {
  id: number;
  name: string;
  type: SourceType;
  url: string;
  apiKey: string;
  abilities: SourceAbilities | null;
}

/** An empty query gets the newest. */
export async function askSource(source: OpenSource, query: Record<string, string>, signal: AbortSignal): Promise<FeedItem[]> {
  const xml = await fetchXml(source.type === 'rss' ? source.url : torznabUrl(source.url, source.apiKey, query), signal);
  if (!isXml(xml['rss'])) throw new AppError(400, 'source-not-xml');
  return readItems(xml);
}

async function fetchXml(url: string, signal?: AbortSignal): Promise<Xml> {
  const answer = await ask(url, { timeoutMs: TIMEOUT_MS, signal, headers: { accept: 'application/rss+xml, application/xml, text/xml' } }).catch((error: unknown) => {
    if (!(error instanceof OutsideError)) throw error;
    throw new AppError(400, error.problem === 'timeout' ? 'source-timeout' : 'source-unreachable');
  });
  // Torznab describes its errors in the answer, some servers with a status of an error and some without.
  let xml: Xml | null = null;
  try {
    xml = parseXml(answer.text);
  } catch (error) {
    if (answer.status === 200) throw error;
  }
  const refusal = xml?.['error'];
  if (isXml(refusal)) {
    const code = Number(text(refusal['@code']));
    // 100 to 199 are problems with the account or key.
    if (code >= 100 && code < 200) throw new AppError(400, 'source-key');
    throw new AppError(400, 'source-refused', text(refusal['@description']).slice(0, 200));
  }
  if (answer.status === 401 || answer.status === 403) throw new AppError(400, 'source-key');
  if (answer.status === 429) throw new AppError(400, 'source-limit');
  if (answer.status !== 200 || !xml) throw new AppError(400, 'source-status', String(answer.status));
  return xml;
}

export function torznabUrl(base: string, apiKey: string, query: Record<string, string>): string {
  const url = new URL(base);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  if (apiKey) url.searchParams.set('apikey', apiKey);
  return url.href;
}

/** Counts items and those with a torrent. */
function readFeed(xml: Xml): { title: string; items: number; torrents: number } {
  const channel = child(xml['rss'], 'channel');
  if (!isXml(xml['rss'])) throw new AppError(400, 'source-not-xml');
  const items = list(channel['item']);
  return { title: text(channel['title']), items: items.length, torrents: items.filter((item) => torrentLink(item)).length };
}

function readCaps(xml: Xml): Omit<SourceAbilities, 'found'> {
  const caps = xml['caps'];
  if (!isXml(caps)) throw new AppError(400, 'source-not-xml');
  const searching = child(caps, 'searching');
  const mode = (name: string) => {
    const node = child(searching, name);
    const params = text(node['@supportedParams']).toLowerCase().split(',').map((param) => param.trim());
    return { available: text(node['@available']).toLowerCase() === 'yes', ids: params.filter((param) => param.endsWith('id')) };
  };
  const movie = mode('movie-search');
  const tv = mode('tv-search');
  return {
    title: text(child(caps, 'server')['@title']),
    search: mode('search').available,
    movieSearch: movie.available,
    tvSearch: tv.available,
    movieIds: movie.available ? movie.ids : [],
    tvIds: tv.available ? tv.ids : [],
  };
}

type Address = Pick<SourceInput, 'type' | 'url' | 'apiKey'>;

/** Accepts an address with the key inside, the way Prowlarr and Jackett copy it. */
export function cleanAddress(input: Address): Address {
  let url: URL;
  try {
    url = new URL(input.url.trim());
  } catch {
    throw new AppError(400, 'invalid', 'url');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new AppError(400, 'invalid', 'url');
  url.hash = '';
  if (input.type === 'rss') return { type: 'rss', url: url.href, apiKey: '' };
  const apiKey = input.apiKey.trim() || (url.searchParams.get('apikey') ?? '');
  for (const name of ['apikey', 't', 'q', 'cat', 'limit', 'offset']) url.searchParams.delete(name);
  if (!/\/api\/?$/.test(url.pathname)) url.pathname = `${url.pathname.replace(/\/+$/, '')}/api`;
  return { type: 'torznab', url: url.href, apiKey };
}

export async function testSource(address: Address): Promise<SourceAbilities> {
  if (address.type === 'rss') {
    const feed = readFeed(await fetchXml(address.url));
    if (feed.items > 0 && feed.torrents === 0) throw new AppError(400, 'source-no-torrents');
    return { title: feed.title, search: false, movieSearch: false, tvSearch: false, movieIds: [], tvIds: [], found: feed.torrents };
  }
  const caps = readCaps(await fetchXml(torznabUrl(address.url, address.apiKey, { t: 'caps' })));
  // Many servers describe themselves to anybody, only a search proves that the key is right.
  const feed = readFeed(await fetchXml(torznabUrl(address.url, address.apiKey, { t: 'search' })));
  if (feed.items > 0 && feed.torrents === 0) throw new AppError(400, 'source-no-torrents');
  return { ...caps, title: caps.title || feed.title, found: feed.torrents };
}

/** The address without anything that could be a secret. */
function shownAddress(row: SourceRow): string {
  const url = new URL(row.url);
  return row.type === 'rss' ? url.origin : url.origin + url.pathname;
}

export class Sources {
  readonly #db: Db;
  constructor(db: Db) {
    this.#db = db;
  }

  #row(id: number): SourceRow {
    const row = this.#db.prepare('SELECT * FROM sources WHERE id = ?').get(id) as SourceRow | undefined;
    if (!row) throw notFound();
    return row;
  }

  #toApi(row: SourceRow): Source {
    return {
      id: row.id,
      name: row.name,
      type: row.type,
      address: shownAddress(row),
      hasKey: row.api_key !== '',
      enabled: row.enabled === 1,
      abilities: row.abilities ? (JSON.parse(row.abilities) as SourceAbilities) : null,
      checkedAt: row.checked_at,
      error: row.error ? (JSON.parse(row.error) as ApiError) : null,
    };
  }

  list(): Source[] {
    return (this.#db.prepare('SELECT * FROM sources ORDER BY name COLLATE NOCASE, id').all() as SourceRow[]).map((row) => this.#toApi(row));
  }

  open(): OpenSource[] {
    return (this.#db.prepare('SELECT * FROM sources WHERE enabled = 1 ORDER BY name COLLATE NOCASE, id').all() as SourceRow[]).map((row) => ({
      id: row.id,
      name: row.name,
      type: row.type,
      url: row.url,
      apiKey: row.api_key,
      abilities: row.abilities ? (JSON.parse(row.abilities) as SourceAbilities) : null,
    }));
  }

  /** Tests the source first. `force` keeps one that doesn't work right now. */
  async add(input: SourceInput, force: boolean): Promise<Source> {
    const address = cleanAddress(input);
    const result = await this.#try(address, force);
    const { lastInsertRowid } = this.#db
      .prepare('INSERT INTO sources (name, type, url, api_key, enabled, abilities, checked_at, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(input.name, address.type, address.url, address.apiKey, input.enabled ? 1 : 0, result.abilities, Date.now(), result.error);
    return this.#toApi(this.#row(Number(lastInsertRowid)));
  }

  /** An empty address or key means the old one, because the page never gets to see them. */
  async edit(id: number, change: { name: string; url: string; apiKey: string }, force: boolean): Promise<Source> {
    const old = this.#row(id);
    let address: Address = { type: old.type, url: old.url, apiKey: old.api_key };
    if (change.url || change.apiKey) {
      const next = cleanAddress({ type: old.type, url: change.url || old.url, apiKey: change.apiKey });
      if (!next.apiKey && old.api_key) {
        // The old key must not be sent to a different server.
        if (new URL(next.url).origin !== new URL(old.url).origin) throw new AppError(400, 'source-key-again');
        next.apiKey = old.api_key;
      }
      address = next;
    }
    if (address.url === old.url && address.apiKey === old.api_key) {
      this.#db.prepare('UPDATE sources SET name = ? WHERE id = ?').run(change.name, id);
      return this.#toApi(this.#row(id));
    }
    const result = await this.#try(address, force);
    this.#db
      .prepare('UPDATE sources SET name = ?, url = ?, api_key = ?, abilities = ?, checked_at = ?, error = ? WHERE id = ?')
      .run(change.name, address.url, address.apiKey, result.abilities, Date.now(), result.error, id);
    return this.#toApi(this.#row(id));
  }

  enable(id: number, enabled: boolean): Source {
    this.#row(id);
    this.#db.prepare('UPDATE sources SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, id);
    return this.#toApi(this.#row(id));
  }

  /** A failure is an answer too, it is stored and shown at the source. */
  async test(id: number): Promise<Source> {
    const row = this.#row(id);
    const result = await this.#try({ type: row.type, url: row.url, apiKey: row.api_key }, true);
    // What the source could do before is still the best guess when it is only down now.
    this.#db
      .prepare('UPDATE sources SET abilities = COALESCE(?, abilities), checked_at = ?, error = ? WHERE id = ? AND url = ? AND api_key = ?')
      .run(result.abilities, Date.now(), result.error, id, row.url, row.api_key);
    return this.#toApi(this.#row(id));
  }

  remove(id: number): void {
    this.#row(id);
    this.#db.prepare('DELETE FROM sources WHERE id = ?').run(id);
  }

  async #try(address: Address, force: boolean): Promise<{ abilities: string | null; error: string | null }> {
    try {
      return { abilities: JSON.stringify(await testSource(address)), error: null };
    } catch (error) {
      if (!force || !(error instanceof AppError)) throw error;
      return { abilities: null, error: JSON.stringify(error.toApi()) };
    }
  }
}
