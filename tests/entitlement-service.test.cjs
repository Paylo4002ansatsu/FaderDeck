'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createHmac, generateKeyPairSync, sign } = require('node:crypto');
const {
  createEntitlementService: createService,
  generateDeviceHash,
  getDeviceHash,
} = require('../bridge/entitlement-service.cjs');
const { getSupabaseClient, isSupabaseConfigured } = require('../bridge/supabase-client.cjs');

const DAY_IN_MILLISECONDS = 24 * 60 * 60 * 1000;
const signingKeys = generateKeyPairSync('ed25519');

function createEntitlementService(options = {}) {
  let userId;
  const getSession = options.getSession;
  const validateLicense = options.validateLicense;
  return createService({
    ...options,
    verificationKey: signingKeys.publicKey,
    ...(getSession
      ? {
          getSession: async () => {
            const session = await getSession();
            userId = session?.user?.id;
            return session;
          },
        }
      : {}),
    ...(validateLicense
      ? {
          validateLicense: async (body) => {
            const result = await validateLicense(body);
            if (!result || typeof result !== 'object') return result;
            const payload = {
              ...result,
              issued_at: result.server_time,
              license_id: result.kind === 'license' && result.allowed ? 'test-license' : null,
              device_id: body.device_hash,
              user_id: userId,
              nonce: body.nonce,
            };
            const bytes = Buffer.from(JSON.stringify(payload));
            return {
              signed_entitlement: {
                payload: bytes.toString('base64url'),
                signature: sign(null, bytes, signingKeys.privateKey).toString('base64url'),
              },
            };
          },
        }
      : {}),
  });
}

function validEntitlement(overrides = {}) {
  const serverTime = '2026-11-26T12:00:00.000Z';
  return {
    allowed: true,
    kind: 'trial',
    expires_at: new Date(Date.parse(serverTime) + 7 * DAY_IN_MILLISECONDS).toISOString(),
    server_time: serverTime,
    offline_grace_until: new Date(Date.parse(serverTime) + DAY_IN_MILLISECONDS).toISOString(),
    plan_code: 'solo_30',
    ...overrides,
  };
}

test('denies access when there is no authenticated session', async () => {
  let validationCalls = 0;
  const service = createEntitlementService({
    getSession: async () => null,
    validateLicense: async () => {
      validationCalls += 1;
      return validEntitlement();
    },
    getDeviceHash: () => 'device-hash',
  });

  const entitlement = await service.getEntitlement();

  assert.equal(entitlement.allowed, false);
  assert.equal(validationCalls, 0);
});

test('online-only entitlement denies missing sessions without using cached access', async () => {
  let validationCalls = 0;
  const service = createEntitlementService({
    getSession: async () => null,
    validateLicense: async () => {
      validationCalls += 1;
      return validEntitlement();
    },
  });
  const entitlement = await service.getEntitlement({ onlineOnly: true });
  assert.equal(entitlement.allowed, false);
  assert.equal(validationCalls, 0);
});

test('online-only entitlement preserves APP_OUTDATED and fails closed', async () => {
  const service = createEntitlementService({
    getSession: async () => ({ access_token: 'token', user: { id: 'user' } }),
    validateLicense: async () => {
      const error = new Error('Atualize agora.');
      error.status = 426;
      error.code = 'APP_OUTDATED';
      error.minVersion = '2.0.0';
      throw error;
    },
    getDeviceHash: () => 'stable-device-hash',
  });
  const entitlement = await service.getEntitlement({ onlineOnly: true });
  assert.equal(entitlement.allowed, false);
  assert.equal(entitlement.code, 'APP_OUTDATED');
  assert.equal(entitlement.min_version, '2.0.0');
});

test('accepts a valid server entitlement and sends the local device hash', async () => {
  let requestBody;
  const service = createEntitlementService({
    getSession: async () => ({
      access_token: 'test-token',
      user: { id: 'test-user' },
    }),
    validateLicense: async (body) => {
      requestBody = body;
      return validEntitlement({ kind: 'license' });
    },
    getDeviceHash: () => 'stable-device-hash',
    getMachineName: () => 'Test computer',
    monotonicNow: () => 1000,
  });

  const entitlement = await service.getEntitlement();

  assert.equal(entitlement.allowed, true);
  assert.equal(entitlement.kind, 'license');
  assert.equal(requestBody.device_hash, 'stable-device-hash');
  assert.equal(requestBody.device_label, 'Test computer');
  assert.equal(requestBody.offline_grace_hours, 168);
});

