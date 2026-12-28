import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { CheerioAPI } from 'cheerio';
import type { SourceAbilities } from '../shared/api.ts';
import { AppError } from './errors.ts';
import { readPage } from './html.ts';
import { guardedOnce, HomeAddressError, type GuardedAnswer } from './guarded.ts';
import { OutsideError } from './outside.ts';
import { applyFilters, categoriesOf, encoderFor, hasAllWords, readRules, settingsOf, siteSize, type FieldRule, type Rules } from './rules.ts';
import type { FeedItem } from './sources.ts';
import { render, type Scope, type Value } from './template.ts';
import { readWhen } from './when.ts';

/** Reads sites directly, by the rules somebody gave to Stackr. */

const TIMEOUT_MS = 60_000;
const IDLE_MS = 24 * 60 * 60_000;
/** Sites show tens of results on a page, a hundred at most. */
const MAX_ROWS = 1000;
const PAGE_BYTES = 10 * 1024 * 1024;
const TORRENT_BYTES = 20 * 1024 * 1024;
/** A wrong password isn't tried again and again, sites lock accounts for that. */
const REFUSED_MS = 30 * 60_000;

/** Some sites give only a hash. Without a tracker it would take long to find anybody. */
const OPEN_TRACKERS = ['udp://tracker.opentrackr.org:1337/announce', 'udp://open.stealth.si:80/announce', 'udp://tracker.torrent.eu.org:451/announce', 'udp://exodus.desync.com:6969/announce'];

export interface Site {
  /** The file as it was given. */
  rules: string;
  /** The address of the site, one of those in the rules. */
  link: string;
  values: Record<string, string>;
}

interface Cookie {
  value: string;
  host: string;
  /** Also for hosts under it. */
  isWide: boolean;
  isSecure: boolean;
}

interface Session {
  cookies: Map<string, Cookie>;
  isIn: boolean;
  signingIn: Promise<void> | null;
  refused: { error: AppError; until: number } | null;
  nextAt: number;
  usedAt: number;
}

interface Page {
  status: number;
  url: URL;
  text: string;
  body: Buffer;
}

/** Everything needed to work with one site. */
interface Visit {
  rules: Rules;
  link: URL;
  values: Record<string, string>;
  session: Session;
  signal: AbortSignal;
  encode: (text: string) => string;
}

type Query = Record<string, string>;
type Picked = ReturnType<CheerioAPI>;
/** One row of results, from a page or from JSON. */
interface Row {
  read: (field: FieldRule, scope: Scope) => string | null;
}

const isYes = (value: string | undefined) => value?.toLowerCase() === 'true';
const isName = (name: string) => /user|login|mail/i.test(name);

function scopeOf({ rules, link, values }: Pick<Visit, 'rules' | 'link' | 'values'>, more: Record<string, Value>, withSecrets: boolean): Scope {
  const all = new Map<string, Value>([['.Config.sitelink', link.href], ['.Today.Year', String(new Date().getUTCFullYear())]]);
  for (const { name, type, fallback } of settingsOf(rules)) {
    const value = values[name] ?? fallback;
    const isSecret = type === 'password' || (type === 'text' && name !== 'uploader' && isName(name));
    all.set(`.Config.${name}`, isSecret && !withSecrets ? '' : type === 'checkbox' ? (isYes(value) ? 'True' : '') : value);
  }
  for (const [name, value] of Object.entries(more)) all.set(name, value);
  return (name) => all.get(name);
}

/** A bad selector is a problem of the rules, not of Stackr. */
function select<T>(selector: string, run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(400, 'rules-unsupported', selector.slice(0, 100));
  }
}

function pageRow($: CheerioAPI, row: Picked): Row {
  return {
    read(field, scope) {
      if (field.text !== undefined) return applyFilters(render(field.text, scope), field.filters, scope);
      let found = row;
      if (field.selector) {
        const selector = render(field.selector, scope);
        found = select(selector, () => (selector.startsWith(':root') ? $(selector).first() : row.is(selector) ? row : row.find(selector).first()));
        if (found.length === 0) return null;
      }
      if (field.remove) select(field.remove, () => found.find(render(field.remove!, scope)).remove());
      let value: string | undefined;
      if (field.case) {
        const match = Object.entries(field.case).find(([selector]) => select(selector, () => found.is(selector) || found.find(selector).length > 0));
        value = match && render(match[1], scope);
      } else value = field.attribute ? found.attr(field.attribute) : found.text();
      return value === undefined ? null : applyFilters(value.trim(), field.filters, scope);
    },
  };
}

