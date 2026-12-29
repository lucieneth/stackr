import { existsSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { SUBTITLE_LANGUAGES, type Connections, type Episode, type Me, type SearchEvent, type TitleCard, type TitleDetail, type TitlePage } from '../shared/api.ts';
import { Accounts, SESSION_MS } from './accounts.ts';
import type { Config } from './config.ts';
import { openDb, Settings } from './db.ts';
import { Downloads } from './downloads.ts';
import { AppError, notFound } from './errors.ts';
import { Jellyfin, type JellyfinUser } from './jellyfin.ts';
import { Importer } from './importer.ts';
import { OpenSubtitles } from './opensubtitles.ts';
import { Subtitles } from './subtitles.ts';
import { checkFolders, lookAtFolders } from './library.ts';
import { Limiter } from './limiter.ts';
import { importFromProwlarr } from './prowlarr.ts';
import { cleanBase, QBittorrent } from './qbittorrent.ts';
import { Releases } from './releases.ts';
import { Setup } from './setup.ts';
import { Sites } from './sites.ts';
import { describeSite, fetchRules, Sources } from './sources.ts';
import { Tmdb, type BareCard } from './tmdb.ts';

const COOKIE = 'stackr_session';
const QUARTER_HOUR = 15 * 60_000;

type Access = 'public' | 'user' | 'admin';
interface Context {
  request: FastifyRequest;
  reply: FastifyReply;
  /** Only empty in public routes. */
  me: Me;
}

const Id = z.object({ id: z.coerce.number().int().positive() });
const LangQuery = z.object({ lang: z.enum(['cs', 'en']).default('cs') });
const line = (max: number) => z.string().trim().min(1).max(max);
const Password = z.string().max(1000);

function read<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new AppError(400, 'invalid', result.error.issues[0]?.path.join('.') ?? '');
}

/** Built files are next to the server, and in dist while developing. */
function webDir(): string {
  const here = fileURLToPath(import.meta.url);
  return path.resolve(path.dirname(here), here.endsWith('.ts') ? '../../dist/web' : '../web');
}

export interface App {
  fastify: FastifyInstance;
  importer: Importer;
  subtitles: Subtitles;
  setup: Setup;
}