test('transfer uses the current machine, explicit confirmation and no offline fallback', async () => {
  const requests = [];
  const service = createEntitlementService({
    getSession: async () => ({ access_token: 'token', user: { id: 'user' } }),
    validateLicense: async (body) => {
      requests.push(body);
      if (body.replace_machine_id) {
        const error = new Error('offline');
        error.code = 'ECONNREFUSED';
        throw error;
      }
      return validEntitlement({ kind: 'license' });
    },
    getDeviceHash: () => 'b'.repeat(64),
    getMachineName: () => 'New computer',
  });
  assert.equal((await service.getEntitlement()).allowed, true);
  assert.equal((await service.transferDevice('a'.repeat(64))).allowed, false);
  assert.equal(requests[1].device_hash, 'b'.repeat(64));
  assert.equal(requests[1].replace_machine_id, 'a'.repeat(64));
  assert.equal(requests[1].confirm_transfer, true);
});

test('allows offline use within the grace window and denies it after the window', async () => {
  let connected = true;
  let monotonicTime = 5000;
  const service = createEntitlementService({
    getSession: async () => ({
      access_token: 'test-token',
      user: { id: 'test-user' },
    }),
    validateLicense: async () => {
      if (!connected) {
        const error = new Error('network unavailable');
        error.name = 'FunctionsFetchError';
        throw error;
      }
      return validEntitlement();
    },
    getDeviceHash: () => 'stable-device-hash',
    monotonicNow: () => monotonicTime,
  });

  assert.equal((await service.getEntitlement()).allowed, true);

  connected = false;
  monotonicTime += DAY_IN_MILLISECONDS - 1000;
  assert.equal((await service.getEntitlement()).allowed, true);

  monotonicTime += 2000;
  assert.equal((await service.getEntitlement()).allowed, false);
});

test('does not use offline grace when the server rejects validation', async () => {
  let serverRejects = false;
  const service = createEntitlementService({
    getSession: async () => ({
      access_token: 'test-token',
      user: { id: 'test-user' },
    }),
    validateLicense: async () => {
      if (serverRejects) {
        const error = new Error('function returned an HTTP error');
        error.name = 'FunctionsHttpError';
        throw error;
      }
      return validEntitlement();
    },
    getDeviceHash: () => 'stable-device-hash',
    monotonicNow: () => 1000,
  });

  assert.equal((await service.getEntitlement()).allowed, true);
  serverRejects = true;
  assert.equal((await service.getEntitlement()).allowed, false);
  assert.equal((await service.getCachedEntitlement()).allowed, false);
});

test('reports unsigned, unverifiable and HTTP failures without logging credentials', async (t) => {
  const entries = [];
  t.mock.method(console, 'error', (...args) => entries.push(args.join(' ')));
  const secret = 'sensitive-test-token';
  const options = {
    getSession: async () => ({ access_token: secret, user: { id: 'user' } }),
    getDeviceHash: () => 'a'.repeat(64),
  };
  const unsigned = createService({
    ...options,
    validateLicense: async () => ({ ...validEntitlement(), token: secret }),
  });
  assert.equal((await unsigned.getEntitlement()).reason, 'invalid_server_response');
  assert.match(entries.at(-1), /sem assinatura.*deploy/);

  const invalid = createService({
    ...options,
    validateLicense: async () => ({
      signed_entitlement: { payload: 'e30', signature: 'a'.repeat(86) },
    }),
  });
  assert.equal((await invalid.getEntitlement()).reason, 'invalid_server_response');
  assert.match(entries.at(-1), /assinada.*inválida.*chave privada/);

  const failed = createService({
    ...options,
    validateLicense: async () => {
      const error = new Error(secret);
      error.context = { status: 500, body: secret };
      throw error;
    },
  });
  assert.equal((await failed.getEntitlement()).reason, 'server_validation_failed');
  assert.match(entries.join(' '), /HTTP 500/);
  assert.doesNotMatch(entries.join(' '), new RegExp(secret));
});

test('preserves a device limit response for the account interface', async () => {
  const devices = [{ machineId: 'a'.repeat(64), name: 'Computador', last_seen_at: null }];
  const service = createEntitlementService({
    getSession: async () => ({ access_token: 'token', user: { id: 'user' } }),
    validateLicense: async () =>
      validEntitlement({
        allowed: false,
        kind: 'license',
        offline_grace_until: null,
        code: 'DEVICE_LIMIT_REACHED',
        message: 'Limite de dispositivos atingido.',
        plan_code: 'solo_30',
        max_devices: 1,
        devices,
      }),
    getDeviceHash: () => 'stable-device-hash',
    monotonicNow: () => 1000,
  });
  const entitlement = await service.getEntitlement();
  assert.equal(entitlement.code, 'DEVICE_LIMIT_REACHED');
  assert.equal(entitlement.plan_code, 'solo_30');
  assert.deepEqual(entitlement.devices, devices);
  assert.equal((await service.getCachedEntitlement()).allowed, false);
});