/** "$.data[0].name" in JSON. */
function walk(from: unknown, path: string): unknown {
  let value = from;
  for (const [, key, index] of path.matchAll(/([^.[\]$]+)|\[(\d+)\]/g)) {
    if (typeof value !== 'object' || value === null) return undefined;
    const name = key ?? index!;
    value = Object.hasOwn(value, name) ? (value as Record<string, unknown>)[name] : undefined;
  }
  return value;
}

const jsonText = (value: unknown): string | null => {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) return value.map((item) => jsonText(item) ?? '').join(',');
  if (typeof value === 'object') return JSON.stringify(value);
  return typeof value === 'boolean' ? (value ? 'True' : 'False') : String(value);
};

function jsonRow(row: unknown, whole: unknown): Row {
  return {
    read(field, scope) {
      if (field.text !== undefined) return applyFilters(render(field.text, scope), field.filters, scope);
      const selector = field.selector ? render(field.selector, scope) : '';
      const value = jsonText(walk(selector.startsWith('$') ? whole : row, selector));
      if (value === null) return null;
      if (!field.case) return applyFilters(value.trim(), field.filters, scope);
      const chosen = field.case[value] ?? field.case['*'];
      return chosen === undefined ? null : applyFilters(render(chosen, scope), field.filters, scope);
    },
  };
}

/** Rows of "$:has(username:contains(somebody))": a path and conditions for every row. */
function jsonRows(content: unknown, selector: string): unknown[] {
  const [, path = '', conditions = ''] = /^([^:]*)(.*)$/s.exec(selector) ?? [];
  const rows = walk(content, path);
  const tests = [...conditions.matchAll(/:(has|not)\(([^():]+)(?::contains\(([^()]*)\))?\)/g)];
  if (tests.map(([all]) => all).join('') !== conditions) throw new AppError(400, 'rules-unsupported', selector.slice(0, 100));
  return (Array.isArray(rows) ? rows : []).filter((row) =>
    tests.every(([, kind, key, part]) => {
      const value = jsonText(walk(row, key!));
      return (value !== null && (part === undefined || value.includes(part))) === (kind === 'has');
    }),
  );
}

const magnetFor = (hash: string, name: string, trackers: string[]) => `magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent(name.toWellFormed())}${trackers.map((tracker) => `&tr=${encodeURIComponent(tracker)}`).join('')}`;
const count = (text: string | undefined): number | null => {
  const digits = (text ?? '').replace(/[\s,.]/g, '');
  return /^\d{1,9}$/.test(digits) ? Number(digits) : null;
};

export class Sites {
  readonly #allowLocal: boolean;
  readonly #sessions = new Map<string, Session>();

  constructor(allowLocal: boolean) {
    this.#allowLocal = allowLocal;
  }

  /** A changed password or address starts from the beginning. */
  #session(site: Site): Session {
    const key = createHash('sha256').update(JSON.stringify([site.link, site.rules, Object.entries(site.values).sort()])).digest('hex');
    const now = Date.now();
    for (const [old, { usedAt }] of this.#sessions) if (now - usedAt > IDLE_MS) this.#sessions.delete(old);
    let session = this.#sessions.get(key);
    if (!session) this.#sessions.set(key, (session = { cookies: new Map(), isIn: false, signingIn: null, refused: null, nextAt: 0, usedAt: now }));
    session.usedAt = now;
    return session;
  }

  /** Turns everything that can go wrong on the way into an error for people. */
  async #visit<T>(site: Site, signal: AbortSignal | undefined, work: (visit: Visit) => Promise<T>): Promise<T> {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    try {
      const rules = readRules(site.rules);
      return await work({ rules, link: new URL(site.link), values: site.values, session: this.#session(site), signal: signal ? AbortSignal.any([timeout, signal]) : timeout, encode: encoderFor(rules.encoding) });
    } catch (error) {
      if (error instanceof HomeAddressError) throw new AppError(400, 'source-local-address');
      if (error instanceof OutsideError) throw new AppError(400, error.problem === 'timeout' || timeout.aborted ? 'source-timeout' : 'source-unreachable');
      if (error instanceof Error && error.name === 'AbortError') throw new AppError(400, 'source-timeout');
      throw error;
    }
  }

