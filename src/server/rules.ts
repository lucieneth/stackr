import { parse } from 'yaml';
import { z } from 'zod';
import { AppError } from './errors.ts';
import { checkTemplate, render, replaceAll, toRegExp, type Scope } from './template.ts';
import { readDate, readWhen } from './when.ts';

/**
 * Files that describe how to search a site and what to read from it, in the format Jackett and Prowlarr use.
 * Stackr doesn't come with any. One that needs something Stackr can't do is refused, instead of half working.
 */

const line = z.string().max(20_000);
const Args = z.union([line, z.array(line)]).optional();
const Filters = z.array(z.strictObject({ name: line, args: Args })).optional();
const Inputs = z.record(z.string(), line).optional();
const Headers = z.record(z.string(), z.union([line, z.array(line)])).optional();

const Pick = {
  selector: line.optional(),
  attribute: line.optional(),
  text: line.optional(),
  remove: line.optional(),
  case: z.record(z.string(), line).optional(),
  optional: line.optional(),
  default: line.optional(),
  filters: Filters,
};
const Field = z.strictObject(Pick);
const Trouble = z.array(z.strictObject({ path: line.optional(), selector: line, message: Field.optional() })).optional();

const Path = z.strictObject({
  path: line,
  method: z.enum(['get', 'post']).optional(),
  inputs: Inputs,
  categories: z.array(line).optional(),
  inheritinputs: line.optional(),
  followredirect: line.optional(),
  response: z.strictObject({ type: z.enum(['html', 'json', 'xml']), noResultsMessage: line.optional() }).optional(),
});

const Rules = z.object({
  id: line,
  name: line,
  type: z.string().default('private'),
  encoding: z.string().default('UTF-8'),
  requestDelay: z.coerce.number().min(0).max(60).default(1),
  links: z.array(z.url({ protocol: /^https?$/ })).min(1),
  caps: z.object({ categorymappings: z.array(z.object({ id: line, cat: line.optional() })).optional(), categories: z.record(z.string(), line).optional() }).default({}),
  settings: z.array(z.object({ name: line, type: z.string().default('text'), label: z.string().default(''), default: line.optional(), options: z.record(z.string(), line).optional() })).optional(),
  login: z
    .strictObject({
      path: line.optional(),
      submitpath: line.optional(),
      method: z.enum(['form', 'post', 'get', 'cookie']).default('form'),
      form: line.optional(),
      selectors: line.optional(),
      inputs: Inputs,
      selectorinputs: z.record(z.string(), Field).optional(),
      cookies: z.array(line).optional(),
      headers: Headers,
      error: Trouble,
      test: z.strictObject({ path: line.optional(), selector: line.optional() }).optional(),
    })
    .optional(),
  search: z.strictObject({
    path: line.optional(),
    paths: z.array(Path).optional(),
    headers: Headers,
    inputs: Inputs,
    allowEmptyInputs: line.optional(),
    keywordsfilters: Filters,
    preprocessingfilters: Filters,
    error: Trouble,
    rows: z.strictObject({ selector: line, after: z.coerce.number().int().min(0).max(20).optional(), remove: line.optional(), dateheaders: Field.optional(), count: Field.optional(), filters: Filters }),
    fields: z.record(z.string(), Field),
  }),
  download: z
    .strictObject({
      method: z.literal('get').optional(),
      headers: Headers,
      selectors: z.array(z.strictObject({ selector: line, attribute: line.optional(), filters: Filters })).optional(),
    })
    .optional(),
});

export type Rules = z.infer<typeof Rules>;
export type FieldRule = z.infer<typeof Field>;
export type Filter = NonNullable<z.infer<typeof Filters>>[number];

/** An empty value in YAML means that nothing is there. */
function withoutEmpty(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutEmpty);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => (item === null || (item === '' && ['settings', 'inputs', 'filters', 'headers', 'login', 'download'].includes(key)) ? [] : [[key, withoutEmpty(item)]])));
}

const known = new Map<string, Rules>();