test('accepts a 72-hour grace period and expires it at the exact limit', async () => {
  let connected = true;
  let monotonicTime = 5000;
  const service = createEntitlementService({
    getSession: async () => ({ access_token: 'token', user: { id: 'user' } }),
    validateLicense: async () => {
      if (!connected) {
        const error = new Error('network unavailable');
        error.name = 'FunctionsFetchError';
        throw error;
      }
      const entitlement = validEntitlement({ kind: 'license' });
      entitlement.offline_grace_until = new Date(
        Date.parse(entitlement.server_time) + 3 * DAY_IN_MILLISECONDS,
      ).toISOString();
      return entitlement;
    },
    getDeviceHash: () => 'stable-device-hash',
    monotonicNow: () => monotonicTime,
  });

  assert.equal((await service.getEntitlement()).allowed, true);
  connected = false;
  monotonicTime += 3 * DAY_IN_MILLISECONDS - 1;
  assert.equal((await service.getEntitlement()).allowed, true);
  monotonicTime += 1;
  assert.equal((await service.getEntitlement()).allowed, false);
});

test('rejects a license grace period longer than 7 days', async () => {
  const entitlement = validEntitlement({ kind: 'license' });
  entitlement.offline_grace_until = new Date(
    Date.parse(entitlement.server_time) + 7 * DAY_IN_MILLISECONDS + 1,
  ).toISOString();
  const service = createEntitlementService({
    getSession: async () => ({ access_token: 'token', user: { id: 'user' } }),
    validateLicense: async () => entitlement,
    getDeviceHash: () => 'stable-device-hash',
    monotonicNow: () => 1000,
  });
  assert.equal((await service.getEntitlement()).allowed, false);
});

test('does not restore access if validation finishes after the cache is cleared', async () => {
  let finishValidation;
  const pending = new Promise((resolve) => {
    finishValidation = resolve;
  });
  const service = createEntitlementService({
    getSession: async () => ({ access_token: 'token', user: { id: 'user' } }),
    validateLicense: () => pending,
    getDeviceHash: () => 'stable-device-hash',
    monotonicNow: () => 1000,
  });
  const validation = service.getEntitlement();
  await Promise.resolve();
  service.clearCache();
  finishValidation(validEntitlement());
  assert.equal((await validation).allowed, false);
  assert.equal((await service.getCachedEntitlement()).allowed, false);
});

test('simultaneous validations do not incorrectly deny an active paid license', async () => {
  let finishValidation;
  const gate = new Promise((resolve) => {
    finishValidation = resolve;
  });
  let calls = 0;
  const service = createEntitlementService({
    getSession: async () => ({ access_token: 'token', user: { id: 'user' } }),
    validateLicense: async () => {
      calls += 1;
      if (calls === 1) await gate;
      return validEntitlement({ kind: 'license', expires_at: null });
    },
    getDeviceHash: () => 'stable-device-hash',
    monotonicNow: () => 1000,
  });
  const first = service.getEntitlement();
  const second = service.getEntitlement();
  finishValidation();
  assert.equal((await first).allowed, true);
  assert.equal((await second).allowed, true);
  assert.equal(calls, 2);
});

test('denies offline use after the entitlement expires even if grace remains', async () => {
  let connected = true;
  let monotonicTime = 5000;
  const service = createEntitlementService({
    getSession: async () => ({
      access_token: 'test-token',
      user: { id: 'test-user' },
    }),
    validateLicense: async () => {
      if (!connected) {
        const error = new Error('network unavailable');
        error.name = 'FunctionsFetchError';
        throw error;
      }
      const base = validEntitlement({ kind: 'license' });
      return {
        ...base,
        expires_at: new Date(Date.parse(base.server_time) + 12 * 60 * 60 * 1000).toISOString(),
      };
    },
    getDeviceHash: () => 'stable-device-hash',
    monotonicNow: () => monotonicTime,
  });

  assert.equal((await service.getEntitlement()).allowed, true);
  connected = false;
  monotonicTime += 13 * 60 * 60 * 1000;
  assert.equal((await service.getEntitlement()).allowed, false);
});

