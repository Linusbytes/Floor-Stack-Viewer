import { defineConfig } from 'vite';

export default defineConfig({
  // relative paths, so the built site works from any folder of a static host
  base: './',
  // keep mapped-drive paths (Z:\...) instead of resolving them to \\server\share, which breaks the dev server
  resolve: { preserveSymlinks: true },
  server: {
    port: 5173,
    // file watching is unreliable on network shares; poll, and never watch the tiles
    watch: { usePolling: true, interval: 1000, ignored: ['**/public/**', '**/dist/**'] },
  },
  build: {
    target: 'es2022',
    // tiles stay in public/project; tools/serve.mjs serves them from there (see README for static hosting)
    copyPublicDir: false,
  },
});
