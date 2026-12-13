'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createPairedDevices } = require('../bridge/paired-devices.cjs');

function proof(secret, value) {
  const key = crypto.createHash('sha256').update(secret).digest();
  return crypto.createHmac('sha256', key).update(value).digest('hex');
}

test('paired devices prove bridge identity, survive restart, and reject replay and revocation', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'faderdeck-paired-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'devices.json');
  const id = 'a4d24780-9c52-41f2-b20f-223456789abc';
  const origin = 'http://192.168.1.4:8788';
  let time = 0;
  const devices = createPairedDevices(file, { now: () => time });
  const secret = devices.register(id, origin);
  assert.equal(fs.readFileSync(file, 'utf8').includes(secret), false);
  const restored = createPairedDevices(file, { now: () => time });
  const clientNonce = 'a'.repeat(32);
  assert.equal(restored.challenge(id, 'http://192.168.1.5:8788', clientNonce), null);
  const challenge = restored.challenge(id, origin, clientNonce);
  assert.equal(challenge.proof, proof(secret, `bridge:${id}:${clientNonce}:${challenge.nonce}`));
  const auth = proof(secret, `auth:${id}:${challenge.nonce}`);
  assert.equal(restored.verify(id, origin, challenge.nonce, auth, 'ws'), false);
  assert.equal(restored.verify(id, origin, challenge.nonce, auth, 'auth'), true);
  assert.equal(restored.verify(id, origin, challenge.nonce, auth, 'auth'), false);
  const wsNonce = restored.issue(id, origin, 'ws');
  const wsProof = proof(secret, `ws:${id}:${wsNonce}`);
  assert.equal(restored.verify(id, origin, wsNonce, wsProof, 'ws'), true);
  const expired = restored.issue(id, origin, 'ws');
  time += 15001;
  assert.equal(
    restored.verify(id, origin, expired, proof(secret, `ws:${id}:${expired}`), 'ws'),
    false,
  );
  restored.clear();
  assert.equal(createPairedDevices(file).challenge(id, origin, clientNonce), null);
});

test('device storage rejects invalid identities and malformed saved data', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'faderdeck-paired-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'devices.json');
  const devices = createPairedDevices(file);
  assert.throws(() => devices.register('bad-id', 'http://192.168.1.4:8788'));
  assert.equal(devices.allowsOrigin('constructor', 'http://192.168.1.4:8788'), false);
  fs.writeFileSync(file, '{"invalid":{}}');
  assert.throws(() => createPairedDevices(file), /inválido/);
});
