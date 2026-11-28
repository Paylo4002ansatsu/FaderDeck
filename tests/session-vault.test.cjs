'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createSecureStorage } = require('../bridge/secure-storage.cjs');
const { createSessionVault } = require('../bridge/session-vault.cjs');

test('stores auth and entitlement in one encrypted vault and removes it on logout', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'faderdeck-vault-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const key = crypto.randomBytes(32);
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
    },
    decryptString(value) {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
      decipher.setAuthTag(value.subarray(12, 28));
      return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString(
        'utf8',
      );
    },
  };
  const storage = createSecureStorage(directory, safeStorage);
  await storage.setItem('auth', '{"access_token":"sensitive-token"}');
  const vault = createSessionVault(storage);
  assert.equal(await vault.getItem('auth'), '{"access_token":"sensitive-token"}');
  await Promise.all([
    vault.setItem('offline', '{"userId":"test-user"}'),
    vault.setItem('auxiliary', 'session-data'),
  ]);
  const files = fs.readdirSync(directory);
  assert.equal(files.length, 1);
  const contents = fs.readFileSync(path.join(directory, files[0]), 'utf8');
  assert.doesNotMatch(contents, /sensitive-token|test-user/);
  const restored = createSessionVault(storage);
  assert.equal(await restored.getItem('auth'), '{"access_token":"sensitive-token"}');
  assert.equal(await restored.getItem('offline'), '{"userId":"test-user"}');
  await restored.clear();
  assert.deepEqual(fs.readdirSync(directory), []);
});
