import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** While developing, the page runs on its own port and everything under /api goes to the application. */
const backend = `http://127.0.0.1:${process.env['PORT'] ?? 30254}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // The page may only load fonts from files, so nothing is put into the styles.
  build: { outDir: 'dist/web', emptyOutDir: true, assetsInlineLimit: 0 },
  server: {
    port: Number(process.env['STACKR_DEV_WEB_PORT'] ?? 5174),
    strictPort: true,
    watch: { ignored: ['**/.dev/**'] },
    // The Host header has to stay, the application compares it with Origin.
    proxy: { '/api': { target: backend, changeOrigin: false } },
  },
});
