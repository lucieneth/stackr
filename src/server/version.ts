import { readFileSync } from 'node:fs';

/** src/server and dist/server are equally deep, so this works for both. */
export const APP_VERSION = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;
