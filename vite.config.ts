import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

const dir = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/**
 * The offline translator's engine (Mozilla's bergamot-translator, WebAssembly) is a classic web worker with its own
 * files. They are served under /bergamot/ in development and copied to dist/bergamot/ in builds.
 */
const BERGAMOT_DIR = dir('./node_modules/@browsermt/bergamot-translator/worker');
const BERGAMOT_FILES = ['translator-worker.js', 'bergamot-translator-worker.js', 'bergamot-translator-worker.wasm'];

function bergamotEngine(): Plugin {
  return {
    name: 'bergamot-engine',
    configureServer(server) {
      server.middlewares.use('/bergamot', (req, res, next) => {
        const name = (req.url ?? '').split('?')[0].replace(/^\//, '');
        if (!BERGAMOT_FILES.includes(name)) return next();
        res.setHeader('Content-Type', name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
        fs.createReadStream(path.join(BERGAMOT_DIR, name)).pipe(res);
      });
    },
    generateBundle() {
      for (const name of BERGAMOT_FILES) {
        this.emitFile({ type: 'asset', fileName: `bergamot/${name}`, source: fs.readFileSync(path.join(BERGAMOT_DIR, name)) });
      }
    },
  };
}

/**
 * Mozilla's model CDN sends no CORS headers and refuses Chromium browsers, so the browser version downloads models
 * through this path; the server asks the CDN as the application it is (nginx does the same, see README).
 */
const modelProxy = {
  '/mozilla-models': {
    target: 'https://firefox-settings-attachments.cdn.mozilla.net',
    changeOrigin: true,
    headers: { 'User-Agent': 'SubConstructor/0.1 (offline subtitle translator)' },
    rewrite: (p: string) => p.replace(/^\/mozilla-models/, ''),
  },
};

export default defineConfig({
  base: './',
  plugins: [react(), bergamotEngine()],
  resolve: {
    alias: {
      '@core': dir('./src/core'),
      '@shared': dir('./src/shared'),
      '@features': dir('./src/features'),
      '@platform': dir('./src/platform'),
    },
  },
  server: {
    port: 5173,
    host: true, // reachable from a phone on the same Wi-Fi
    proxy: modelProxy,
  },
  preview: { proxy: modelProxy },
  worker: { format: 'es' },
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 60_000,
  },
});