  async test(site: Site): Promise<SourceAbilities> {
    // Whoever presses the button wants to know how it is now.
    const session = this.#session(site);
    session.refused = null;
    session.isIn = false;
    const items = await this.#visit(site, undefined, (visit) => this.#search(visit, {}));
    if (items.length === 0) throw new AppError(400, 'source-nothing');
    return { title: readRules(site.rules).name, search: true, movieSearch: false, tvSearch: false, movieIds: [], tvIds: [], found: items.length };
  }

  /** The query is the same as for Torznab, with q and cat. */
  search(site: Site, query: Query, signal: AbortSignal): Promise<FeedItem[]> {
    return this.#visit(site, signal, (visit) => this.#search(visit, query));
  }

  async #search(visit: Visit, query: Query): Promise<FeedItem[]> {
    const { rules } = visit;
    const kind = query['cat'] === '2000' ? 'movie' : query['cat'] === '5000' ? 'tv' : null;
    const categories = kind ? categoriesOf(rules, kind) : [];
    // A site with shows only has nothing to say about a film.
    if (kind && categories.length === 0 && (categoriesOf(rules, 'movie').length > 0 || categoriesOf(rules, 'tv').length > 0)) return [];
    const wanted = query['q'] ?? '';
    const base = { '.Categories': categories, '.Query.Keywords': wanted, '.Query.Q': wanted };
    const keywords = applyFilters(wanted, rules.search.keywordsfilters, scopeOf(visit, { ...base, '.Keywords': wanted }, false)).trim();
    const more = { ...base, '.Keywords': keywords };

    await this.#signIn(visit);
    const found: FeedItem[] = [];
    const seen = new Set<string>();
    let failure: AppError | null = null;
    for (const path of rules.search.paths ?? [{ path: rules.search.path! }]) {
      const only = path.categories ?? [];
      if (only.length > 0 && categories.length > 0) {
        const isExcept = only[0] === '!';
        if (categories.some((id) => only.includes(id)) === isExcept) continue;
      }
      const inputs = { ...(isYes(path.inheritinputs ?? 'true') ? rules.search.inputs : {}), ...path.inputs };
      try {
        let page = await this.#ask(visit, path.path, { method: path.method === 'post' ? 'POST' : 'GET', inputs, headers: rules.search.headers, keepEmpty: isYes(rules.search.allowEmptyInputs) }, more);
        if (this.#isSignedOut(visit, page, path.response?.type)) {
          visit.session.isIn = false;
          await this.#signIn(visit);
          page = await this.#ask(visit, path.path, { method: path.method === 'post' ? 'POST' : 'GET', inputs, headers: rules.search.headers, keepEmpty: isYes(rules.search.allowEmptyInputs) }, more);
          if (this.#isSignedOut(visit, page, path.response?.type)) throw new AppError(400, 'source-login');
        }
        if (page.status === 429) throw new AppError(400, 'source-limit');
        if (page.status !== 200) throw new AppError(400, 'source-status', String(page.status));
        for (const item of this.#read(visit, page, path.response, more, categories)) {
          const key = `${item.link} ${item.name}`;
          if (!seen.has(key)) found.push(item);
          seen.add(key);
        }
      } catch (error) {
        // The second page can fail when the first one was fine.
        if (!(error instanceof AppError) || found.length === 0) throw error;
        failure = error;
        break;
      }
    }
    if (failure) console.warn(`A page of ${rules.name} failed:`, failure.message);
    return found;
  }

