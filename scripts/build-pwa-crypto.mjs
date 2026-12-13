import { build } from 'vite';
import { readFileSync } from 'node:fs';

const license = readFileSync('node_modules/@noble/hashes/LICENSE', 'utf8');

await build({
  configFile: false,
  publicDir: false,
  logLevel: 'warn',
  build: {
    outDir: 'client',
    emptyOutDir: false,
    minify: false,
    lib: {
      entry: 'scripts/pwa-crypto-entry.mjs',
      name: 'FaderDeckPairCrypto',
      formats: ['iife'],
    },
    rollupOptions: {
      output: {
        entryFileNames: 'pwa-crypto.js',
        banner: `/* @noble/hashes\n${license}\n*/`,
      },
    },
  },
});
