'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createTokenStore } = require('../bridge/token-store.cjs');
const { networkAddresses, networkAddress } = require('../bridge/network-addresses.cjs');

function ipv4(address, internal = false) {
  return {
    address,
    family: 'IPv4',
    internal,
    netmask: '255.255.255.0',
    mac: '00:00:00:00:00:00',
    cidr: `${address}/24`,
  };
}

test('reuses a valid persisted pairing token and enforces private file permissions on POSIX', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'faderdeck-token-store-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const tokenPath = path.join(directory, '.faderdeck-token');
  fs.writeFileSync(tokenPath, '0123456789abcdef0123456789abcdef\n', { mode: 0o644 });
  const token = createTokenStore(tokenPath).loadOrCreate();
  assert.equal(token, '0123456789abcdef0123456789abcdef');
  if (process.platform !== 'win32') assert.equal(fs.statSync(tokenPath).mode & 0o777, 0o600);
});

test('rejects malformed tokens without silently replacing them', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'faderdeck-token-store-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const tokenPath = path.join(directory, '.faderdeck-token');
  fs.writeFileSync(tokenPath, 'not-a-valid-token');
  assert.throws(() => createTokenStore(tokenPath).loadOrCreate(), /código de pareamento salvo/i);
  assert.equal(fs.readFileSync(tokenPath, 'utf8'), 'not-a-valid-token');
});

test('creates a persistent token and rotates only when requested', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'faderdeck-token-store-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const tokenPath = path.join(directory, '.faderdeck-token');
  const store = createTokenStore(tokenPath);
  const first = store.loadOrCreate();
  assert.match(first, /^[a-f0-9]{32}$/);
  assert.equal(createTokenStore(tokenPath).loadOrCreate(), first);
  const second = store.rotate();
  assert.match(second, /^[a-f0-9]{32}$/);
  assert.notEqual(second, first);
  assert.equal(fs.readFileSync(tokenPath, 'utf8').trim(), second);
});

test('fails explicitly if initial token persistence fails', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'faderdeck-token-store-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const tokenPath = path.join(directory, 'missing-parent', '.faderdeck-token');
  assert.throws(() => createTokenStore(tokenPath).loadOrCreate(), { code: 'ENOENT' });
});

test('a failed rotation preserves the previously saved token', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'faderdeck-token-store-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const tokenPath = path.join(directory, '.faderdeck-token');
  const store = createTokenStore(tokenPath);
  const token = store.loadOrCreate();
  const rename = fs.renameSync;
  try {
    fs.renameSync = () => {
      throw new Error('rename failed');
    };
    assert.throws(() => store.rotate(), /rename failed/);
  } finally {
    fs.renameSync = rename;
  }
  assert.equal(createTokenStore(tokenPath).loadOrCreate(), token);
  assert.deepEqual(fs.readdirSync(directory), ['.faderdeck-token']);
});

test('selects private Wi-Fi addresses ahead of corporate networks and filters virtual, link-local, and CGNAT adapters', () => {
  const interfaces = {
    eth0: [ipv4('10.25.3.10')],
    wlan0: [ipv4('192.168.20.7')],
    corp172: [ipv4('172.20.4.2')],
    public: [ipv4('8.8.8.8')],
    carrier: [ipv4('100.80.1.4')],
    linklocal: [ipv4('169.254.3.4')],
    docker0: [ipv4('172.18.0.1')],
    internal: [ipv4('192.168.1.1', true)],
    wlanIpv6: [{ address: 'fe80::1', family: 'IPv6', internal: false }],
  };
  const entries = networkAddresses(interfaces);
  assert.deepEqual(
    entries.map(({ address }) => address),
    ['192.168.20.7', '10.25.3.10', '172.20.4.2', '8.8.8.8'],
  );
  assert.equal(networkAddress(interfaces), '192.168.20.7');
});

test('falls back to loopback when no usable interface exists', () => {
  assert.deepEqual(
    networkAddresses({ lo: [ipv4('127.0.0.1', true)], apipa: [ipv4('169.254.1.2')] }),
    [],
  );
  assert.equal(networkAddress({}), '127.0.0.1');
});

test('classifies likely USB tethering without treating generic en interfaces as USB', () => {
  const entries = networkAddresses({
    en0: [ipv4('192.168.1.12')],
    en5: [ipv4('172.20.10.3')],
    'Ethernet RNDIS': [ipv4('192.168.77.2')],
    'Apple Mobile Device Ethernet': [ipv4('10.4.0.2')],
    eth0: [ipv4('192.168.42.5')],
    'USB Android': [ipv4('169.254.2.1')],
    'USB loopback': [ipv4('192.168.42.1', true)],
  });
  assert.deepEqual(Object.fromEntries(entries.map(({ address, type }) => [address, type])), {
    '192.168.1.12': 'lan',
    '172.20.10.3': 'usb',
    '192.168.77.2': 'usb',
    '10.4.0.2': 'usb',
    '192.168.42.5': 'usb',
  });
});

test('distinguishes macOS Wi-Fi from USB on the same tethering subnet', () => {
  const entries = networkAddresses(
    {
      en0: [ipv4('172.20.10.2')],
      en5: [ipv4('172.20.10.3')],
      en6: [ipv4('172.20.10.4')],
    },
    'darwin',
  );
  assert.deepEqual(Object.fromEntries(entries.map(({ address, type }) => [address, type])), {
    '172.20.10.2': 'lan',
    '172.20.10.3': 'usb',
    '172.20.10.4': 'usb',
  });
});

test('recognizes NCM adapters without mistaking Wi-Fi hotspot subnets for USB', () => {
  const entries = networkAddresses(
    {
      wlan0: [ipv4('192.168.42.7')],
      'Ethernet NCM': [ipv4('192.168.50.3')],
      'Remote NDIS Compatible Device': [ipv4('192.168.51.3')],
      'Wi-Fi': [ipv4('172.20.10.2')],
    },
    'win32',
  );
  assert.deepEqual(Object.fromEntries(entries.map(({ address, type }) => [address, type])), {
    '192.168.42.7': 'lan',
    '192.168.50.3': 'usb',
    '192.168.51.3': 'usb',
    '172.20.10.2': 'lan',
  });
});
