'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createHttpHandler } = require('../bridge/http-router.cjs');
const { createLoginAttemptLimiter } = require('../bridge/rate-limiter.cjs');
const { createAccountHistory } = require('../server-utils.cjs');
const { networkAddresses } = require('../bridge/network-addresses.cjs');
const { createPairedDevices } = require('../bridge/paired-devices.cjs');
const crypto = require('node:crypto');

async function createFixture({
  entitlementService,
  supabaseClient,
  updateChecker,
  loginLimiter,
  activateOperationalBridge,
  accountHistory,
  pairedDevices,
  networkAddresses = () => [],
} = {}) {
  let port = 0;
  let selectedPortCalls = 0;
  let layout = { version: 0, pages: [], activePageId: '' };
  const server = http.createServer(
    createHttpHandler({
      clientDir: path.join(__dirname, '..', 'client'),
      getPort: () => port,
      getLanPort: () => 0,
      getToken: () => 'bridge-token',
      getPairedDevices: () => pairedDevices,
      getLayout: () => layout,
      setLayout: (next) => {
        layout = next;
      },
      setLayoutInitialized() {},
      getMidiManager: () => ({
        listPorts: () => ({ outputs: [], inputs: [] }),
        selectedOutputIndex: -1,
        selectedInputIndex: -1,
        selectPorts(outputIndex, inputIndex) {
          selectedPortCalls += 1;
          return { outputIndex, inputIndex };
        },
      }),
      getConnectionStatus: () => ({ clients: 0, remoteClients: 0, remoteAddresses: [] }),
      networkAddresses,
      rotateToken() {},
      persistLayout: async () => {},
      broadcast() {},
      entitlementService,
      accountHistory,
      activateOperationalBridge,
      supabaseClient,
      updateChecker,
      loginLimiter,
    }),
  );
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  port = server.address().port;

  return {
    port,
    server,
    get selectedPortCalls() {
      return selectedPortCalls;
    },
  };
}

test('device pairing requires the QR token, an approved origin and a single-use proof', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'faderdeck-paired-http-'));
  const pairedDevices = createPairedDevices(path.join(directory, 'devices.json'));
  const fixture = await createFixture({ pairedDevices });
  t.after(async () => {
    await new Promise((resolve) => fixture.server.close(resolve));
    await fs.rm(directory, { recursive: true, force: true });
  });
  const id = 'a4d24780-9c52-41f2-b20f-223456789abc';
  const clientNonce = 'a'.repeat(32);
  assert.equal(
    (await request(fixture, '/api/device/pair', { deviceId: id, token: 'wrong' }, 'POST')).status,
    401,
  );
  const paired = await request(
    fixture,
    '/api/device/pair',
    { deviceId: id, token: 'bridge-token' },
    'POST',
  );
  assert.equal(paired.status, 200);
  const secret = paired.body.secret;
  const challengePath = `/api/device/challenge?deviceId=${id}&clientNonce=${clientNonce}`;
  assert.equal(
    (await request(fixture, challengePath, undefined, 'GET', { Origin: 'http://192.168.1.9:8788' }))
      .status,
    403,
  );
  const challenge = await request(fixture, challengePath);
  assert.equal(challenge.status, 200);
  const key = crypto.createHash('sha256').update(secret).digest();
  const sign = (message) => crypto.createHmac('sha256', key).update(message).digest('hex');
  assert.equal(challenge.body.proof, sign(`bridge:${id}:${clientNonce}:${challenge.body.nonce}`));
  const authPath = `/api/auth?deviceId=${id}&nonce=${challenge.body.nonce}&proof=${sign(`auth:${id}:${challenge.body.nonce}`)}`;
  const authorized = await request(fixture, authPath, undefined, 'POST');
  assert.equal(authorized.status, 200);
  assert.match(authorized.body.wsNonce, /^[a-f0-9]{32}$/);
  assert.equal(authorized.body.token, undefined);
  assert.equal((await request(fixture, authPath, undefined, 'POST')).status, 401);
});