test('restores offline access after a restart and revokes it on server denial', async () => {
  const saved = new Map();
  const storage = {
    getItem: async (key) => saved.get(key) ?? null,
    setItem: async (key, value) => saved.set(key, value),
    removeItem: async (key) => saved.delete(key),
  };
  let wallTime = 1000000;
  let offline = false;
  let revoked = false;
  const options = {
    storage,
    wallNow: () => wallTime,
    monotonicNow: () => 1000,
    getSession: async () => {
      if (offline) {
        const error = new Error('offline');
        error.name = 'AuthRetryableFetchError';
        throw error;
      }
      return { access_token: 'token', user: { id: 'user', email: 'user@example.com' } };
    },
    validateLicense: async () =>
      validEntitlement(
        revoked
          ? { allowed: false, kind: 'license', offline_grace_until: null }
          : { kind: 'license', expires_at: null },
      ),
    getDeviceHash: () => 'a'.repeat(64),
    getMachineName: () => 'Computer',
  };
  const first = createEntitlementService(options);
  assert.equal((await first.getEntitlement()).allowed, true);
  offline = true;
  wallTime += 60 * 60 * 1000;
  const restarted = createEntitlementService(options);
  assert.equal((await restarted.getEntitlement()).allowed, true);
  assert.equal(restarted.getOfflineSession().user.id, 'user');
  offline = false;
  revoked = true;
  assert.equal((await restarted.getEntitlement()).allowed, false);
  assert.equal(saved.size, 0);
  offline = true;
  assert.equal((await createEntitlementService(options).getEntitlement()).allowed, false);
});

test('offline cache rejects a different computer, clock rollback and expired grace', async () => {
  const saved = new Map();
  const storage = {
    getItem: async (key) => saved.get(key) ?? null,
    setItem: async (key, value) => saved.set(key, value),
    removeItem: async (key) => saved.delete(key),
  };
  let wallTime = 1000000;
  let offline = false;
  let machine = 'a'.repeat(64);
  const options = {
    storage,
    wallNow: () => wallTime,
    monotonicNow: () => 1000,
    getSession: async () => {
      if (offline) {
        const error = new Error('offline');
        error.name = 'AuthRetryableFetchError';
        throw error;
      }
      return { access_token: 'token', user: { id: 'user' } };
    },
    validateLicense: async () => validEntitlement({ kind: 'license', expires_at: null }),
    getDeviceHash: () => machine,
    getMachineName: () => 'Computer',
  };
  assert.equal((await createEntitlementService(options).getEntitlement()).allowed, true);
  offline = true;
  machine = 'b'.repeat(64);
  assert.equal((await createEntitlementService(options).getEntitlement()).allowed, false);
  machine = 'a'.repeat(64);
  wallTime -= 60001;
  assert.equal((await createEntitlementService(options).getEntitlement()).allowed, false);
  wallTime += DAY_IN_MILLISECONDS + 60002;
  assert.equal((await createEntitlementService(options).getEntitlement()).allowed, false);
});

test('a different account cannot inherit an offline entitlement', async () => {
  const saved = new Map();
  const storage = {
    getItem: async (key) => saved.get(key) ?? null,
    setItem: async (key, value) => saved.set(key, value),
    removeItem: async (key) => saved.delete(key),
  };
  let userId = 'first-user';
  let offline = false;
  const service = createEntitlementService({
    storage,
    wallNow: () => 1000000,
    monotonicNow: () => 1000,
    getSession: async () => ({ access_token: 'token', user: { id: userId } }),
    validateLicense: async () => {
      if (offline) {
        const error = new Error('offline');
        error.name = 'FunctionsFetchError';
        throw error;
      }
      return validEntitlement();
    },
    getDeviceHash: () => 'a'.repeat(64),
    getMachineName: () => 'Computer',
  });
  assert.equal((await service.getEntitlement()).allowed, true);
  userId = 'second-user';
  offline = true;
  assert.equal((await service.getEntitlement()).allowed, false);
  assert.equal(service.getOfflineSession(), null);
  assert.equal(saved.size, 0);
});

