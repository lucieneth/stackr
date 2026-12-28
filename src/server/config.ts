import path from 'node:path';

export interface Config {
  host: string;
  port: number;
  dataDir: string;
  /** Behind a reverse proxy the address of the visitor comes in a header. Without one, anybody could fake it. */
  trustProxy: boolean;
  tmdbUrl: string;
  tmdbImages: string;
  opensubtitlesUrl: string;
  /** Only for development with stand-ins. Feeds must not be able to send Stackr around the home network. */
  allowLocal: boolean;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env['PORT'] ?? 30254);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`PORT is not a port number: ${env['PORT']}`);
  return {
    host: env['HOST'] ?? '0.0.0.0',
    port,
    dataDir: path.resolve(env['DATA_DIR'] ?? '.dev/data'),
    trustProxy: env['TRUST_PROXY'] === '1' || env['TRUST_PROXY'] === 'true',
    tmdbUrl: env['TMDB_URL'] ?? 'https://api.themoviedb.org/3',
    tmdbImages: env['TMDB_IMAGES_URL'] ?? 'https://image.tmdb.org/t/p',
    opensubtitlesUrl: env['OPENSUBTITLES_URL'] ?? 'https://api.opensubtitles.com/api/v1',
    allowLocal: env['STACKR_ALLOW_LOCAL'] === '1',
  };
}