export async function createApp(config: Config, dbFile = path.join(config.dataDir, 'stackr.sqlite')): Promise<App> {
  const db = openDb(dbFile);
  const settings = new Settings(db);
  const jellyfin = new Jellyfin(settings);
  const tmdb = new Tmdb(settings, config.tmdbUrl, config.tmdbImages);
  const accounts = new Accounts(db, jellyfin);
  const sites = new Sites(config.allowLocal, () => settings.get('options')?.trackers ?? []);
  const sources = new Sources(db, sites);
  const releases = new Releases(settings, sources, sites, tmdb, config.allowLocal);
  const qbittorrent = new QBittorrent(settings);
  const downloads = new Downloads(db, qbittorrent, releases, tmdb, () => settings.get('library') !== null);
  const opensubtitles = new OpenSubtitles(settings, config.opensubtitlesUrl, config.allowLocal);
  const subtitles = new Subtitles(db, settings, opensubtitles, tmdb, jellyfin);
  const importer = new Importer(settings, downloads, qbittorrent, tmdb, jellyfin, subtitles);
  const setup = new Setup(settings, tmdb);

  const fastify = Fastify({ trustProxy: config.trustProxy, bodyLimit: 256 * 1024 });
  await fastify.register(cookie);
  fastify.addHook('onClose', async () => {
    await importer.stop();
    await subtitles.stop();
    db.close();
  });

  const csp =
    `default-src 'self'; img-src 'self' data: ${new URL(config.tmdbImages).origin}; style-src 'self' 'unsafe-inline'; ` +
    "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'";
  fastify.addHook('onRequest', async (request, reply) => {
    reply.header('content-security-policy', csp).header('x-content-type-options', 'nosniff').header('referrer-policy', 'same-origin');
    if (request.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
    // Another website must not be able to do things with the cookie of somebody who is signed in here.
    if (request.method === 'GET' || request.method === 'HEAD') return;
    const { origin } = request.headers;
    const isForeign = origin !== undefined ? !URL.canParse(origin) || new URL(origin).host !== request.host : request.headers['sec-fetch-site'] === 'cross-site';
    if (isForeign) throw new AppError(403, 'foreign-origin');
  });

  fastify.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) return reply.code(error.status).send({ error: error.toApi() });
    const status = (error as { statusCode?: number }).statusCode ?? 500;
    if (status < 500) return reply.code(status).send({ error: { code: 'invalid' } });
    // Only the path: a query could have something private in it.
    console.error(`${request.method} ${request.url.split('?')[0]} failed:`, error);
    return reply.code(500).send({ error: { code: 'internal' } });
  });

  function setCookie({ request, reply }: Pick<Context, 'request' | 'reply'>, token: string): void {
    reply.setCookie(COOKIE, token, { path: '/', httpOnly: true, sameSite: 'lax', secure: request.protocol === 'https', maxAge: SESSION_MS / 1000 });
  }

  /** Every route has to say who may use it, so none can be left open by mistake. */
  function route(access: Access, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, handler: (context: Context) => unknown): void {
    fastify.route({
      method,
      url: `/api${url}`,
      handler: async (request, reply) => {
        let me: Me | null = null;
        if (access !== 'public') {
          const token = request.cookies[COOKIE];
          const session = token ? await accounts.who(token) : null;
          if (!session) throw new AppError(401, 'signed-out');
          if (session.renewed) setCookie({ request, reply }, token!);
          me = session.me;
          if (access === 'admin' && !me.isAdmin) throw new AppError(403, 'admin-only');
        }
        return (await handler({ request, reply, me: me! })) ?? { ok: true };
      },
    });
  }

  function enter(context: Pick<Context, 'request' | 'reply'>, user: JellyfinUser): Me {
    setCookie(context, accounts.open(user));
    return { id: user.id, name: user.name, isAdmin: user.isAdmin };
  }

  // --- Setup and signing in

  const setupAttempts = new Limiter(20, QUARTER_HOUR);
  const loginAttempts = new Limiter(8, QUARTER_HOUR);
  const addressAttempts = new Limiter(40, QUARTER_HOUR);

  route('public', 'GET', '/health', () => ({ ok: true }));
  route('public', 'GET', '/setup', () => ({ needed: setup.needed }));

  const SetupCode = z.object({ code: line(50) });
  route('public', 'POST', '/setup/code', ({ request }) => {
    setupAttempts.take(request.ip);
    setup.checkCode(read(SetupCode, request.body).code);
  });

  const SetupBody = SetupCode.extend({ jellyfinUrl: line(500), username: line(200), password: Password, tmdbKey: line(1000) });
  route('public', 'POST', '/setup', async (context) => {
    setupAttempts.take(context.request.ip);
    return enter(context, await setup.finish(read(SetupBody, context.request.body)));
  });

  const Login = z.object({ username: line(200), password: Password });
  route('public', 'POST', '/login', async (context) => {
    const { username, password } = read(Login, context.request.body);
    const person = `${context.request.ip} ${username.toLowerCase()}`;
    addressAttempts.take(context.request.ip);
    loginAttempts.take(person);
    const me = enter(context, await jellyfin.checkPassword(username, password));
    loginAttempts.forgive(person);
    return me;
  });

  route('public', 'POST', '/logout', ({ request, reply }) => {
    const token = request.cookies[COOKIE];
    if (token) accounts.close(token);
    reply.clearCookie(COOKIE, { path: '/' });
  });

  route('user', 'GET', '/me', ({ me }) => me);

  // --- Films and series

  async function withLibrary(page: { page: number; pages: number; items: BareCard[] }): Promise<TitlePage> {
    const library = await jellyfin.library();
    const stages = downloads.stages();
    return { ...page, items: page.items.map((card): TitleCard => ({ ...card, inLibrary: Jellyfin.has(library, card.kind, card.id), download: stages.title(card.kind, card.id) })) };
  }

  route('user', 'GET', '/trending', async ({ request }) => withLibrary(await tmdb.trending(read(LangQuery, request.query).lang)));

  const Search = LangQuery.extend({ q: line(200), page: z.coerce.number().int().min(1).max(500).default(1) });
  route('user', 'GET', '/search', async ({ request }) => {
    const { q, page, lang } = read(Search, request.query);
    return withLibrary(await tmdb.search(q, page, lang));
  });

  const TitleParams = Id.extend({ kind: z.enum(['movie', 'tv']) });
  route('user', 'GET', '/titles/:kind/:id', async ({ request }): Promise<TitleDetail> => {
    const { kind, id } = read(TitleParams, request.params);
    const [detail, library, owned] = await Promise.all([
      tmdb.detail(kind, id, read(LangQuery, request.query).lang),
      jellyfin.library(),
      kind === 'tv' ? jellyfin.episodes(id) : null,
    ]);
    const stages = downloads.stages();
    const seasons = detail.seasons.map((season) => ({ ...season, owned: owned && (owned.get(season.number)?.size ?? 0), download: stages.season(id, season.number) }));
    return { ...detail, seasons, inLibrary: Jellyfin.has(library, kind, id), download: stages.title(kind, id) };
  });

  const SeasonParams = Id.extend({ number: z.coerce.number().int().min(0).max(10_000) });
  route('user', 'GET', '/titles/tv/:id/seasons/:number', async ({ request }): Promise<Episode[]> => {
    const { id, number } = read(SeasonParams, request.params);
    const [episodes, owned] = await Promise.all([tmdb.season(id, number, read(LangQuery, request.query).lang), jellyfin.episodes(id)]);
    const stages = downloads.stages();
    return episodes.map((episode) => ({ ...episode, owned: owned && (owned.get(number)?.has(episode.number) ?? false), download: stages.episode(id, number, episode.number) }));
  });

  // --- Releases and downloads

  const place = z.coerce.number().int().min(0).max(10_000).optional();
  const ReleaseSearch = TitleParams.extend({ ...LangQuery.shape, season: place, episode: place });
  /** One line of JSON for every piece of news, as soon as there is some. */
  route('admin', 'GET', '/releases', async ({ request, reply }) => {
    const { kind, id, season, episode, lang } = read(ReleaseSearch, request.query);
    if (kind === 'tv' ? season === undefined : season !== undefined) throw new AppError(400, 'invalid', 'season');
    const gone = new AbortController();
    reply.raw.on('close', () => gone.abort());
    const events = await releases.search({ kind, id, season: season ?? null, episode: episode ?? null }, lang, gone.signal);
    // Some proxies would keep the lines until the end.
    reply.header('content-type', 'application/x-ndjson; charset=utf-8').header('x-accel-buffering', 'no');
    async function* lines(all: AsyncIterable<SearchEvent>) {
      for await (const event of all) yield `${JSON.stringify(event)}\n`;
    }
    return Readable.from(lines(events));
  });

  const ReleaseId = z.object({ id: line(50) });
  route('admin', 'POST', '/releases/:id/check', ({ request }) => releases.check(read(ReleaseId, request.params).id));
  route('admin', 'POST', '/releases/:id/download', ({ request, me }) => downloads.send(read(ReleaseId, request.params).id, me.name, read(LangQuery, request.query).lang));

  route('admin', 'GET', '/downloads', async () => subtitles.annotate(await downloads.list()));
  const Removal = z.object({ files: z.enum(['0', '1']).default('0') });
  route('admin', 'DELETE', '/downloads/:id', ({ request }) => downloads.remove(read(Id, request.params).id, read(Removal, request.query).files === '1'));

  route('admin', 'GET', '/downloads/:id/files', ({ request }) => importer.options(read(Id, request.params).id));
  const Choice = z.object({ path: z.string().min(1).max(4000), season: z.number().int().min(0).max(10_000).nullable(), episodes: z.array(z.number().int().min(0).max(100_000)).max(200) });
  const ImportBody = z.object({ choices: z.array(Choice).max(2000).nullable().default(null), replace: z.boolean().default(false) });
  route('admin', 'POST', '/downloads/:id/import', ({ request }) => {
    const { choices, replace } = read(ImportBody, request.body);
    return importer.import(read(Id, request.params).id, choices, replace);
  });

  // --- Sources

  const force = z.boolean().default(false);
  const NewSource = z.object({ name: line(100), type: z.enum(['torznab', 'rss']), url: line(2000), apiKey: z.string().trim().max(500).default(''), enabled: z.boolean().default(true), force });
  const SourceChange = z.object({ name: line(100), url: z.string().trim().max(2000).default(''), apiKey: z.string().trim().max(500).default(''), force });
  const Enabled = z.object({ enabled: z.boolean() });

  route('admin', 'GET', '/sources', () => sources.list());
  route('admin', 'POST', '/sources', ({ request }) => {
    const { force, ...input } = read(NewSource, request.body);
    return sources.add(input, force);
  });
  route('admin', 'PUT', '/sources/:id', ({ request }) => {
    const { force, ...change } = read(SourceChange, request.body);
    return sources.edit(read(Id, request.params).id, change, force);
  });
  route('admin', 'PATCH', '/sources/:id', ({ request }) => sources.enable(read(Id, request.params).id, read(Enabled, request.body).enabled));
  route('admin', 'POST', '/sources/:id/test', ({ request }) => sources.test(read(Id, request.params).id));
  route('admin', 'DELETE', '/sources/:id', ({ request }) => sources.remove(read(Id, request.params).id));

  const rules = z.string().max(200_000).default('');
  const rulesUrl = z.union([z.literal(''), z.url({ protocol: /^https?$/ }).max(2000)]).default('');
  const SiteBody = z.object({ name: line(100), link: line(2000), values: z.record(z.string().max(100), z.string().max(4000)).default({}), rules, rulesUrl, force });
  const RulesBody = z.object({ rules, rulesUrl });
  route('admin', 'POST', '/sources/rules', async ({ request }) => {
    const body = read(RulesBody, request.body);
    const text = body.rules || (await fetchRules(body.rulesUrl));
    return { rules: text, site: describeSite(text) };
  });
  route('admin', 'POST', '/sources/site', ({ request }) => {
    const { force, ...input } = read(SiteBody, request.body);
    return sources.addSite(input, force);
  });
  route('admin', 'PUT', '/sources/:id/site', ({ request }) => {
    const { force, ...input } = read(SiteBody, request.body);
    return sources.editSite(read(Id, request.params).id, input, force);
  });
  route('admin', 'POST', '/sources/:id/rules', ({ request }) => sources.updateRules(read(Id, request.params).id, read(z.object({ force }), request.body).force));

  const ProwlarrBody = z.object({ url: line(2000), apiKey: line(500) });
  route('admin', 'POST', '/sources/prowlarr', ({ request }) => {
    const { url, apiKey } = read(ProwlarrBody, request.body);
    return importFromProwlarr(sources, url, apiKey);
  });

  // --- Connections

  const Language = z.enum(SUBTITLE_LANGUAGES as [string, ...string[]]);
  const SubtitleQuery = z.object({ season: z.coerce.number().int().min(0).max(1000).optional(), episode: z.coerce.number().int().min(0).max(10_000).optional(), video: line(2000).optional() });
  const videoOf = (params: unknown, { season, episode }: { season?: number | undefined; episode?: number | undefined }) => {
    const { kind, id } = read(TitleParams, params);
    if (kind === 'movie') return { kind, id, season: null, episode: null };
    if (season === undefined || episode === undefined) throw new AppError(400, 'invalid', 'episode');
    return { kind, id, season, episode };
  };
  route('admin', 'GET', '/titles/:kind/:id/subtitles', ({ request }) => {
    const query = read(SubtitleQuery, request.query);
    return subtitles.offers(videoOf(request.params, query), query.video ?? null);
  });
  const SubtitleBody = SubtitleQuery.extend({ video: line(2000), fileId: z.number().int().positive(), language: Language });
  route('admin', 'POST', '/titles/:kind/:id/subtitles', ({ request }) => {
    const body = read(SubtitleBody, request.body);
    return subtitles.add(videoOf(request.params, body), body.video, body.fileId, body.language);
  });

  route('admin', 'GET', '/connections', async (): Promise<Connections> => {
    const { url, name } = settings.get('jellyfin')!;
    const torrents = settings.get('qbittorrent');
    const folders = settings.get('library');
    const titles = settings.get('opensubtitles');
    const [version, tmdbOk, live, problem, defaultSavePath] = await Promise.all([
      jellyfin.version().catch(() => null),
      tmdb.checkKey(settings.get('tmdb')!.key).then(() => true, () => false),
      torrents &&
        qbittorrent.version().then(
          (version) => ({ version, error: null }),
          (error: unknown) => ({ version: null, error: error instanceof AppError ? error.toApi() : { code: 'internal' as const } }),
        ),
      folders && lookAtFolders(folders),
      torrents && qbittorrent.defaultSavePath().catch(() => null),
    ]);
    return {
      jellyfin: { url, name, version, ok: version !== null },
      tmdb: { ok: tmdbOk },
      qbittorrent: torrents && live && { url: torrents.url, name: torrents.name, ...live },
      verifyPeers: releases.verifyPeers,
      trackers: settings.get('options')?.trackers ?? [],
      library: folders && { ...folders, error: problem?.toApi() ?? null },
      defaultSavePath: defaultSavePath || null,
      opensubtitles: titles && { name: titles.name, languages: titles.languages, auto: titles.auto, skipSpoken: titles.skipSpoken, error: subtitles.problem },
    };
  });

  const JellyfinBody = z.object({ url: line(500), username: line(200), password: Password });
  route('admin', 'PUT', '/connections/jellyfin', async (context) => {
    const { url, username, password } = read(JellyfinBody, context.request.body);
    const user = await setup.reconnect(url, username, password);
    jellyfin.forget();
    // It can be a different server with different people.
    accounts.closeAll();
    return enter(context, user);
  });

  const TmdbBody = z.object({ key: line(1000) });
  route('admin', 'PUT', '/connections/tmdb', async ({ request }) => {
    const { key } = read(TmdbBody, request.body);
    await tmdb.checkKey(key);
    settings.set('tmdb', { key });
  });

  const QBittorrentBody = z.object({ url: line(500), name: z.string().trim().max(200).default(''), password: Password.default('') });
  route('admin', 'PUT', '/connections/qbittorrent', async ({ request }) => {
    const { url, name, password } = read(QBittorrentBody, request.body);
    const login = { url: cleanBase(url), name, password };
    await qbittorrent.check(login);
    settings.set('qbittorrent', login);
    qbittorrent.forget();
  });
  route('admin', 'DELETE', '/connections/qbittorrent', () => {
    settings.remove('qbittorrent');
    qbittorrent.forget();
  });

  const SubtitlesBody = z.object({
    apiKey: z.string().trim().max(200),
    name: line(200),
    password: Password,
    languages: z.array(Language).min(1).max(SUBTITLE_LANGUAGES.length).transform((codes) => [...new Set(codes)]),
    auto: z.boolean(),
    skipSpoken: z.boolean(),
  });
  route('admin', 'PUT', '/connections/opensubtitles', async ({ request }) => {
    const body = read(SubtitlesBody, request.body);
    const old = settings.get('opensubtitles');
    // The page never gets the secrets back, so an empty field means the old one.
    const setup = { ...body, apiKey: body.apiKey || (old?.apiKey ?? ''), password: body.password || (old?.password ?? '') };
    if (!setup.apiKey) throw new AppError(400, 'opensubtitles-key');
    if (!setup.password) throw new AppError(400, 'opensubtitles-login');
    if (setup.apiKey !== old?.apiKey || setup.name !== old.name || setup.password !== old.password) await opensubtitles.signIn(setup);
    settings.set('opensubtitles', setup);
    void subtitles.resync().then(() => subtitles.tick()).catch((error: unknown) => console.error(error));
  });
  route('admin', 'DELETE', '/connections/opensubtitles', async () => {
    settings.remove('opensubtitles');
    await subtitles.resync();
  });

  const Folder = line(1000);
  const LibraryBody = z.object({ movies: Folder, series: Folder, downloadsThere: Folder, downloadsHere: Folder, copy: z.boolean().default(false) });
  route('admin', 'PUT', '/connections/library', async ({ request }) => {
    const folders = read(LibraryBody, request.body);
    await checkFolders(folders);
    settings.set('library', folders);
    downloads.retryImports();
    void importer.tick();
  });
  route('admin', 'DELETE', '/connections/library', () => settings.remove('library'));

  const Options = z.object({ verifyPeers: z.boolean(), trackers: z.array(line(500)).max(20).transform((all) => [...new Set(all)]) }).partial();
  route('admin', 'PUT', '/options', ({ request }) => {
    const options = read(Options, request.body);
    const wrong = options.trackers?.find((tracker) => !/^(udp|https?):\/\/[^/\s]+/i.test(tracker) || !URL.canParse(tracker));
    if (wrong) throw new AppError(400, 'tracker-address', wrong);
    settings.set('options', { ...settings.get('options'), ...options });
  });

  // --- The page

  const root = webDir();
  const isBuilt = existsSync(path.join(root, 'index.html'));
  if (isBuilt) {
    await fastify.register(fastifyStatic, {
      root,
      index: false,
      wildcard: false,
      setHeaders: (response, file) => {
        response.header('cache-control', file.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
  }
  fastify.setNotFoundHandler((request, reply) => {
    const isPage = request.method === 'GET' && !request.url.startsWith('/api/') && request.headers.accept?.includes('text/html');
    if (isBuilt && isPage) return reply.header('cache-control', 'no-cache').sendFile('index.html');
    return reply.code(404).send({ error: notFound().toApi() });
  });

  return { fastify, setup, importer, subtitles };
}