export function readRules(source: string): Rules {
  const old = known.get(source);
  if (old) return old;
  let content: unknown;
  try {
    // This schema keeps everything as text, so that a category "1_0" isn't read as a number.
    content = withoutEmpty(parse(source, { schema: 'failsafe', maxAliasCount: 20, logLevel: 'silent' }));
  } catch (error) {
    throw new AppError(400, 'rules-invalid', error instanceof Error ? error.message.split('\n')[0]!.slice(0, 150) : undefined);
  }
  const result = Rules.safeParse(content);
  if (!result.success) {
    const issue = result.error.issues[0]!;
    const place = issue.path.join('.');
    // Something this version doesn't know is a different thing than a broken file.
    if (issue.code === 'unrecognized_keys') throw new AppError(400, 'rules-unsupported', [place, issue.keys[0]].filter(Boolean).join('.'));
    if (issue.code === 'invalid_value') throw new AppError(400, 'rules-unsupported', place);
    throw new AppError(400, 'rules-invalid', place.slice(0, 150));
  }
  const rules = result.data;
  if (!rules.search.path && !rules.search.paths?.length) throw new AppError(400, 'rules-invalid', 'search.paths');
  checkEverything({ login: rules.login, search: rules.search, download: rules.download });
  encoderFor(rules.encoding);
  if (known.size > 100) known.clear();
  known.set(source, rules);
  return rules;
}

/** Finds out about an unknown filter, template or pattern now and not in the middle of a search. */
function checkEverything(value: unknown): void {
  if (typeof value === 'string') return checkTemplate(value);
  if (typeof value !== 'object' || value === null) return;
  if (Array.isArray(value)) return value.forEach(checkEverything);
  for (const [key, item] of Object.entries(value)) {
    if (/filters$/.test(key) && Array.isArray(item)) {
      for (const { name, args } of item as Filter[]) {
        if (!Object.hasOwn(FILTERS, name) && name !== 'andmatch') throw new AppError(400, 'rules-unsupported', name.slice(0, 100));
        const pattern = typeof args === 'string' ? args : args?.[0];
        if ((name === 're_replace' || name === 'regexp') && pattern && !pattern.includes('{{')) toRegExp(pattern);
      }
    }
    checkEverything(item);
  }
}