test('a persisted snapshot cannot restore access without its matching saved session', async () => {
  const saved = new Map();
  const storage = {
    getItem: async (key) => saved.get(key) ?? null,
    setItem: async (key, value) => saved.set(key, value),
    removeItem: async (key) => saved.delete(key),
  };
  let offline = false;
  let savedSession = { user: { id: 'user' } };
  const options = {
    storage,
    wallNow: () => 1000000,
    monotonicNow: () => 1000,
    getDeviceHash: () => 'a'.repeat(64),
    getSavedSession: async () => savedSession,
    getSession: async () => {
      if (offline) throw Object.assign(new Error('offline'), { name: 'AuthRetryableFetchError' });
      return { access_token: 'token', user: { id: 'user' } };
    },
    validateLicense: async () => validEntitlement({ kind: 'license', expires_at: null }),
  };
  assert.equal((await createEntitlementService(options).getEntitlement()).allowed, true);
  offline = true;
  savedSession = null;
  assert.equal((await createEntitlementService(options).getEntitlement()).allowed, false);
  savedSession = { user: { id: 'other-user' } };
  assert.equal((await createEntitlementService(options).getEntitlement()).allowed, false);
});

test('rejects a tampered offline snapshot', async () => {
  const saved = new Map();
  const storage = {
    getItem: async (key) => saved.get(key) ?? null,
    setItem: async (key, value) => saved.set(key, value),
    removeItem: async (key) => saved.delete(key),
  };
  let offline = false;
  const options = {
    storage,
    wallNow: () => 1000000,
    monotonicNow: () => 1000,
    getDeviceHash: () => 'a'.repeat(64),
    getSession: async () => {
      if (offline) throw Object.assign(new Error('offline'), { name: 'AuthRetryableFetchError' });
      return { access_token: 'token', user: { id: 'user' } };
    },
    validateLicense: async () => validEntitlement({ kind: 'license', expires_at: null }),
  };
  assert.equal((await createEntitlementService(options).getEntitlement()).allowed, true);
  const cacheKey = 'faderdeck-offline-entitlement-v2';
  const original = saved.get(cacheKey);
  const keyName = 'faderdeck-offline-signing-key-v1';
  const key = saved.get(keyName);
  const forged = JSON.parse(original);
  const payload = JSON.parse(Buffer.from(forged.serverProof.payload, 'base64url'));
  payload.offline_grace_until = '2099-01-01T00:00:00.000Z';
  forged.serverProof.payload = Buffer.from(JSON.stringify(payload)).toString('base64url');
  delete forged.signature;
  forged.signature = createHmac('sha256', Buffer.from(key, 'hex'))
    .update(JSON.stringify(forged))
    .digest('hex');
  saved.set(cacheKey, JSON.stringify(forged));
  offline = true;
  assert.equal((await createEntitlementService(options).getEntitlement()).allowed, false);
  saved.set(cacheKey, original);
  saved.set(keyName, key);
  const signed = JSON.parse(saved.get(cacheKey));
  assert.match(signed.signature, /^[0-9a-f]{64}$/);
  signed.email = 'altered@example.invalid';
  saved.set(cacheKey, JSON.stringify(signed));
  assert.equal((await createEntitlementService(options).getEntitlement()).allowed, false);
  assert.equal(saved.size, 0);
});

test('caps a verified legacy cache at seven days without invalidating the offline session', async () => {
  const saved = new Map();
  const storage = {
    getItem: async (key) => saved.get(key) ?? null,
    setItem: async (key, value) => saved.set(key, value),
    removeItem: async (key) => saved.delete(key),
  };
  let now = Date.parse('2026-11-26T12:00:00.000Z');
  let offline = false;
  const options = {
    storage,
    wallNow: () => now,
    monotonicNow: () => 1000,
    getDeviceHash: () => 'a'.repeat(64),
    getSession: async () => {
      if (offline) throw Object.assign(new Error('offline'), { name: 'AuthRetryableFetchError' });
      return { access_token: 'token', user: { id: 'user' } };
    },
    validateLicense: async () => validEntitlement({ kind: 'license', expires_at: null }),
  };
  assert.equal((await createEntitlementService(options).getEntitlement()).allowed, true);
  const cacheKey = 'faderdeck-offline-entitlement-v2';
  const legacy = JSON.parse(saved.get(cacheKey));
  delete legacy.signature;
  delete legacy.serverProof;
  legacy.entitlement.offline_grace_until = new Date(now + 15 * DAY_IN_MILLISECONDS).toISOString();
  legacy.sessionValidUntil = legacy.entitlement.offline_grace_until;
  const key = Buffer.from(saved.get('faderdeck-offline-signing-key-v1'), 'hex');
  legacy.signature = createHmac('sha256', key).update(JSON.stringify(legacy)).digest('hex');
  saved.set(cacheKey, JSON.stringify(legacy));
  offline = true;
  now += 7 * DAY_IN_MILLISECONDS - 1;
  const service = createEntitlementService(options);
  assert.equal((await service.getEntitlement()).allowed, true);
  assert.equal(service.getOfflineSession().user.id, 'user');
  now += 1;
  assert.equal((await createEntitlementService(options).getEntitlement()).allowed, false);
});

