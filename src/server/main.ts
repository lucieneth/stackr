import { createApp } from './app.ts';
import { readConfig } from './config.ts';
import { APP_VERSION } from './version.ts';

const config = readConfig();
const { fastify, setup, importer, subtitles } = await createApp(config);
await fastify.listen({ host: config.host, port: config.port });
console.log(`Stackr ${APP_VERSION} listens on port ${config.port}.`);
importer.start();
subtitles.start();
if (setup.needed) console.log(`\n  Setup code: ${setup.code.slice(0, 4)}-${setup.code.slice(4)}\n  Open Stackr in the browser and type it there.\n`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void fastify.close().then(() => process.exit(0)));
}
