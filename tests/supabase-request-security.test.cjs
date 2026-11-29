'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const test = require('node:test');

let security;
test.before(async () => {
  security = await import(
    pathToFileURL(path.join(__dirname, '../supabase/functions/_shared/request-security.mjs'))
  );
});

function request(headers = {}) {
  return new Request('https://edge.example/functions/v1/license-validate', {
    method: 'POST',
    headers,
    body: '{}',
  });
}

test('missing x-app-version is rejected with the required 426 payload', async () => {
  let verified = false;
  const result = await security.authorizeClientRequest(request(), {
    minVersion: '1.0.12',
    verifyJwt: async () => {
      verified = true;
      return { id: 'user' };
    },
  });
  assert.equal(result.response.status, 426);
  assert.deepEqual(await result.response.json(), {
    error: 'APP_OUTDATED',
    minVersion: '1.0.12',
    message: 'Esta versão do FaderDeck foi descontinuada. Atualize para continuar.',
  });
  assert.equal(verified, false);
});

test('a semver below min_supported_version is rejected with HTTP 426', async () => {
  const result = await security.authorizeClientRequest(
    request({ 'x-app-version': '1.0.11', Authorization: 'Bearer ignored' }),
    { minVersion: '1.0.12', verifyJwt: async () => ({ id: 'user' }) },
  );
  assert.equal(result.response.status, 426);
  assert.equal((await result.response.json()).error, 'APP_OUTDATED');
});

test('semver comparison handles numeric components and prereleases correctly', () => {
  assert.equal(security.compareSemver('1.10.0', '1.9.9'), 1);
  assert.equal(security.compareSemver('1.0.12', '1.0.12'), 0);
  assert.equal(security.compareSemver('1.0.12-rc.1', '1.0.12'), -1);
  assert.equal(security.compareSemver('01.0.0', '1.0.0'), null);
});

test('a current client without a JWT is rejected with HTTP 401', async () => {
  const result = await security.authorizeClientRequest(request({ 'x-app-version': '1.0.12' }), {
    minVersion: '1.0.12',
    verifyJwt: async () => ({ id: 'user' }),
  });
  assert.equal(result.response.status, 401);
  assert.equal((await result.response.json()).error, 'A valid Bearer token is required.');
});

test('an invalid JWT is rejected with HTTP 401 and a valid JWT passes', async () => {
  const invalid = await security.authorizeClientRequest(
    request({ 'x-app-version': '1.0.12', Authorization: 'Bearer invalid.jwt.token' }),
    { minVersion: '1.0.12', verifyJwt: async () => null },
  );
  assert.equal(invalid.response.status, 401);

  const valid = await security.authorizeClientRequest(
    request({ 'x-app-version': '1.0.13', Authorization: 'Bearer valid.jwt.token' }),
    { minVersion: '1.0.12', verifyJwt: async (token) => ({ id: token }) },
  );
  assert.equal(valid.user.id, 'valid.jwt.token');
  assert.equal(valid.response, undefined);
});