test('persisted offline grace expires at 72 hours after restart', async () => {
  const saved = new Map();
  const storage = {
    getItem: async (key) => saved.get(key) ?? null,
    setItem: async (key, value) => saved.set(key, value),
    removeItem: async (key) => saved.delete(key),
  };
  let wallTime = 1000000;
  let offline = false;
  const options = {
    storage,
    wallNow: () => wallTime,
    monotonicNow: () => 1000,
    getSession: async () => {
      if (offline) {
        const error = new Error('offline');
        error.name = 'AuthRetryableFetchError';
        throw error;
      }
      return { access_token: 'token', user: { id: 'user' } };
    },
    validateLicense: async () =>
      validEntitlement({
        kind: 'license',
        expires_at: null,
        offline_grace_until: '2026-11-29T12:00:00.000Z',
      }),
    getDeviceHash: () => 'a'.repeat(64),
    getMachineName: () => 'Computer',
  };
  assert.equal((await createEntitlementService(options).getEntitlement()).allowed, true);
  offline = true;
  wallTime += 3 * DAY_IN_MILLISECONDS - 1;
  assert.equal((await createEntitlementService(options).getEntitlement()).allowed, true);
  wallTime += 1;
  assert.equal((await createEntitlementService(options).getEntitlement()).allowed, false);
});

for (const plan of ['solo_30', 'multi_50']) {
  test(`${plan} remains available offline for 7 days, but not at the deadline`, async () => {
    let now = Date.parse('2026-11-26T12:00:00.000Z');
    let offline = false;
    const saved = new Map();
    const storage = {
      getItem: async (key) => saved.get(key) ?? null,
      setItem: async (key, value) => saved.set(key, value),
      removeItem: async (key) => saved.delete(key),
    };
    const options = {
      storage,
      wallNow: () => now,
      monotonicNow: () => 1000,
      getDeviceHash: () => 'a'.repeat(64),
      getMachineName: () => 'Computer',
      getSession: async () => {
        if (offline) throw Object.assign(new Error('offline'), { name: 'AuthRetryableFetchError' });
        return { access_token: 'token', user: { id: 'user', email: 'user@example.invalid' } };
      },
      validateLicense: async () =>
        validEntitlement({
          kind: 'license',
          plan_code: plan,
          expires_at: null,
          offline_grace_until: new Date(now + 7 * DAY_IN_MILLISECONDS).toISOString(),
        }),
    };
    assert.equal((await createEntitlementService(options).getEntitlement()).allowed, true);
    const snapshot = JSON.parse(saved.get('faderdeck-offline-entitlement-v2'));
    assert.equal(snapshot.licenseStatus, plan === 'solo_30' ? 'solo' : 'multi');
    assert.equal(snapshot.machineId, 'a'.repeat(64));
    assert.equal(Date.parse(snapshot.sessionValidUntil) - now, 7 * DAY_IN_MILLISECONDS);
    offline = true;
    now += 7 * DAY_IN_MILLISECONDS - 1;
    assert.equal((await createEntitlementService(options).getEntitlement()).allowed, true);
    now += 1;
    const denied = await createEntitlementService(options).getEntitlement();
    assert.equal(denied.allowed, false);
  });
}