  #read(visit: Visit, page: Page, response: { type: 'html' | 'json' | 'xml'; noResultsMessage?: string | undefined } | undefined, more: Record<string, Value>, categories: string[]): FeedItem[] {
    const { rules } = visit;
    const { rows: rule, fields, error: troubles } = rules.search;
    // Nothing from the page may carry a password further.
    const scope = scopeOf(visit, more, false);
    if (response?.noResultsMessage && page.text.includes(response.noResultsMessage)) return [];
    const selector = render(rule.selector, scope);
    let rows: Row[];
    if (response?.type === 'json') {
      let content: unknown;
      try {
        content = JSON.parse(page.text);
      } catch {
        throw new AppError(400, 'source-nothing');
      }
      if (rule.count && !(Number(jsonRow(content, content).read(rule.count, scope) ?? 0) > 0)) return [];
      rows = jsonRows(content, selector).map((row) => jsonRow(row, content));
    } else {
      const $ = readPage(applyFilters(page.text, rules.search.preprocessingfilters, scope, PAGE_BYTES), response?.type === 'xml');
      this.#complain($, troubles, scope, 'source-refused');
      const elements = select(selector, () => $(selector)).toArray().slice(0, MAX_ROWS);
      rows = [];
      for (let at = 0; at < elements.length; at += 1 + (rule.after ?? 0)) {
        const row = $(elements[at]!);
        // Some sites spread one result over more rows.
        for (const next of elements.slice(at + 1, at + 1 + (rule.after ?? 0))) row.append($(next).contents());
        if (rule.remove) select(rule.remove, () => row.find(rule.remove!).remove());
        const one = pageRow($, row);
        const header = rule.dateheaders;
        rows.push(header ? { read: (field, inner) => (field === header ? headerBefore($, row, header, inner) : one.read(field, inner)) } : one);
      }
    }