const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '');
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const VALIDATE = /[, /)(.;[\]"|:]+/;
const dateFilter = (text: string, [format = '']: string[]) => {
  const time = readDate(text, format);
  return time === null ? '' : new Date(time).toISOString();
};
const agoFilter = (text: string) => {
  const time = readWhen(text) ?? readWhen(`${text} ago`);
  return time === null ? '' : new Date(time).toISOString();
};

const FILTERS: Record<string, (text: string, args: string[]) => string> = {
  querystring: (text, [name = '']) => new URLSearchParams(text.slice(text.indexOf('?') + 1).replace(/#.*$/s, '')).get(name) ?? '',
  re_replace: (text, [pattern = '', replacement = '']) => replaceAll(text, pattern, replacement),
  regexp: (text, [pattern = '']) => {
    const match = toRegExp(pattern).exec(text);
    return match ? (match[1] ?? (match.length > 1 ? '' : match[0])) : '';
  },
  replace: (text, [from = '', to = '']) => (from ? text.replaceAll(from, () => to) : text),
  split: (text, [separator = ' ', index = '0']) => text.split(separator.slice(0, 1)).at(Number(index)) ?? '',
  trim: (text, [char]) => {
    if (!char) return text.trim();
    let [start, end] = [0, text.length];
    while (start < end && char.includes(text[start]!)) start++;
    while (end > start && char.includes(text[end - 1]!)) end--;
    return text.slice(start, end);
  },
  prepend: (text, [added = '']) => added + text,
  append: (text, [added = '']) => text + added,
  tolower: (text) => text.toLowerCase(),
  toupper: (text) => text.toUpperCase(),
  urldecode: (text) => {
    try {
      return decodeURIComponent(text.replace(/\+/g, ' '));
    } catch {
      return text;
    }
  },
  urlencode: (text) => encodeURIComponent(text),
  htmldecode: (text) => text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|\w+);/gi, (all, name: string) => (name.startsWith('#') ? fromCode(Number(name.replace(/^#x/i, '0x').replace('#', ''))) : (ENTITIES[name] ?? all))),
  diacritics: (text) => plain(text),
  dateparse: dateFilter,
  timeparse: dateFilter,
  timeago: agoFilter,
  reltime: agoFilter,
  fuzzytime: agoFilter,
  // Keeps only the words from the list.
  validate: (text, [allowed = '']) => {
    const words = new Set(text.toLowerCase().split(VALIDATE));
    return [...new Set(allowed.toLowerCase().split(VALIDATE))].filter((word) => word && words.has(word)).join(',');
  },
  // For people who write the rules.
  strdump: (text) => text,
  hexdump: (text) => text,
};

const fromCode = (code: number) => (code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '');

export function applyFilters(text: string, filters: Filter[] | undefined, scope: Scope, limit = 50_000): string {
  // Patterns are slow on long texts, and strangers write those.
  let value = text.slice(0, limit);
  for (const { name, args } of filters ?? []) value = FILTERS[name]?.(value, (args === undefined ? [] : [args].flat()).map((arg) => render(arg, scope))) ?? value;
  return value;
}

/** Whether every word of the search is in the title. */
export function hasAllWords(title: string, keywords: string): boolean {
  const words = (text: string) => plain(text).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const present = new Set(words(title));
  return words(keywords).every((word) => present.has(word));
}

/** "1,234.5 MB" or "700,2 MiB". Sites mean 1024 either way. */
export function siteSize(text: string): number | null {
  const match = /(\d[\d.,\s]*)\s*([KMGTP]?)i?(?:B|bytes?)?\b/iu.exec(text);
  if (!match) return null;
  let digits = match[1]!.replace(/\s/g, '');
  digits = !digits.includes('.') && /,\d{1,2}$/.test(digits) ? digits.replace(/,(?=\d+$)/, '.').replace(/,/g, '') : digits.replace(/,/g, '');
  return Math.round(Number(digits) * 1024 ** ['', 'K', 'M', 'G', 'T', 'P'].indexOf(match[2]!.toUpperCase())) || null;
}

/** Writes a value into an address or a form in the encoding of the site. */
export function encoderFor(encoding: string): (text: string) => string {
  let decoder: InstanceType<typeof TextDecoder>;
  try {
    decoder = new TextDecoder(encoding);
  } catch {
    throw new AppError(400, 'rules-unsupported', encoding.slice(0, 50));
  }
  const utf8 = (text: string) => encodeURIComponent(text.toWellFormed()).replace(/%20/g, '+').replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  if (decoder.encoding === 'utf-8') return utf8;
  // Node can only read the old encodings. The ones with one byte for a character are easy to turn around.
  if (!/^(windows-|iso-8859|koi8|ibm866|macintosh|x-mac)/.test(decoder.encoding)) throw new AppError(400, 'rules-unsupported', encoding.slice(0, 50));
  const bytes = new Map<string, number>();
  for (let byte = 128; byte < 256; byte++) bytes.set(decoder.decode(Uint8Array.of(byte)), byte);
  const one = (char: string): string => {
    if (char.charCodeAt(0) < 128) return utf8(char);
    const byte = bytes.get(char);
    if (byte !== undefined) return `%${byte.toString(16).toUpperCase()}`;
    const simple = plain(char);
    return simple !== char && /^[\x20-\x7e]+$/.test(simple) ? utf8(simple) : '%3F';
  };
  return (text) => [...text.normalize('NFC')].map(one).join('');
}

const MOVIES = /^Movies(\/|$)/i;
const SHOWS = /^TV(\/|$)/i;

/** The site's own numbers for its films or shows. */
export function categoriesOf(rules: Rules, kind: 'movie' | 'tv'): string[] {
  const all = [...(rules.caps.categorymappings ?? []).map(({ id, cat = '' }) => [id, cat] as const), ...Object.entries(rules.caps.categories ?? {})];
  return [...new Set(all.filter(([, name]) => (kind === 'movie' ? MOVIES : SHOWS).test(name)).map(([id]) => id))];
}

/** What the person has to fill in. */
export function settingsOf(rules: Rules) {
  const settings = rules.settings ?? (rules.login ? [{ name: 'username', type: 'text', label: 'Username' }, { name: 'password', type: 'password', label: 'Password' }] : []);
  const login = JSON.stringify(rules.login ?? {});
  return settings.flatMap((setting) => {
    const { name, label, options = {} } = setting as NonNullable<Rules['settings']>[number];
    const known = (['text', 'password', 'checkbox', 'select'] as const).find((one) => one === setting.type);
    if (!known) return [];
    // Cookies and keys are often asked for as ordinary text.
    const type = known === 'text' && /pass|cookie|key|token|pin|2fa|secret/i.test(name) ? 'password' : known;
    const fallback = (setting as { default?: string }).default ?? (type === 'select' ? (Object.keys(options)[0] ?? '') : '');
    return [{ name, type, label: label || name, options, fallback: type === 'checkbox' ? String(fallback === 'true') : fallback, isRequired: (type === 'text' || type === 'password') && !fallback && login.includes(`.Config.${name} `) }];
  });
}
