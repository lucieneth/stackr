import { readFileSync } from 'node:fs';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/** While developing, the page runs on its own port and everything under /api goes to the application. */
const backend = `http://127.0.0.1:${process.env['PORT'] ?? 30254}`;

const LICENSES = 'licenses.txt';
/** Vite collects the licences of scripts only. These come into the page through the styles. */
const FROM_STYLES = ['@fontsource-variable/bricolage-grotesque', '@fontsource-variable/figtree', 'tailwindcss'];

const styleLicenses: Plugin = {
  name: 'style-licenses',
  generateBundle: {
    order: 'post',
    handler(_options, bundle) {
      const file = bundle[LICENSES];
      if (file?.type !== 'asset') throw new Error(`${LICENSES} was not made.`);
      const read = (path: string) => readFileSync(new URL(`node_modules/${path}`, import.meta.url), 'utf8').trim();
      const texts = FROM_STYLES.map((name) => {
        const { version, license } = JSON.parse(read(`${name}/package.json`)) as { version: string; license: string };
        return `\n## ${name} - ${version} (${license})\n\n${read(`${name}/LICENSE`)}\n`;
      });
      file.source = `${String(file.source)}${texts.join('')}`;
    },
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss(), styleLicenses],
  // The page may only load fonts from files, so nothing is put into the styles.
  build: { outDir: 'dist/web', emptyOutDir: true, assetsInlineLimit: 0, license: { fileName: LICENSES } },
  server: {
    port: Number(process.env['STACKR_DEV_WEB_PORT'] ?? 5174),
    strictPort: true,
    watch: { ignored: ['**/.dev/**'] },
    // The Host header has to stay, the application compares it with Origin.
    proxy: { '/api': { target: backend, changeOrigin: false } },
  },
});