    const items: FeedItem[] = [];
    let failed = '';
    for (const row of rows) {
      const result = this.#readRow(visit, row, fields, page.url, more);
      if (typeof result === 'string') {
        failed ||= result;
        continue;
      }
      const date = result['date'] || (rule.dateheaders && row.read(rule.dateheaders, scope)) || '';
      const item = this.#item(rules, result, date);
      if (!item) continue;
      const category = result['category']?.trim() ?? '';
      const isKnown = [...categoriesOf(rules, 'movie'), ...categoriesOf(rules, 'tv')].includes(category) || rules.caps.categorymappings?.some(({ id }) => id === category);
      if (categories.length > 0 && isKnown && !categories.includes(category)) continue;
      if (rule.filters?.some(({ name }) => name === 'andmatch') && !hasAllWords(item.name, String(more['.Keywords']))) continue;
      items.push(item);
    }
    // Every row is broken in the same way: the site has changed and the rules haven't.
    if (rows.length > 0 && items.length === 0 && failed) throw new AppError(400, 'source-nothing', failed);
    return items;
  }

  /** The fields by their names, or the name of the one that is missing. */
  #readRow(visit: Visit, row: Row, fields: Record<string, FieldRule>, url: URL, more: Record<string, Value>): Record<string, string> | string {
    const result: Record<string, string> = {};
    const values: Record<string, Value> = { ...more };
    for (const [key, field] of Object.entries(fields)) {
      const [name = '', ...modifiers] = key.split('|');
      const scope = scopeOf(visit, values, false);
      let value = row.read(field, scope);
      if (!value && field.default !== undefined) value = render(field.default, scope);
      const isOptional = isYes(field.optional) || modifiers.includes('optional') || field.default !== undefined;
      if (value === null && !isOptional) return name;
      value ??= '';
      if (['download', 'details', 'magnet'].includes(name) && value && !/^magnet:/i.test(value)) value = URL.canParse(value, url.href) ? new URL(value, url).href : '';
      if (modifiers.includes('append')) value = (result[name] ?? '') + value;
      result[name] = value;
      values[`.Result.${name}`] = value;
    }
    return result;
  }

  #item(rules: Rules, result: Record<string, string>, date: string): FeedItem | null {
    const name = (result['title'] ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
    const isPublic = rules.type === 'public';
    const magnet = [result['magnet'], result['download']].find((link) => link && /^magnet:\?/i.test(link));
    const hash = (/^[0-9a-f]{40}$/i.exec(result['infohash']?.trim() ?? '')?.[0] ?? /btih:([0-9a-f]{40})\b/i.exec(magnet ?? '')?.[1] ?? '').toLowerCase() || null;
    const link = magnet || result['download'] || (hash ? magnetFor(hash, name, isPublic ? OPEN_TRACKERS : []) : '') || (rules.download?.selectors ? result['details'] : '');
    if (!name || !link || !/^(magnet:\?|https?:\/\/)/i.test(link)) return null;
    return { name, link, size: siteSize(result['size'] ?? ''), publishedAt: readWhen(date), seeders: count(result['seeders']), leechers: count(result['leechers']), hash, isPrivate: !isPublic };
  }

  /** The torrent of a result: a magnet link or a file. Some sites have it only on the page about it. */
  fetch(site: Site, link: string): Promise<GuardedAnswer> {
    return this.#visit(site, undefined, async (visit) => {
      await this.#signIn(visit);
      const first = await this.#torrent(visit, link);
      const isTorrent = 'magnet' in first || first.status !== 200 || first.body[0] === 0x64;
      if (isTorrent || !visit.rules.login) return first;
      // A page instead of a file: the site has forgotten who we are.
      visit.session.isIn = false;
      await this.#signIn(visit);
      return this.#torrent(visit, link);
    });
  }

  async #torrent(visit: Visit, link: string): Promise<GuardedAnswer> {
    const { download } = visit.rules;
    const scope = scopeOf(visit, {}, false);
    let address = link;
    if (download?.selectors) {
      const page = await this.#open(visit, new URL(link), { headers: this.#headers(visit, new URL(link), download.headers, {}) });
      if ('magnet' in page) return page;
      if (page.status !== 200) return page;
      const $ = readPage(page.text);
      const found = download.selectors
        .map(({ selector, attribute, filters }) => pageRow($, $.root()).read({ selector, attribute, filters }, scope))
        .find((value) => value && (/^magnet:\?/i.test(value) || URL.canParse(value, page.url.href)));
      if (!found) throw new AppError(502, 'torrent-gone');
      if (/^magnet:/i.test(found)) return { magnet: found };
      address = new URL(found, page.url).href;
    }
    const target = new URL(address);
    return this.#open(visit, target, { maxBytes: TORRENT_BYTES, headers: { referer: visit.link.href, ...this.#headers(visit, target, download?.headers, {}) } });
  }

  #headers(visit: Visit, target: URL, headers: Record<string, string | string[]> | undefined, more: Record<string, Value>): Record<string, string> {
    const scope = scopeOf(visit, more, target.origin === visit.link.origin);
    return Object.fromEntries(Object.entries(headers ?? {}).map(([name, value]) => [name.toLowerCase(), [value].flat().map((one) => render(one, scope)).join('; ').replace(/[\r\n]/g, '')]));
  }

  /** Opens an address written as a template. What the person typed goes only to the site itself. */
  async #ask(visit: Visit, path: string, options: { method: 'GET' | 'POST'; inputs?: Record<string, string> | undefined; headers?: Record<string, string | string[]> | undefined; keepEmpty?: boolean }, more: Record<string, Value>): Promise<Page> {
    const { link, encode } = visit;
    const address = (withSecrets: boolean) => {
      const text = render(path, scopeOf(visit, more, withSecrets), (value, name) => (name === '.Config.sitelink' ? value : encode(value)));
      if (!URL.canParse(text, link.href)) throw new AppError(400, 'rules-unsupported', path.slice(0, 100));
      return new URL(text, link);
    };
    let target = address(true);
    const isOwn = target.origin === link.origin;
    if (!isOwn) target = address(false);
    const scope = scopeOf(visit, more, isOwn && target.origin === link.origin);
    const pairs = Object.entries(options.inputs ?? {}).flatMap(([name, value]) => {
      if (name === '$raw') return [render(value, scope, encode).replace(/^[?&]+/, '')];
      const text = render(value, scope);
      return text || options.keepEmpty ? [`${encode(name)}=${encode(text)}`] : [];
    });
    const form = pairs.filter(Boolean).join('&');
    if (options.method === 'GET' && form) target = new URL(`${target.href.replace(/#.*$/, '')}${target.search ? '&' : '?'}${form}`);
    const page = await this.#open(visit, target, { ...(options.method === 'POST' ? { form } : {}), headers: { referer: link.href, ...this.#headers(visit, target, options.headers, more) } });
    if ('magnet' in page) throw new AppError(400, 'source-nothing');
    return page;
  }

  async #open(visit: Visit, address: URL, options: { form?: string; headers?: Record<string, string>; maxBytes?: number }): Promise<Page | { magnet: string }> {
    const { session, signal, rules } = visit;
    let target = address;
    let form = options.form;
    let headers = options.headers ?? {};
    // Sites ask robots not to hurry.
    const startAt = Math.max(Date.now(), session.nextAt);
    session.nextAt = startAt + rules.requestDelay * 1000;
    if (startAt > Date.now()) await sleep(startAt - Date.now(), undefined, { signal });
    for (let hop = 0; hop < 6; hop++) {
      const cookie = [this.#cookiesFor(session, target), headers['cookie']].filter(Boolean).join('; ');
      const answer = await guardedOnce(target, {
        free: this.#allowLocal,
        method: form === undefined ? 'GET' : 'POST',
        body: form,
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; Stackr)', accept: 'text/html,application/json;q=0.9,*/*;q=0.8', ...headers, ...(cookie ? { cookie } : {}), ...(form === undefined ? {} : { 'content-type': 'application/x-www-form-urlencoded' }) },
        maxBytes: options.maxBytes ?? PAGE_BYTES,
        signal,
      }).catch((error: unknown) => {
        if (error instanceof OutsideError || error instanceof HomeAddressError || (error instanceof Error && error.name === 'AbortError')) throw error;
        throw new OutsideError('unreachable');
      });
      this.#keepCookies(session, target, answer.headers['set-cookie'] ?? []);
      if (answer.location === null) {
        const text = new TextDecoder(rules.encoding).decode(answer.body);
        // Stackr doesn't go around this. It only says what it is.
        const isStopped = answer.headers['cf-mitigated'] === 'challenge' || ([403, 429, 503].includes(answer.status) && /<title>\s*(Just a moment|DDoS-Guard|Attention Required)/i.test(text));
        if (isStopped) throw new AppError(400, 'source-challenge');
        return { status: answer.status, url: target, text, body: answer.body };
      }
      if (/^magnet:\?/i.test(answer.location)) return { magnet: answer.location };
      if (!URL.canParse(answer.location, target.href)) throw new OutsideError('unreachable');
      const next = new URL(answer.location, target);
      if (next.origin !== target.origin) {
        // Headers from the rules can have something secret in them, and so can a form.
        headers = {};
        if (form !== undefined && (answer.status === 307 || answer.status === 308)) throw new OutsideError('unreachable');
      }
      if (answer.status !== 307 && answer.status !== 308) form = undefined;
      target = next;
    }
    throw new OutsideError('unreachable');
  }

  #keepCookies(session: Session, from: URL, lines: string[]): void {
    for (const line of lines.slice(0, 50)) {
      const [pair = '', ...attributes] = line.split(';').map((part) => part.trim());
      const split = pair.indexOf('=');
      if (split < 1) continue;
      const read = (name: string) => attributes.find((part) => part.toLowerCase().startsWith(`${name}=`))?.slice(name.length + 1);
      const domain = read('domain')?.replace(/^\./, '').toLowerCase();
      const isWide = domain !== undefined && domain.includes('.') && (from.hostname === domain || from.hostname.endsWith(`.${domain}`));
      const host = isWide ? domain : from.hostname;
      const name = pair.slice(0, split);
      const age = read('max-age');
      const expires = Date.parse(read('expires') ?? '');
      if ((age !== undefined && Number(age) <= 0) || (age === undefined && expires < Date.now())) session.cookies.delete(`${host} ${name}`);
      else session.cookies.set(`${host} ${name}`, { value: pair.slice(split + 1), host, isWide, isSecure: attributes.some((part) => part.toLowerCase() === 'secure') });
    }
  }

  #cookiesFor(session: Session, target: URL): string {
    return [...session.cookies]
      .filter(([, { host, isWide, isSecure }]) => (target.hostname === host || (isWide && target.hostname.endsWith(`.${host}`))) && (!isSecure || target.protocol === 'https:' || this.#allowLocal))
      .map(([key, { value }]) => `${key.slice(key.indexOf(' ') + 1)}=${value}`)
      .join('; ');
  }

  #isSignedOut({ rules, link }: Visit, page: Page, type: string | undefined): boolean {
    const { login } = rules;
    if (!login || login.method === 'cookie') return false;
    if (login.path && page.url.origin === link.origin && page.url.pathname === new URL(login.path.split('{{')[0]!, link).pathname) return true;
    const selector = login.test?.selector;
    return type !== 'json' && !!selector && page.status === 200 && select(selector, () => readPage(page.text)(selector).length === 0);
  }

  /** Looks for a message about a problem. */
  #complain($: CheerioAPI, troubles: Rules['search']['error'], scope: Scope, code: 'source-login' | 'source-refused'): void {
    for (const { selector, message } of troubles ?? []) {
      const found = select(selector, () => $(render(selector, scope)).first());
      if (found.length === 0) continue;
      const text = (message ? pageRow($, $.root()).read(message, scope) : null) || found.text();
      throw new AppError(400, code, text.replace(/\s+/g, ' ').trim().slice(0, 200) || undefined);
    }
  }

  async #signIn(visit: Visit): Promise<void> {
    const { rules, session, values } = visit;
    if (!rules.login || session.isIn) return;
    if (settingsOf(rules).some(({ name, isRequired }) => isRequired && !values[name])) throw new AppError(400, 'source-login-missing');
    if (session.refused && session.refused.until > Date.now()) throw session.refused.error;
    session.signingIn ??= this.#doSignIn(visit, rules.login)
      .then(() => {
        session.isIn = true;
        session.refused = null;
      })
      .catch((error: unknown) => {
        if (error instanceof AppError && error.code === 'source-login') session.refused = { error, until: Date.now() + REFUSED_MS };
        throw error;
      })
      .finally(() => (session.signingIn = null));
    await session.signingIn;
  }

  async #doSignIn(visit: Visit, login: NonNullable<Rules['login']>): Promise<void> {
    const { link, session, encode } = visit;
    session.cookies.clear();
    const scope = scopeOf(visit, {}, true);
    const inputs = login.inputs ?? {};
    const path = login.path ?? '';
    // The password must not end anywhere else than at the site the person chose.
    const own = (address: string, base: URL): URL => {
      const target = URL.canParse(address, base.href) ? new URL(address, base) : null;
      if (target?.origin !== link.origin) throw new AppError(400, 'rules-unsupported', 'login');
      return target;
    };
    if (login.cookies) this.#keepCookies(session, link, login.cookies);
    let page: Page | null = null;

    if (login.method === 'cookie') {
      this.#keepCookies(session, link, render(inputs['cookie'] ?? '', scope).split(';').filter((part) => part.trim()));
    } else if (login.method === 'post' || login.method === 'get') {
      own(render(path, scope), link);
      page = await this.#ask(visit, path, { method: login.method === 'post' ? 'POST' : 'GET', inputs, headers: login.headers, keepEmpty: true }, {});
    } else {
      const start = await this.#open(visit, own(render(path, scope), link), { headers: this.#headers(visit, link, login.headers, {}) });
      if ('magnet' in start || start.status !== 200) throw new AppError(400, 'source-status', 'magnet' in start ? '' : String(start.status));
      own(start.url.href, link);
      const $ = readPage(start.text);
      const selector = render(login.form ?? 'form', scope);
      const form = select(selector, () => $(selector).first());
      if (form.length === 0) throw new AppError(400, 'source-nothing', 'login');
      const fields = new Map<string, string>();
      for (const element of form.find('input[name]').toArray()) {
        const input = $(element);
        if (/^(checkbox|radio)$/i.test(input.attr('type') ?? '') && input.attr('checked') === undefined) continue;
        if (input.attr('disabled') === undefined) fields.set(input.attr('name')!, input.attr('value') ?? '');
      }
      for (const [key, value] of Object.entries(inputs)) {
        const name = isYes(login.selectors) ? select(key, () => form.find(key).first().attr('name')) : key;
        if (name) fields.set(name, render(value, scope));
      }
      for (const [name, field] of Object.entries(login.selectorinputs ?? {})) fields.set(name, pageRow($, $.root()).read(field, scope) ?? '');
      const target = own(login.submitpath ?? form.attr('action') ?? start.url.href, start.url);
      const answer = await this.#open(visit, target, { form: [...fields].map(([name, value]) => `${encode(name)}=${encode(value)}`).join('&'), headers: { referer: start.url.href } });
      if (!('magnet' in answer)) page = answer;
    }

    if (page) this.#complain(readPage(page.text), login.error, scope, 'source-login');
    if (login.test?.path !== undefined || login.test?.selector) {
      const check = await this.#ask(visit, login.test.path ?? '', { method: 'GET' }, {});
      const selector = login.test.selector;
      if (check.status !== 200 || (selector && select(selector, () => readPage(check.text)(selector).length === 0))) throw new AppError(400, 'source-login');
    }
  }
}

/** The date is written once above more rows. */
function headerBefore($: CheerioAPI, row: Picked, header: FieldRule, scope: Scope): string | null {
  for (let before = row.prev(); before.length > 0; before = before.prev()) {
    const value = pageRow($, before).read(header, scope);
    if (value) return value;
  }
  return null;
}