test('trial permits at most 24 hours offline and never beyond trial expiry', async () => {
  const start = Date.parse('2026-11-26T12:00:00.000Z');
  let now = start;
  let offline = false;
  const saved = new Map();
  const storage = {
    getItem: async (key) => saved.get(key) ?? null,
    setItem: async (key, value) => saved.set(key, value),
    removeItem: async (key) => saved.delete(key),
  };
  const options = {
    storage,
    wallNow: () => now,
    monotonicNow: () => 1000,
    getDeviceHash: () => 'a'.repeat(64),
    getMachineName: () => 'Computer',
    getSession: async () => {
      if (offline) throw Object.assign(new Error('offline'), { name: 'AuthRetryableFetchError' });
      return { access_token: 'token', user: { id: 'user' } };
    },
    validateLicense: async () =>
      validEntitlement({
        server_time: new Date(now).toISOString(),
        expires_at: new Date(start + 7 * DAY_IN_MILLISECONDS).toISOString(),
        offline_grace_until: new Date(now + DAY_IN_MILLISECONDS).toISOString(),
      }),
  };
  assert.equal((await createEntitlementService(options).getEntitlement()).allowed, true);
  const initialSnapshot = JSON.parse(saved.get('faderdeck-offline-entitlement-v2'));
  assert.equal(initialSnapshot.licenseStatus, 'trial');
  assert.equal(Date.parse(initialSnapshot.trialExpiresAt), start + 7 * DAY_IN_MILLISECONDS);
  assert.equal(Date.parse(initialSnapshot.sessionValidUntil) - now, DAY_IN_MILLISECONDS);
  offline = true;
  now += DAY_IN_MILLISECONDS - 1;
  assert.equal((await createEntitlementService(options).getEntitlement()).allowed, true);
  now += 1;
  assert.equal((await createEntitlementService(options).getEntitlement()).allowed, false);

  offline = false;
  now = start + 6.5 * DAY_IN_MILLISECONDS;
  assert.equal((await createEntitlementService(options).getEntitlement()).allowed, true);
  offline = true;
  now = start + 7 * DAY_IN_MILLISECONDS - 1;
  assert.equal((await createEntitlementService(options).getEntitlement()).allowed, true);
  now += 1;
  const expired = await createEntitlementService(options).getEntitlement();
  assert.equal(expired.allowed, false);
  assert.equal(expired.code, 'TRIAL_EXPIRED');
  assert.equal(JSON.parse(saved.get('faderdeck-offline-entitlement-v2')).licenseStatus, 'expired');
  assert.equal((await createEntitlementService(options).getEntitlement()).code, 'TRIAL_EXPIRED');
});

test('a confirmed license replaces an expired trial in memory and secure storage', async () => {
  let now = Date.parse('2026-12-01T12:00:00.000Z');
  let offline = false;
  let userId = 'trial-user';
  const saved = new Map();
  const storage = {
    getItem: async (key) => saved.get(key) ?? null,
    setItem: async (key, value) => saved.set(key, value),
    removeItem: async (key) => saved.delete(key),
  };
  let entitlement = validEntitlement({
    kind: 'trial',
    server_time: new Date(now).toISOString(),
    expires_at: new Date(now + 1000).toISOString(),
    offline_grace_until: new Date(now + DAY_IN_MILLISECONDS).toISOString(),
  });
  const options = {
    storage,
    wallNow: () => now,
    monotonicNow: () => 1000,
    getDeviceHash: () => 'a'.repeat(64),
    getSession: async () => ({ access_token: 'token', user: { id: userId } }),
    validateLicense: async () => {
      if (offline) throw Object.assign(new Error('offline'), { name: 'FunctionsFetchError' });
      return entitlement;
    },
  };
  const service = createEntitlementService(options);
  assert.equal((await service.getEntitlement()).allowed, true);
  now += 2000;
  offline = true;
  assert.equal((await service.getEntitlement()).code, 'TRIAL_EXPIRED');
  assert.equal(JSON.parse(saved.get('faderdeck-offline-entitlement-v2')).licenseStatus, 'expired');

  offline = false;
  userId = 'paid-user';
  entitlement = validEntitlement({
    kind: 'license',
    plan_code: 'solo_30',
    server_time: new Date(now).toISOString(),
    expires_at: null,
    offline_grace_until: new Date(now + DAY_IN_MILLISECONDS).toISOString(),
  });
  assert.equal((await service.getEntitlement()).allowed, true);
  assert.equal((await service.getCachedEntitlement()).kind, 'license');
  const snapshot = JSON.parse(saved.get('faderdeck-offline-entitlement-v2'));
  assert.equal(snapshot.userId, 'paid-user');
  assert.equal(snapshot.licenseStatus, 'solo');
  assert.equal(snapshot.trialExpiresAt, null);
  assert.equal(snapshot.entitlement.kind, 'license');
  assert.equal(snapshot.entitlement.code, undefined);
  const restarted = createEntitlementService({
    ...options,
    getSession: async () => {
      throw Object.assign(new Error('offline'), { name: 'AuthRetryableFetchError' });
    },
  });
  assert.equal((await restarted.getEntitlement()).kind, 'license');
});