test('pairing selects only current local addresses and keeps token and origin checks', async (t) => {
  let addresses = [
    { address: '192.168.1.4', interface: 'Wi-Fi', type: 'lan' },
    { address: '192.168.42.2', interface: 'RNDIS', type: 'usb' },
  ];
  const fixture = await createFixture({ networkAddresses: () => addresses });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  const initial = await request(fixture, '/api/pairing?prefer=usb');
  assert.equal(initial.body.ip, '192.168.42.2');
  assert.equal(new URL(initial.body.url).hostname, '192.168.42.2');
  assert.equal(new URL(initial.body.url).search, '');
  assert.equal(
    new URLSearchParams(new URL(initial.body.url).hash.slice(1)).get('bridgeToken'),
    'bridge-token',
  );
  assert.match(initial.body.qr, /^data:image\/png;base64,/);
  assert.equal(initial.body.addresses[1].type, 'usb');

  const wifiMode = await request(fixture, '/api/pairing?mode=wifi');
  assert.equal(wifiMode.body.ip, '192.168.1.4');
  const usbMode = await request(fixture, '/api/pairing?mode=usb');
  assert.equal(usbMode.body.ip, '192.168.42.2');
  assert.equal(
    (await request(fixture, '/api/pairing?mode=usb&address=192.168.1.4')).body.code,
    'ADDRESS_UNAVAILABLE',
  );
  assert.equal((await request(fixture, '/api/pairing?mode=unknown')).status, 400);

  const selected = await request(fixture, '/api/pairing?address=192.168.1.4');
  assert.equal(selected.body.ip, '192.168.1.4');
  assert.equal((await request(fixture, '/api/pairing?address=8.8.8.8')).status, 409);
  assert.equal(
    (
      await request(fixture, '/api/pairing?prefer=usb', undefined, 'GET', {
        'X-FaderDeck-Token': '',
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await request(fixture, '/api/pairing?prefer=usb', undefined, 'GET', {
        Origin: 'https://other.example',
      })
    ).status,
    403,
  );
  addresses = addresses.slice(0, 1);
  assert.equal((await request(fixture, '/api/pairing?mode=usb')).body.ip, '127.0.0.1');
  assert.equal(
    (await request(fixture, '/api/pairing?address=192.168.42.2')).body.code,
    'ADDRESS_UNAVAILABLE',
  );
  assert.equal((await request(fixture, '/api/pairing?prefer=usb')).body.ip, '192.168.1.4');
  addresses = [];
  assert.equal((await request(fixture, '/api/pairing?prefer=usb')).body.ip, '127.0.0.1');
});

test('pairing selects the macOS USB adapter instead of en0 on the same subnet', async (t) => {
  const entries = networkAddresses(
    {
      en0: [{ address: '172.20.10.2', family: 'IPv4', internal: false }],
      en5: [{ address: '172.20.10.3', family: 'IPv4', internal: false }],
    },
    'darwin',
  );
  const fixture = await createFixture({ networkAddresses: () => entries });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  assert.equal((await request(fixture, '/api/pairing?mode=usb')).body.ip, '172.20.10.3');
  assert.equal((await request(fixture, '/api/pairing?mode=wifi')).body.ip, '172.20.10.2');
  assert.equal((await request(fixture, '/api/pairing?mode=usb&address=172.20.10.2')).status, 409);
});

test('security and private cache headers cover pages, APIs, preflight and errors', async (t) => {
  const fixture = await createFixture();
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  for (const [pathname, options] of [
    ['/', {}],
    ['/bridge', {}],
    ['/api/auth', { method: 'OPTIONS' }],
    ['/api/account/status', {}],
    ['/missing-file.js', {}],
    ['/api/account/status', { headers: { Origin: 'https://unrelated.example' } }],
  ]) {
    const response = await fetch(`http://127.0.0.1:${fixture.port}${pathname}`, options);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff', pathname);
    assert.equal(response.headers.get('x-frame-options'), 'DENY', pathname);
    assert.equal(
      response.headers.get('cache-control'),
      'no-store, no-cache, must-revalidate, private',
      pathname,
    );
    assert.equal(response.headers.get('access-control-allow-origin'), null, pathname);
    await response.arrayBuffer();
  }
  const guide = await fetch(`http://127.0.0.1:${fixture.port}/guia-midi-windows.html`);
  assert.equal(guide.headers.get('x-frame-options'), 'SAMEORIGIN');
  await guide.arrayBuffer();
});

test('blocks login after five failures without calling Supabase again until expiry', async (t) => {
  let time = 1000000;
  let calls = 0;
  const loginLimiter = createLoginAttemptLimiter({ now: () => time });
  const fixture = await createFixture({
    loginLimiter,
    supabaseClient: {
      isSupabaseConfigured: () => true,
      async signInWithEmailAndPassword() {
        calls++;
        throw Object.assign(new Error('invalid credentials'), { status: 400 });
      },
    },
  });
  t.after(async () => {
    loginLimiter.close();
    await new Promise((resolve) => fixture.server.close(resolve));
  });
  const body = { email: 'user@example.invalid', password: 'bad-password' };
  for (let attempt = 0; attempt < 4; attempt++) {
    assert.equal((await request(fixture, '/api/account/login', body, 'POST')).status, 401);
  }
  const blocked = await request(fixture, '/api/account/login', body, 'POST');
  assert.equal(blocked.status, 429);
  assert.match(blocked.body.error, /1 minuto/);
  assert.equal((await request(fixture, '/api/account/login', body, 'POST')).status, 429);
  assert.equal(calls, 5);
  time += 60 * 1000;
  assert.equal((await request(fixture, '/api/account/login', body, 'POST')).status, 401);
  assert.equal(calls, 6);
});

test('login distinguishes unconfirmed email, invalid credentials and other auth errors', async (t) => {
  let authError;
  const fixture = await createFixture({
    supabaseClient: {
      isSupabaseConfigured: () => true,
      async signInWithEmailAndPassword() {
        throw authError;
      },
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  const body = { email: 'user@example.invalid', password: 'password' };
  for (const [code, message, expectedCode, expectedMessage] of [
    [
      'email_not_confirmed',
      'Email not confirmed',
      'EMAIL_NOT_CONFIRMED',
      /ainda não foi confirmado/,
    ],
    [
      'invalid_credentials',
      'Invalid login credentials',
      'INVALID_CREDENTIALS',
      /E-mail ou senha incorretos/,
    ],
    ['other', 'Other auth error', 'AUTHENTICATION_FAILED', /Não foi possível autenticar sua conta/],
  ]) {
    authError = Object.assign(new Error(message), { code, status: 400 });
    const result = await request(fixture, '/api/account/login', body, 'POST');
    assert.equal(result.body.code, expectedCode);
    assert.match(result.body.error, expectedMessage);
  }
});

function request(fixture, url, body, method = 'GET', headers = {}) {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const outgoing = http.request(
      {
        hostname: '127.0.0.1',
        port: fixture.port,
        path: url,
        method,
        headers: {
          Origin: `http://127.0.0.1:${fixture.port}`,
          'X-FaderDeck-Token': 'bridge-token',
          ...headers,
          ...(payload
            ? {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(payload),
              }
            : {}),
        },
      },
      (incoming) => {
        let responseBody = '';
        incoming.setEncoding('utf8');
        incoming.on('data', (chunk) => {
          responseBody += chunk;
        });
        incoming.on('end', () =>
          resolve({ status: incoming.statusCode, body: JSON.parse(responseBody) }),
        );
      },
    );
    outgoing.once('error', reject);
    outgoing.end(payload);
  });
}

test('requires a bridge token and rejects foreign origins and host headers', async (t) => {
  const fixture = await createFixture();
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  assert.equal(
    (
      await request(fixture, '/api/account/status', undefined, 'GET', {
        'X-FaderDeck-Token': '',
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await request(fixture, '/api/account/status', undefined, 'GET', {
        'X-FaderDeck-Token': 'wrong',
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await request(fixture, '/api/account/status', undefined, 'GET', {
        Origin: 'https://attacker.example',
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await request(fixture, '/api/auth', undefined, 'POST', {
        Host: `attacker.example:${fixture.port}`,
        Origin: `http://attacker.example:${fixture.port}`,
      })
    ).status,
    403,
  );
});

test('requires a valid entitlement before selecting MIDI ports', async (t) => {
  const fixture = await createFixture({
    entitlementService: { getEntitlement: async () => ({ allowed: false }) },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));

  const response = await request(
    fixture,
    '/api/ports/select',
    { token: 'bridge-token', outputIndex: 0, inputIndex: -1 },
    'POST',
  );

  assert.equal(response.status, 403);
  assert.equal(response.body.code, 'ENTITLEMENT_REQUIRED');
  assert.equal(fixture.selectedPortCalls, 0);
});

test('allows MIDI port selection when the entitlement is valid', async (t) => {
  const fixture = await createFixture({
    entitlementService: { getEntitlement: async () => ({ allowed: true }) },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));

  const response = await request(
    fixture,
    '/api/ports/select',
    { outputIndex: 0, inputIndex: -1 },
    'POST',
  );

  assert.equal(response.status, 200);
  assert.equal(fixture.selectedPortCalls, 1);
});

test('removes a device for the authenticated account and refreshes the status', async (t) => {
  const calls = [];
  const machineId = 'a'.repeat(64);
  const fixture = await createFixture({
    entitlementService: {
      getEntitlement: async () => ({ allowed: true, kind: 'license' }),
      clearCache: () => calls.push('clear'),
    },
    supabaseClient: {
      isSupabaseConfigured: () => true,
      getCurrentSession: async () => ({ user: { id: 'user', email: 'a@example.com' } }),
      invokeEdgeFunction: async (name, body) => {
        calls.push([name, body]);
        return { trial: null };
      },
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  const response = await request(fixture, '/api/account/devices/remove', { machineId }, 'POST');
  assert.equal(response.status, 200);
  assert.deepEqual(calls[0], ['device-remove', { machineId }]);
  assert.equal(calls[1], 'clear');
  assert.equal(response.body.entitlement.allowed, true);
});

test('requires explicit confirmation and forwards a device transfer', async (t) => {
  const calls = [];
  const machineId = 'a'.repeat(64);
  const fixture = await createFixture({
    entitlementService: {
      transferDevice: async (oldId) => {
        calls.push(oldId);
        return { allowed: true };
      },
      getEntitlement: async () => ({ allowed: true, kind: 'license' }),
    },
    supabaseClient: {
      isSupabaseConfigured: () => true,
      getCurrentSession: async () => ({ user: { id: 'user' } }),
      invokeEdgeFunction: async () => ({ trial: null }),
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  const rejected = await request(fixture, '/api/account/devices/transfer', { machineId }, 'POST');
  assert.equal(rejected.status, 400);
  assert.deepEqual(calls, []);
  const accepted = await request(
    fixture,
    '/api/account/devices/transfer',
    { machineId, confirmTransfer: true },
    'POST',
  );
  assert.equal(accepted.status, 200);
  assert.deepEqual(calls, [machineId]);
});

test('checkout route requires an authenticated Supabase session', async (t) => {
  const fixture = await createFixture({
    supabaseClient: {
      isSupabaseConfigured: () => true,
      getCurrentSession: async () => null,
      invokeEdgeFunction: async () => assert.fail('checkout must not run without a session'),
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));

  const response = await request(fixture, '/api/account/checkout', { plan_type: 'solo' }, 'POST');
  assert.equal(response.status, 401);
  assert.equal(response.body.code, 'AUTHENTICATION_REQUIRED');
});

test('checkout route invokes the authenticated Edge Function with the selected plan', async (t) => {
  const calls = [];
  const fixture = await createFixture({
    supabaseClient: {
      isSupabaseConfigured: () => true,
      getCurrentSession: async () => ({ user: { id: 'user' } }),
      invokeEdgeFunction: async (name, body) => {
        calls.push([name, body]);
        return {
          checkout_url: 'https://checkout.infinitepay.io/pay/abc',
          order_nsu: 'FD-test-123',
        };
      },
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));

  const response = await request(fixture, '/api/account/checkout', { plan_type: 'multi' }, 'POST');
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [['create-checkout', { plan_type: 'multi' }]]);
  assert.equal(response.body.checkout_url, 'https://checkout.infinitepay.io/pay/abc');
  assert.equal(response.body.order_nsu, 'FD-test-123');
});

test('checkout route preserves APP_OUTDATED from the Supabase Edge Function', async (t) => {
  const fixture = await createFixture({
    supabaseClient: {
      isSupabaseConfigured: () => true,
      getCurrentSession: async () => ({ user: { id: 'user' } }),
      invokeEdgeFunction: async () => {
        throw Object.assign(new Error('Atualize para continuar.'), {
          status: 426,
          code: 'APP_OUTDATED',
          minVersion: '1.0.13',
        });
      },
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));

  const response = await request(fixture, '/api/account/checkout', { plan_type: 'solo' }, 'POST');
  assert.equal(response.status, 426);
  assert.equal(response.body.code, 'APP_OUTDATED');
  assert.equal(response.body.minVersion, '1.0.13');
});

test('expired trial permits checkout, blocks MIDI and activates a confirmed license', async (t) => {
  let paid = false;
  let activated = 0;
  const calls = [];
  const fixture = await createFixture({
    entitlementService: {
      getEntitlement: async () =>
        paid
          ? { allowed: true, kind: 'license', plan_code: 'solo_30' }
          : { allowed: false, kind: 'trial', code: 'TRIAL_EXPIRED' },
    },
    activateOperationalBridge: async () => {
      activated += 1;
      return true;
    },
    supabaseClient: {
      isSupabaseConfigured: () => true,
      getCurrentSession: async () => ({ user: { id: 'user' } }),
      invokeEdgeFunction: async (name, body) => {
        calls.push([name, body]);
        if (name === 'trial-status') return { trial: {}, expired: true };
        if (body.action === 'reconcile') {
          paid = true;
          return { paid: true };
        }
        return { checkout_url: 'https://checkout.infinitepay.io/pay/abc' };
      },
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  assert.equal((await request(fixture, '/api/ports/select', {}, 'POST')).status, 403);
  assert.equal(
    (await request(fixture, '/api/account/checkout', { plan_type: 'solo' }, 'POST')).status,
    200,
  );
  const result = await request(fixture, '/api/account/payment/reconcile', {}, 'POST');
  assert.equal(result.status, 200);
  assert.equal(result.body.session.authenticated, true);
  assert.equal(result.body.entitlement.kind, 'license');
  assert.equal(result.body.trial_expired, false);
  assert.equal(activated, 1);
  assert.ok(
    calls.some(([name, body]) => name === 'create-checkout' && body.action === 'reconcile'),
  );
  assert.equal((await request(fixture, '/api/ports/select', {}, 'POST')).status, 200);
});

test('payment verification surfaces missing return identifiers without activating MIDI', async (t) => {
  const fixture = await createFixture({
    entitlementService: {
      getEntitlement: async () => ({ allowed: false, kind: 'trial', code: 'TRIAL_EXPIRED' }),
    },
    activateOperationalBridge: async () =>
      assert.fail('unconfirmed payment must not activate MIDI'),
    supabaseClient: {
      isSupabaseConfigured: () => true,
      getCurrentSession: async () => ({ user: { id: 'user' } }),
      invokeEdgeFunction: async (name) => {
        if (name === 'trial-status') return { trial: {}, expired: true };
        throw Object.assign(new Error('Volte pelo botão Continuar no checkout.'), {
          status: 409,
          code: 'PAYMENT_DETAILS_REQUIRED',
        });
      },
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  const result = await request(fixture, '/api/account/payment/reconcile', {}, 'POST');
  assert.equal(result.status, 409);
  assert.equal(result.body.code, 'PAYMENT_DETAILS_REQUIRED');
  assert.match(result.body.error, /Continuar/);
});

test('refresh activates an already paid license without reconciling an old pending order', async (t) => {
  let activated = 0;
  const fixture = await createFixture({
    entitlementService: {
      getEntitlement: async (options) => {
        assert.equal(options.onlineOnly, true);
        return { allowed: true, kind: 'license', plan_code: 'solo_30' };
      },
    },
    activateOperationalBridge: async () => {
      activated++;
      return true;
    },
    supabaseClient: {
      isSupabaseConfigured: () => true,
      getCurrentSession: async () => ({ user: { id: 'user' } }),
      invokeEdgeFunction: async (name) => {
        assert.equal(name, 'trial-status');
        return { trial: {}, expired: true };
      },
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  const result = await request(fixture, '/api/account/payment/reconcile', {}, 'POST');
  assert.equal(result.status, 200);
  assert.equal(result.body.entitlement.kind, 'license');
  assert.equal(result.body.trial_expired, false);
  assert.equal(activated, 1);
});

test('refresh preserves a paid device-limit response without starting payment reconciliation', async (t) => {
  const fixture = await createFixture({
    entitlementService: {
      getEntitlement: async () => ({
        allowed: false,
        kind: 'license',
        plan_code: 'solo_30',
        code: 'DEVICE_LIMIT_REACHED',
      }),
    },
    supabaseClient: {
      isSupabaseConfigured: () => true,
      getCurrentSession: async () => ({ user: { id: 'user' } }),
      invokeEdgeFunction: async (name) => {
        assert.equal(name, 'trial-status');
        return { trial: {}, expired: true };
      },
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  const result = await request(fixture, '/api/account/payment/reconcile', {}, 'POST');
  assert.equal(result.status, 200);
  assert.equal(result.body.entitlement.code, 'DEVICE_LIMIT_REACHED');
});

test('refresh does not use offline cache or reconcile after a validation failure', async (t) => {
  const fixture = await createFixture({
    entitlementService: {
      getEntitlement: async () => ({
        allowed: false,
        kind: 'none',
        reason: 'server_validation_failed',
        message: 'Não foi possível verificar sua licença no servidor. Tente novamente.',
      }),
    },
    activateOperationalBridge: async () => assert.fail('must not activate'),
    supabaseClient: {
      isSupabaseConfigured: () => true,
      getCurrentSession: async () => ({ user: { id: 'user' } }),
      invokeEdgeFunction: async (name) => {
        assert.equal(name, 'trial-status');
        return { trial: {}, expired: true };
      },
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  const result = await request(fixture, '/api/account/payment/reconcile', {}, 'POST');
  assert.equal(result.status, 503);
  assert.equal(result.body.code, 'LICENSE_VALIDATION_FAILED');
  assert.match(result.body.error, /verificar sua licença/);
});

test('refresh cannot activate a cached license when the session is offline', async (t) => {
  const fixture = await createFixture({
    entitlementService: {
      getEntitlement: async () => assert.fail('must not use offline cache'),
    },
    activateOperationalBridge: async () => assert.fail('must not activate'),
    supabaseClient: {
      isSupabaseConfigured: () => true,
      getCurrentSession: async () => {
        throw Object.assign(new Error('offline'), { name: 'AuthRetryableFetchError' });
      },
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  const result = await request(fixture, '/api/account/payment/reconcile', {}, 'POST');
  assert.equal(result.status, 502);
  assert.equal(result.body.code, 'PAYMENT_VERIFICATION_FAILED');
});

test('logging in with a paid license starts the bridge despite an expired trial', async (t) => {
  let activated = 0;
  const fixture = await createFixture({
    entitlementService: {
      getEntitlement: async () => ({ allowed: true, kind: 'license', plan_code: 'solo_30' }),
    },
    activateOperationalBridge: async () => {
      activated++;
      return true;
    },
    supabaseClient: {
      isSupabaseConfigured: () => true,
      signInWithEmailAndPassword: async () => {},
      getCurrentSession: async () => ({ user: { id: 'user' } }),
      invokeEdgeFunction: async () => ({ trial: {}, expired: true }),
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  const result = await request(
    fixture,
    '/api/account/login',
    { email: 'user@example.com', password: 'password' },
    'POST',
  );
  assert.equal(result.status, 200);
  assert.equal(result.body.entitlement.kind, 'license');
  assert.equal(result.body.trial_expired, false);
  assert.equal(activated, 1);
});

test('rejects invalid device identifiers before invoking the backend', async (t) => {
  const fixture = await createFixture({
    supabaseClient: {
      isSupabaseConfigured: () => true,
      getCurrentSession: async () => ({ user: { id: 'user' } }),
      invokeEdgeFunction: async () => assert.fail('should not invoke backend'),
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  const response = await request(
    fixture,
    '/api/account/devices/remove',
    { machineId: 'bad' },
    'POST',
  );
  assert.equal(response.status, 400);
});

test('reactivates only the current authenticated device on explicit request', async (t) => {
  let reactivated = 0;
  const fixture = await createFixture({
    entitlementService: {
      reactivateDevice: async () => {
        reactivated += 1;
      },
      getEntitlement: async () => ({ allowed: true, kind: 'license' }),
    },
    supabaseClient: {
      isSupabaseConfigured: () => true,
      getCurrentSession: async () => ({ user: { id: 'user' } }),
      invokeEdgeFunction: async () => ({ trial: null }),
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  const response = await request(fixture, '/api/account/devices/activate', {}, 'POST');
  assert.equal(response.status, 200);
  assert.equal(reactivated, 1);
  assert.equal(response.body.entitlement.allowed, true);
});

test('account status uses the offline session when token refresh cannot reach Supabase', async (t) => {
  const fixture = await createFixture({
    entitlementService: {
      getEntitlement: async () => ({ allowed: true, kind: 'license' }),
      getOfflineSession: () => ({ user: { id: 'user', email: 'alex@example.com' } }),
    },
    supabaseClient: {
      isSupabaseConfigured: () => true,
      getCurrentSession: async () => {
        const error = new Error('offline');
        error.name = 'AuthRetryableFetchError';
        throw error;
      },
      invokeEdgeFunction: async () => assert.fail('offline status must not query trial status'),
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  const response = await request(fixture, '/api/account/status');
  assert.equal(response.status, 200);
  assert.equal(response.body.session.authenticated, true);
  assert.equal(response.body.session.email, 'a***@e***.com');
  assert.equal(response.body.entitlement.allowed, true);
});

test('a saved session uses the offline entitlement for account status and MIDI selection', async (t) => {
  const fixture = await createFixture({
    entitlementService: {
      getEntitlement: async (options) => {
        assert.notEqual(options?.onlineOnly, true);
        return { allowed: true, kind: 'license', plan_code: 'solo_30', offline: true };
      },
    },
    supabaseClient: {
      isSupabaseConfigured: () => true,
      getCurrentSession: async () => ({ user: { id: 'user', email: 'alex@example.com' } }),
      invokeEdgeFunction: async () => assert.fail('offline access must not query trial status'),
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  const status = await request(fixture, '/api/account/status');
  assert.equal(status.body.session.authenticated, true);
  assert.equal(status.body.entitlement.offline, true);
  assert.equal(status.body.trial_expired, false);
  const select = await request(
    fixture,
    '/api/ports/select',
    { token: 'bridge-token', outputIndex: 0, inputIndex: -1 },
    'POST',
  );
  assert.equal(select.status, 200);
  assert.equal(fixture.selectedPortCalls, 1);
});

test('exposes device limit details and blocks MIDI while the Individual plan is full', async (t) => {
  const machineId = 'c'.repeat(64);
  const entitlement = {
    allowed: false,
    kind: 'license',
    code: 'DEVICE_LIMIT_REACHED',
    message: 'Limite de dispositivos atingido.',
    plan_code: 'solo_30',
    max_devices: 1,
    devices: [
      {
        machineId,
        name: 'Computador',
        last_seen_at: null,
        transfer_available_at: '2027-03-01T00:00:00Z',
      },
    ],
  };
  const fixture = await createFixture({
    entitlementService: { getEntitlement: async () => entitlement },
    supabaseClient: {
      isSupabaseConfigured: () => true,
      getCurrentSession: async () => ({ user: { id: 'user' } }),
      invokeEdgeFunction: async () => ({ trial: null }),
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  const status = await request(fixture, '/api/account/status');
  assert.equal(status.body.entitlement.code, 'DEVICE_LIMIT_REACHED');
  assert.deepEqual(status.body.entitlement.devices, entitlement.devices);
  const select = await request(
    fixture,
    '/api/ports/select',
    { token: 'bridge-token', outputIndex: 0, inputIndex: -1 },
    'POST',
  );
  assert.equal(select.status, 403);
  assert.equal(select.body.code, 'DEVICE_LIMIT_REACHED');
  assert.equal(fixture.selectedPortCalls, 0);
});

test('account routes mask the email and never return session tokens', async (t) => {
  let session = null;
  let hasHistory = false;
  let entitlementAllowed = false;
  const calls = [];
  const fixture = await createFixture({
    accountHistory: {
      async record() {
        hasHistory = true;
      },
      async hasLoggedInBefore() {
        return hasHistory;
      },
    },
    entitlementService: {
      async startTrial() {
        calls.push('trial-start');
        entitlementAllowed = true;
      },
      async getEntitlement() {
        return {
          allowed: entitlementAllowed,
          kind: entitlementAllowed ? 'trial' : 'none',
          expires_at: entitlementAllowed ? '2026-12-03T12:00:00.000Z' : null,
          server_time: '2026-11-26T12:00:00.000Z',
          offline_grace_until: entitlementAllowed ? '2026-11-27T12:00:00.000Z' : null,
        };
      },
      clearCache() {
        calls.push('clearCache');
      },
    },
    supabaseClient: {
      isSupabaseConfigured: () => true,
      async getCurrentSession() {
        return session;
      },
      async signInWithEmailAndPassword() {
        session = {
          access_token: 'secret-access-token',
          refresh_token: 'secret-refresh-token',
          user: { id: 'user-id', email: 'alex@example.com' },
        };
      },
      async invokeEdgeFunction(name) {
        calls.push(name);
        return { trial: null, expired: false };
      },
      async signOut() {
        session = null;
      },
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));

  const login = await request(
    fixture,
    '/api/account/login',
    { email: 'alex@example.com', password: 'passphrase' },
    'POST',
  );
  assert.equal(login.status, 200);
  assert.equal(login.body.session.email, 'a***@e***.com');
  assert.equal(login.body.has_logged_in_before, true);
  assert.equal(login.body.entitlement.allowed, true);
  assert.equal(calls.filter((name) => name === 'trial-start').length, 1);
  assert.equal(JSON.stringify(login.body).includes('secret-access-token'), false);
  assert.equal(JSON.stringify(login.body).includes('secret-refresh-token'), false);

  const started = await request(fixture, '/api/account/trial/start', {}, 'POST');
  assert.equal(started.status, 200);
  assert.equal(started.body.entitlement.allowed, true);
  assert.ok(calls.includes('trial-start'));

  const loggedOut = await request(fixture, '/api/account/logout', {}, 'POST');
  assert.equal(loggedOut.status, 200);
  assert.equal(loggedOut.body.session.authenticated, false);
  assert.equal(loggedOut.body.has_logged_in_before, true);
  assert.ok(calls.includes('clearCache'));
});

test('an existing session establishes device login history', async (t) => {
  let hasHistory = false;
  const fixture = await createFixture({
    accountHistory: {
      async record() {
        hasHistory = true;
      },
      async hasLoggedInBefore() {
        return hasHistory;
      },
    },
    entitlementService: {
      async getEntitlement() {
        return { allowed: true, kind: 'license' };
      },
    },
    supabaseClient: {
      isSupabaseConfigured: () => true,
      getCurrentSession: async () => ({ user: { id: 'existing', email: 'user@example.com' } }),
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  const status = await request(fixture, '/api/account/status');
  assert.equal(status.body.session.authenticated, true);
  assert.equal(status.body.has_logged_in_before, true);
});

test('signup starts a trial immediately when Supabase returns a session', async (t) => {
  let session = null;
  let entitlementAllowed = false;
  const calls = [];
  const fixture = await createFixture({
    entitlementService: {
      async startTrial() {
        assert.ok(session, 'signup session is available before starting the trial');
        calls.push('trial-start');
        entitlementAllowed = true;
      },
      async getEntitlement() {
        return {
          allowed: entitlementAllowed,
          kind: entitlementAllowed ? 'trial' : 'none',
          expires_at: entitlementAllowed ? '2026-12-03T12:00:00.000Z' : null,
          server_time: '2026-11-26T12:00:00.000Z',
          offline_grace_until: entitlementAllowed ? '2026-11-27T12:00:00.000Z' : null,
        };
      },
    },
    supabaseClient: {
      isSupabaseConfigured: () => true,
      async getCurrentSession() {
        return session;
      },
      async signUpWithEmailAndPassword(email, password) {
        assert.equal(email, 'new@example.com');
        assert.equal(password, 'new-password1');
        session = {
          access_token: 'signup-access-token',
          refresh_token: 'signup-refresh-token',
          user: { id: 'new-user-id', email },
        };
        return { session };
      },
      async invokeEdgeFunction(name) {
        calls.push(name);
        return {
          trial: { status: 'active', ends_at: '2026-12-03T12:00:00.000Z' },
          expired: false,
        };
      },
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));

  const response = await request(
    fixture,
    '/api/account/signup',
    { email: 'new@example.com', password: 'new-password1' },
    'POST',
  );

  assert.equal(response.status, 200);
  assert.equal(response.body.session.authenticated, true);
  assert.equal(response.body.entitlement.allowed, true);
  assert.equal(response.body.confirmation_required, false);
  assert.equal(calls[0], 'trial-start');
  assert.equal(JSON.stringify(response.body).includes('signup-access-token'), false);
  assert.equal(JSON.stringify(response.body).includes('signup-refresh-token'), false);
});

test('signup asks users to confirm email when Supabase returns no session', async (t) => {
  const calls = [];
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'faderdeck-history-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const historyFile = path.join(dir, 'history');
  const fixture = await createFixture({
    accountHistory: createAccountHistory(historyFile),
    supabaseClient: {
      isSupabaseConfigured: () => true,
      async getCurrentSession() {
        return null;
      },
      async signUpWithEmailAndPassword() {
        return { session: null };
      },
      async invokeEdgeFunction(name) {
        calls.push(name);
      },
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  assert.equal((await request(fixture, '/api/account/status')).body.has_logged_in_before, false);

  const response = await request(
    fixture,
    '/api/account/signup',
    { email: 'confirm@example.com', password: 'new-password1' },
    'POST',
  );

  assert.equal(response.status, 200);
  assert.equal(response.body.session.authenticated, false);
  assert.equal(response.body.confirmation_required, true);
  assert.equal(response.body.has_logged_in_before, true);
  assert.equal(await createAccountHistory(historyFile).hasLoggedInBefore(), true);
  assert.equal(
    response.body.message,
    'Enviamos um link de confirmação para o seu e-mail. Confirme o cadastro antes de entrar.',
  );
  assert.deepEqual(calls, []);
});

test('signup confirms account creation even when a session lookup is unavailable', async (t) => {
  const fixture = await createFixture({
    supabaseClient: {
      isSupabaseConfigured: () => true,
      getCurrentSession: async () => {
        throw new Error('network unavailable after signup');
      },
      signUpWithEmailAndPassword: async () => ({ session: null }),
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  const response = await request(
    fixture,
    '/api/account/signup',
    { email: 'new@example.com', password: 'secure-password1' },
    'POST',
  );
  assert.equal(response.status, 200);
  assert.equal(response.body.confirmation_required, true);
});

for (const [upstream, status, code, message] of [
  [
    { code: 'user_already_exists', status: 422 },
    409,
    'USER_ALREADY_EXISTS',
    /^Este e-mail já possui uma conta cadastrada\. Use a aba Entrar para acessar\.$/,
  ],
  [
    { code: 'over_email_send_rate_limit', status: 429 },
    429,
    'EMAIL_SEND_FAILED',
    /^Não foi possível enviar o e-mail de confirmação agora\. Aguarde alguns instantes e tente novamente\.$/,
  ],
  [
    { message: 'Error sending confirmation email', status: 500 },
    502,
    'EMAIL_SEND_FAILED',
    /^Não foi possível enviar o e-mail de confirmação agora\. Aguarde alguns instantes e tente novamente\.$/,
  ],
  [{ code: 'weak_password', status: 422 }, 400, 'WEAK_PASSWORD', /8 caracteres/],
  [{ code: 'email_address_invalid', status: 400 }, 400, 'INVALID_EMAIL', /e-mail válido/],
  [
    { name: 'AuthRetryableFetchError' },
    503,
    'AUTH_NETWORK_ERROR',
    /^Sem conexão com a internet para criar sua conta\. Verifique sua rede e tente novamente\.$/,
  ],
  [
    { message: 'Database error saving new user: private detail', status: 500 },
    502,
    'SIGNUP_FAILED',
    /suporte/,
  ],
]) {
  test(`signup returns actionable ${code} without leaking upstream details`, async (t) => {
    const fixture = await createFixture({
      supabaseClient: {
        isSupabaseConfigured: () => true,
        signUpWithEmailAndPassword: async () => {
          throw Object.assign(new Error(upstream.message || 'upstream error'), upstream);
        },
      },
    });
    t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
    const response = await request(
      fixture,
      '/api/account/signup',
      { email: 'new@example.com', password: 'secure-password1' },
      'POST',
    );
    assert.equal(response.status, status);
    assert.equal(response.body.code, code);
    assert.match(response.body.error, message);
    assert.doesNotMatch(JSON.stringify(response.body), /private detail/);
  });
}

test('signup succeeds on a previously used machine while retaining its expired trial', async (t) => {
  const session = { user: { id: 'new-user', email: 'new@example.com' } };
  let started = false;
  const fixture = await createFixture({
    supabaseClient: {
      isSupabaseConfigured: () => true,
      signUpWithEmailAndPassword: async () => ({ session }),
      getCurrentSession: async () => session,
      invokeEdgeFunction: async () => ({ trial: { status: 'expired' }, expired: true }),
    },
    entitlementService: {
      startTrial: async () => {
        started = true;
        return { entitlement: { allowed: false, code: 'TRIAL_EXPIRED' } };
      },
      getEntitlement: async () => ({
        allowed: false,
        kind: 'trial',
        code: 'TRIAL_EXPIRED',
        expires_at: '2026-01-01T00:00:00.000Z',
      }),
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  const response = await request(
    fixture,
    '/api/account/signup',
    { email: 'new@example.com', password: 'secure-password1' },
    'POST',
  );
  assert.equal(response.status, 200);
  assert.equal(response.body.session.authenticated, true);
  assert.equal(started, true);
  assert.equal(response.body.entitlement.code, 'TRIAL_EXPIRED');
  assert.equal(response.body.entitlement.expires_at, '2026-01-01T00:00:00.000Z');
});

test('signup validates password requirements and resends confirmation to the supplied email', async (t) => {
  const calls = [];
  const fixture = await createFixture({
    supabaseClient: {
      isSupabaseConfigured: () => true,
      signUpWithEmailAndPassword: async () => assert.fail('invalid password must not reach Auth'),
      resendSignupConfirmation: async (email) => calls.push(email),
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));
  for (const password of ['abc1234', 'abcdefgh', '12345678', '!!!!!123']) {
    const result = await request(
      fixture,
      '/api/account/signup',
      { email: 'new@example.com', password },
      'POST',
    );
    assert.equal(result.status, 400);
    assert.equal(result.body.code, 'WEAK_PASSWORD');
    assert.match(result.body.error, /8 caracteres, com letras e números/);
  }
  const resend = await request(
    fixture,
    '/api/account/signup/resend',
    { email: ' new@example.com ' },
    'POST',
  );
  assert.equal(resend.status, 200);
  assert.deepEqual(calls, ['new@example.com']);
});

test('signup and recovery accept eight characters with letters and digits, with or without symbols', async (t) => {
  const calls = [];
  const fixture = await createFixture({
    supabaseClient: {
      isSupabaseConfigured: () => true,
      signUpWithEmailAndPassword: async (_email, password) => {
        calls.push(password);
        return { session: null };
      },
      updateUser: async ({ password }) => calls.push(password),
      signOutRecovery: async () => {},
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));

  for (const password of ['abc12345', 'Abc123!@']) {
    const signup = await request(
      fixture,
      '/api/account/signup',
      { email: 'new@example.com', password },
      'POST',
    );
    const reset = await request(
      fixture,
      '/api/account/reset-password/confirm',
      { password },
      'POST',
    );
    assert.equal(signup.status, 200);
    assert.equal(reset.status, 200);
  }
  assert.deepEqual(calls, ['abc12345', 'abc12345', 'Abc123!@', 'Abc123!@']);
});

test('password reset delegates to Supabase without revealing account existence', async (t) => {
  let resetEmail = null;
  const fixture = await createFixture({
    supabaseClient: {
      isSupabaseConfigured: () => true,
      async resetPasswordForEmail(email) {
        resetEmail = email;
      },
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));

  const response = await request(
    fixture,
    '/api/account/reset-password',
    { email: 'person@example.com' },
    'POST',
  );

  assert.equal(response.status, 200);
  assert.equal(resetEmail, 'person@example.com');
  assert.match(response.body.message, /se o e-mail estiver cadastrado/i);
});

test('password reset relays Supabase error details and status', async (t) => {
  const fixture = await createFixture({
    supabaseClient: {
      isSupabaseConfigured: () => true,
      async resetPasswordForEmail() {
        throw Object.assign(
          new Error('For security purposes, you can only request this after 60 seconds.'),
          { status: 429, code: 'over_email_send_rate_limit' },
        );
      },
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));

  const response = await request(
    fixture,
    '/api/account/reset-password',
    { email: 'person@example.com' },
    'POST',
  );

  assert.equal(response.status, 429);
  assert.equal(
    response.body.error,
    'For security purposes, you can only request this after 60 seconds.',
  );
  assert.equal(response.body.status, 429);
  assert.equal(response.body.code, 'over_email_send_rate_limit');
});

test('verify OTP endpoint validates recovery code', async (t) => {
  const verifiedTokens = [];
  const fixture = await createFixture({
    supabaseClient: {
      isSupabaseConfigured: () => true,
      async verifyOtp({ email, token }) {
        if (token === '000000') {
          throw Object.assign(new Error('Invalid OTP'), { status: 403 });
        }
        verifiedTokens.push(token);
        return { user: { id: 'user-id', email } };
      },
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));

  for (const code of ['123456', '0123456', '01234567']) {
    const validResponse = await request(
      fixture,
      '/api/account/reset-password/verify',
      { email: 'person@example.com', code },
      'POST',
    );
    assert.equal(validResponse.status, 200);
    assert.equal(validResponse.body.verified, true);
  }
  assert.deepEqual(verifiedTokens, ['123456', '0123456', '01234567']);

  const invalidResponse = await request(
    fixture,
    '/api/account/reset-password/verify',
    { email: 'person@example.com', code: '000000' },
    'POST',
  );

  assert.equal(invalidResponse.status, 401);
  assert.equal(invalidResponse.body.code, 'INVALID_CODE');
  assert.match(invalidResponse.body.error, /inválido ou expirado/i);
});

test('verify OTP rejects codes outside the 6-to-8-digit numeric range', async (t) => {
  const fixture = await createFixture({
    supabaseClient: {
      isSupabaseConfigured: () => true,
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));

  for (const code of ['12345', '123456789', '12345a', '１２３４５６', 12345678]) {
    const response = await request(
      fixture,
      '/api/account/reset-password/verify',
      { email: 'person@example.com', code },
      'POST',
    );
    assert.equal(response.status, 400);
    assert.match(response.body.error, /6 a 8 dígitos numéricos/);
  }
});

test('verify OTP distinguishes rate limiting and service failures from invalid codes', async (t) => {
  let status = 429;
  const fixture = await createFixture({
    supabaseClient: {
      isSupabaseConfigured: () => true,
      async verifyOtp() {
        throw Object.assign(new Error('upstream failure'), { status });
      },
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));

  const body = { email: 'person@example.com', code: '123456' };
  const limited = await request(fixture, '/api/account/reset-password/verify', body, 'POST');
  assert.equal(limited.status, 429);
  assert.equal(limited.body.code, 'PASSWORD_VERIFY_FAILED');
  status = 503;
  const unavailable = await request(fixture, '/api/account/reset-password/verify', body, 'POST');
  assert.equal(unavailable.status, 502);
  assert.equal(unavailable.body.code, 'PASSWORD_VERIFY_FAILED');
});

test('password confirm endpoint updates password and signs out', async (t) => {
  const calls = [];
  const fixture = await createFixture({
    supabaseClient: {
      isSupabaseConfigured: () => true,
      async updateUser({ password }) {
        calls.push({ action: 'updateUser', password });
        return { user: { id: 'user-id' } };
      },
      async signOutRecovery() {
        calls.push({ action: 'signOutRecovery' });
      },
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));

  const response = await request(
    fixture,
    '/api/account/reset-password/confirm',
    { password: 'NewPassword123' },
    'POST',
  );

  assert.equal(response.status, 200);
  assert.equal(response.body.updated, true);
  assert.match(response.body.message, /sucesso/i);
  assert.deepEqual(calls, [
    { action: 'updateUser', password: 'NewPassword123' },
    { action: 'signOutRecovery' },
  ]);
});

test('password confirm rejects passwords missing length, letters or digits', async (t) => {
  const fixture = await createFixture({
    supabaseClient: {
      isSupabaseConfigured: () => true,
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));

  for (const password of ['abc1234', 'abcdefgh', '12345678', '!!!!!123']) {
    const response = await request(
      fixture,
      '/api/account/reset-password/confirm',
      { password },
      'POST',
    );
    assert.equal(response.status, 400);
    assert.match(response.body.error, /8 caracteres, com letras e números/);
  }
});

test('update status route returns the injected release-check result', async (t) => {
  let checkOptions;
  const fixture = await createFixture({
    updateChecker: {
      async checkForUpdate(options) {
        checkOptions = options;
        return {
          currentVersion: '1.0.4',
          latestVersion: '1.0.5',
          updateAvailable: true,
          mandatory: true,
          releaseNotes: 'Correções.',
          downloadUrl: 'https://github.com/FaderDeck/releases/download/v1.0.5/app.dmg',
          releaseUrl: 'https://github.com/FaderDeck/releases/tag/v1.0.5',
        };
      },
    },
  });
  t.after(() => new Promise((resolve) => fixture.server.close(resolve)));

  const response = await request(fixture, '/api/app/update-status');
  assert.deepEqual(checkOptions, { force: true });

  assert.equal(response.status, 200);
  assert.deepEqual(response.body, {
    currentVersion: '1.0.4',
    latestVersion: '1.0.5',
    updateAvailable: true,
    mandatory: true,
    releaseNotes: 'Correções.',
    downloadUrl: 'https://github.com/FaderDeck/releases/download/v1.0.5/app.dmg',
    releaseUrl: 'https://github.com/FaderDeck/releases/tag/v1.0.5',
  });
});
