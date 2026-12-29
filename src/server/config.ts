import path from 'node:path';

export interface Config {
  host: string;
  port: number;
  dataDir: string;
  /**
   * Behind a reverse proxy the address of the visitor comes in a header, and every proxy adds one to the end of it.
   * What was there before could be written by the visitor, so only the known proxies may be believed.
   */
  trustProxy: false | string | ((address: string, hop: number) => boolean);
  tmdbUrl: string;
  tmdbImages: string;
  opensubtitlesUrl: string;
  /** Only for development with stand-ins. Feeds must not be able to send Stackr around the home network. */
  allowLocal: boolean;
}

/** `1` believes whoever is connected, but nobody before them. Addresses believe only those proxies. */
function readProxies(value = ''): Config['trustProxy'] {
  if (['', '0', 'false'].includes(value)) return false;
  if (value === '1' || value === 'true') return (_address, hop) => hop === 0;
  return value;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env['PORT'] ?? 30254);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`PORT is not a port number: ${env['PORT']}`);
  return {
    host: env['HOST'] ?? '0.0.0.0',
    port,
    dataDir: path.resolve(env['DATA_DIR'] ?? '.dev/data'),
    trustProxy: readProxies(env['TRUST_PROXY']),
    tmdbUrl: env['TMDB_URL'] ?? 'https://api.themoviedb.org/3',
    tmdbImages: env['TMDB_IMAGES_URL'] ?? 'https://image.tmdb.org/t/p',
    opensubtitlesUrl: env['OPENSUBTITLES_URL'] ?? 'https://api.opensubtitles.com/api/v1',
    allowLocal: env['STACKR_ALLOW_LOCAL'] === '1',
  };
}
