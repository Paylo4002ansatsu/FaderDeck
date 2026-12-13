'use strict';

const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');
const test = require('node:test');
const { verifyEntitlement } = require('../bridge/entitlement-signature.cjs');

test('server signatures bind all entitlement fields, device, user and request nonce', async () => {
  const { signEntitlement } =
    await import('../supabase/functions/_shared/entitlement-signature.mjs');
  const keys = generateKeyPairSync('ed25519');
  const privateKey = keys.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
  const payload = {
    allowed: true,
    kind: 'license',
    server_time: '2026-11-26T12:00:00.000Z',
    issued_at: '2026-11-26T12:00:00.000Z',
    offline_grace_until: '2026-12-03T12:00:00.000Z',
    license_id: 'license',
    device_id: 'device',
    user_id: 'user',
    nonce: 'a'.repeat(32),
  };
  const envelope = await signEntitlement(payload, privateKey);
  const options = { key: keys.publicKey, deviceId: 'device', userId: 'user', nonce: payload.nonce };
  assert.deepEqual(verifyEntitlement(envelope, options), payload);
  assert.equal(verifyEntitlement(envelope, { ...options, nonce: 'b'.repeat(32) }), null);
  assert.equal(verifyEntitlement(envelope, { ...options, deviceId: 'other' }), null);
  assert.equal(verifyEntitlement(envelope, { ...options, userId: 'other' }), null);
  const altered = { ...payload, offline_grace_until: '2026-12-20T12:00:00.000Z' };
  assert.equal(
    verifyEntitlement(
      { ...envelope, payload: Buffer.from(JSON.stringify(altered)).toString('base64url') },
      options,
    ),
    null,
  );
  await assert.rejects(signEntitlement(payload, ''), /PRIVATE_KEY/);
});
