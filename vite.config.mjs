import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const repositoryRoot = path.dirname(fileURLToPath(import.meta.url));
const packageJson = JSON.parse(
  readFileSync(new globalThis.URL('./package.json', import.meta.url), 'utf8'),
);

export default defineConfig({
  root: path.join(repositoryRoot, 'docs'),
  envDir: repositoryRoot,
  define: {
    __FADERDECK_VERSION__: JSON.stringify(packageJson.version),
  },
  build: {
    outDir: path.join(repositoryRoot, 'dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: path.join(repositoryRoot, 'docs/index.html'),
        connectionGuide: path.join(repositoryRoot, 'docs/guia/index.html'),
        windowsGuide: path.join(repositoryRoot, 'docs/guia-midi-windows.html'),
        terms: path.join(repositoryRoot, 'docs/termos.html'),
        privacy: path.join(repositoryRoot, 'docs/privacidade.html'),
        refunds: path.join(repositoryRoot, 'docs/reembolso.html'),
      },
    },
  },
});
