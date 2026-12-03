import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// One self-contained HTML file: app, Three.js (tree-shaken), CSS and both workers (inlined as blobs).
// It opens from file:// with no server and no network.
export default defineConfig({
  base: './',
  plugins: [viteSingleFile()],
  worker: { format: 'iife' },   // classic workers: module workers from blob: URLs are refused on file:// (origin null)
  build: { target: 'es2020', assetsInlineLimit: 100000000, cssCodeSplit: false, reportCompressedSize: true },
  test: { include: ['test/**/*.test.js'] },
});
