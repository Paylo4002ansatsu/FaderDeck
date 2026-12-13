import js from '@eslint/js';
import globals from 'globals';

const nodeFiles = [
  'main.js',
  'electron-utils.cjs',
  'server.cjs',
  'server-utils.cjs',
  'bridge/**/*.cjs',
  'scripts/**/*.{js,cjs,mjs}',
  'tests/**/*.{js,cjs,mjs}',
];

const browserFiles = [
  'assets/**/*.js',
  'client/bridge-bootstrap.js',
  'client/update-modal.js',
  'client/admin/**/*.js',
  'client/stage-mode-enhancements.js',
  'client/sw.js',
  'docs/**/*.js',
  'qr-overlay.js',
];

export default [
  {
    ignores: [
      '.faderdeck-build/**',
      '.faderdeck-secrets/**',
      'client/assets/**',
      'client/pwa-crypto.js',
      'coverage/**',
      'dist/**',
      'node_modules/**',
      'release/**',
    ],
  },
  js.configs.recommended,
  {
    files: ['**/*.{js,cjs,mjs}'],
    languageOptions: {
      ecmaVersion: 'latest',
    },
    rules: {
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  {
    files: nodeFiles,
    languageOptions: {
      sourceType: 'commonjs',
      globals: globals.node,
    },
  },
  {
    files: ['scripts/**/*.mjs'],
    languageOptions: { sourceType: 'module' },
  },
  {
    files: browserFiles,
    languageOptions: {
      sourceType: 'script',
      globals: globals.browser,
    },
  },
  {
    files: ['docs/auth-callback.js', 'docs/checkout.js', 'docs/dialog.js'],
    languageOptions: {
      sourceType: 'module',
      globals: { ...(globals.browser || {}), __FADERDECK_VERSION__: 'readonly' },
    },
  },
  {
    files: ['supabase/functions/_shared/**/*.mjs'],
    languageOptions: {
      sourceType: 'module',
      globals: { ...globals.node, ...globals.browser, Deno: 'readonly' },
    },
  },
];