test('offline clock rollback beyond one minute invalidates the persisted cache', async () => {
  let now = Date.parse('2026-11-26T12:00:00.000Z');
  let offline = false;
  const saved = new Map();
  const storage = {
    getItem: async (key) => saved.get(key) ?? null,
    setItem: async (key, value) => saved.set(key, value),
    removeItem: async (key) => saved.delete(key),
  };
  const options = {
    storage,
    wallNow: () => now,
    monotonicNow: () => 1000,
    getDeviceHash: () => 'a'.repeat(64),
    getMachineName: () => 'Computer',
    getSession: async () => {
      if (offline) throw Object.assign(new Error('offline'), { name: 'AuthRetryableFetchError' });
      return { access_token: 'token', user: { id: 'user' } };
    },
    validateLicense: async () =>
      validEntitlement({
        kind: 'license',
        expires_at: null,
        offline_grace_until: new Date(now + 7 * DAY_IN_MILLISECONDS).toISOString(),
      }),
  };
  assert.equal((await createEntitlementService(options).getEntitlement()).allowed, true);
  offline = true;
  now += DAY_IN_MILLISECONDS;
  assert.equal((await createEntitlementService(options).getEntitlement()).allowed, true);
  now -= 60000;
  assert.equal((await createEntitlementService(options).getEntitlement()).allowed, true);
  now -= 1;
  const result = await createEntitlementService(options).getEntitlement();
  assert.equal(result.allowed, false);
  assert.equal(result.reason, 'offline_clock_invalid');
  assert.equal(saved.size, 0);
});

test('refreshes the saved session on startup and honors the remember choice', async () => {
  const saved = new Map();
  let refreshes = 0;
  const session = { access_token: 'token', user: { id: 'user' } };
  const service = createEntitlementService({
    storage: {
      getItem: async (key) => saved.get(key) ?? null,
      setItem: async (key, value) => saved.set(key, value),
      removeItem: async (key) => saved.delete(key),
    },
    shouldPersistSession: () => false,
    getSession: async () => session,
    refreshSession: async () => {
      refreshes += 1;
      return session;
    },
    validateLicense: async () => validEntitlement(),
    getDeviceHash: () => 'a'.repeat(64),
    monotonicNow: () => 1000,
  });
  assert.equal((await service.getEntitlement()).allowed, true);
  assert.equal((await service.getEntitlement()).allowed, true);
  assert.equal(refreshes, 1);
  assert.equal(saved.size, 0);
});

test('trial and explicit reactivation use the local device identity', async () => {
  const requests = [];
  const service = createEntitlementService({
    getSession: async () => ({ access_token: 'token', user: { id: 'user' } }),
    startTrial: async (body) => requests.push(body),
    validateLicense: async (body) => {
      requests.push(body);
      return validEntitlement();
    },
    getDeviceHash: () => 'a'.repeat(64),
    getMachineName: () => 'Computer',
    monotonicNow: () => 1000,
  });
  await service.startTrial();
  await service.reactivateDevice();
  assert.equal(requests[0].device_hash, 'a'.repeat(64));
  assert.equal(requests[1].device_hash, 'a'.repeat(64));
  assert.equal(requests[1].reactivate, true);
});

test('device hash is stable for the same operating system identifier', () => {
  const identifierProvider = () => 'stable-machine-id';
  const firstHash = getDeviceHash({ platform: 'linux', identifierProvider });
  const secondHash = getDeviceHash({ platform: 'linux', identifierProvider });

  assert.equal(firstHash, secondHash);
  assert.match(firstHash, /^[a-f0-9]{64}$/);
  assert.notEqual(
    firstHash,
    generateDeviceHash({ platform: 'linux', machineIdentifier: 'different-machine-id' }),
  );
});

test('uses the fallback identifier when the operating system identifier fails', () => {
  const hash = getDeviceHash({
    platform: 'linux',
    identifierProvider: () => {
      throw new Error('unavailable');
    },
    fallbackProvider: () => 'stable-fallback',
  });
  assert.equal(
    hash,
    generateDeviceHash({ platform: 'linux', machineIdentifier: 'stable-fallback' }),
  );
});

test('Supabase client stays uninitialized when local credentials are absent', () => {
  const originalUrl = process.env.SUPABASE_URL;
  const originalKey = process.env.SUPABASE_PUBLISHABLE_KEY;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_PUBLISHABLE_KEY;

  try {
    assert.equal(isSupabaseConfigured({}), false);
    if (!fs.existsSync(path.join(__dirname, '../bridge/runtime-config.generated.cjs'))) {
      assert.equal(isSupabaseConfigured(), false);
      assert.equal(getSupabaseClient(), null);
    }
    assert.equal(
      isSupabaseConfigured({
        SUPABASE_URL: 'https://project.example',
        SUPABASE_PUBLISHABLE_KEY: 'publishable-key',
      }),
      true,
    );
  } finally {
    if (originalUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = originalUrl;
    if (originalKey === undefined) delete process.env.SUPABASE_PUBLISHABLE_KEY;
    else process.env.SUPABASE_PUBLISHABLE_KEY = originalKey;
  }
});
