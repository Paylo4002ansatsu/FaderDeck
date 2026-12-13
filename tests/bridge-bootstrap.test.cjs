'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { spawnSync } = require('node:child_process');

const bootstrap = fs.readFileSync(path.join(__dirname, '../client/bridge-bootstrap.js'), 'utf8');
const pwaBootstrap = fs.readFileSync(path.join(__dirname, '../client/pwa-bootstrap.js'), 'utf8');

function runBootstrap(address, { failStorage = false, values = {}, userAgent = 'iPhone' } = {}) {
  const initialUrl = new URL(address);
  const location = {
    pathname: initialUrl.pathname,
    search: initialUrl.search,
    hash: initialUrl.hash,
    host: initialUrl.host,
    hostname: initialUrl.hostname,
    href: initialUrl.href,
  };
  const replacements = [];
  const listeners = new Map();
  const storage = new Map(Object.entries(values));
  const localStorage = {
    getItem: (key) => storage.get(key) || null,
    setItem(key, value) {
      if (failStorage) throw new Error('Storage unavailable');
      storage.set(key, value);
    },
    removeItem: (key) => storage.delete(key),
  };
  const errors = [];
  const document = { readyState: 'loading', addEventListener() {} };
  class WebSocket {}
  const window = {
    location,
    fetch() {},
    WebSocket,
    addEventListener: (name, listener) => listeners.set(name, listener),
    history: {
      replaceState(_state, _title, nextAddress) {
        replacements.push(nextAddress);
        const nextUrl = new URL(nextAddress, initialUrl.origin);
        location.pathname = nextUrl.pathname;
        location.search = nextUrl.search;
        location.hash = nextUrl.hash;
      },
    },
  };
  const context = {
    URLSearchParams,
    URL,
    Uint8Array,
    window,
    document,
    navigator: { userAgent, platform: 'iPhone' },
    localStorage,
    crypto: { getRandomValues: (bytes) => bytes.fill(7) },
    console: { error: (...args) => errors.push(args) },
  };
  vm.runInNewContext(bootstrap, context);
  vm.runInNewContext(pwaBootstrap, context);
  return { location, replacements, storage, errors, listeners };
}

test('stores the QR token and installation ID before removing it from the URL', () => {
  const { location, replacements, storage } = runBootstrap(
    'http://192.168.10.24:8788/?view=stage#bridgeToken=demo-code',
  );
  assert.equal(storage.get('faderdeck_pair_pending'), 'demo-code');
  assert.equal(storage.get('faderdeck-bridge-token-v1'), 'paired-device');
  assert.equal(storage.get('faderdeck-bridge-url-v1'), '192.168.10.24:8788');
  assert.match(storage.get('faderdeck_device_id'), /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.equal(location.search, '?view=stage');
  assert.equal(location.hash, '');
  assert.equal(replacements.length, 1);
});

test('prefers the latest QR fragment over an older query code', () => {
  const { location, replacements, storage } = runBootstrap(
    'http://192.168.10.24:8788/?bridgeToken=query-code#bridgeToken=fragment-code&view=stage',
    { values: { faderdeck_device_id: 'existing-id' } },
  );
  assert.equal(storage.get('faderdeck_pair_pending'), 'fragment-code');
  assert.equal(storage.get('faderdeck_device_id'), 'existing-id');
  assert.equal(location.search, '');
  assert.equal(location.hash, '#view=stage');
  assert.equal(replacements.length, 1);
});

test('does not remove the QR token if persistent storage fails', () => {
  const { location, replacements, errors } = runBootstrap(
    'http://192.168.10.24:8788/#bridgeToken=demo-code',
    { failStorage: true },
  );
  assert.equal(location.hash, '#bridgeToken=demo-code');
  assert.equal(replacements.length, 0);
  assert.equal(errors.length, 1);
});

test('preserves the existing desktop QR flow', () => {
  const { location, storage } = runBootstrap('http://192.168.10.24:8788/#bridgeToken=demo-code', {
    userAgent: 'Desktop',
  });
  assert.equal(new URLSearchParams(location.search).get('bridgeToken'), 'demo-code');
  assert.equal(location.hash, '');
  assert.equal(storage.size, 0);
});

test('removes the stored QR token when the pairing expires', () => {
  const { storage, listeners } = runBootstrap('http://192.168.10.24:8788/', {
    values: { faderdeck_bridge_token: 'expired-code', faderdeck_pair_secret: 'expired-code' },
  });
  listeners.get('faderdeck:bridge-status')({ detail: 'expired' });
  assert.equal(storage.has('faderdeck_bridge_token'), false);
  assert.equal(storage.has('faderdeck_pair_secret'), false);
});

test('distributed controller bundle has valid JavaScript syntax', () => {
  const bundle = path.join(__dirname, '../client/assets/index-RrCrAh5A.js');
  const result = spawnSync(process.execPath, ['--check', bundle], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
