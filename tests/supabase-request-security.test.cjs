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
  assert.equal(
    result.response.headers.get('cache-control'),
    'no-store, no-cache, must-revalidate, private',
  );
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

test('a cookie without an Authorization Bearer JWT is rejected with HTTP 401', async () => {
  let verified = false;
  const result = await security.authorizeClientRequest(
    request({ 'x-app-version': '1.0.12', Cookie: 'sb-access-token=cookie-only' }),
    {
      minVersion: '1.0.12',
      verifyJwt: async () => {
        verified = true;
        return { id: 'user' };
      },
    },
  );
  assert.equal(result.response.status, 401);
  assert.equal((await result.response.json()).error, 'A valid Bearer token is required.');
  assert.equal(verified, false);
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

test('checkout rejects a user without a confirmed email', async () => {
  const response = security.requireConfirmedEmail({ id: 'user', email_confirmed_at: null });
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), {
    error: 'EMAIL_NOT_CONFIRMED',
    message: 'Confirme seu e-mail antes de realizar uma compra.',
  });
  assert.equal(
    security.requireConfirmedEmail({ email_confirmed_at: '2026-01-01T00:00:00Z' }),
    null,
  );
});

test('web CORS allows the supported origins and rejects unrelated origins', async () => {
  const { addWebCors } = await import('../supabase/functions/_shared/web-origin.mjs');
  for (const origin of [
    'https://faderdeck.com.br',
    'https://www.faderdeck.com.br',
    'https://app.faderdeck.com.br',
    'https://fader-deck.vercel.app',
    'https://custom.example',
    'https://unrelated.example',
    'https://faderdeck.com.br.attacker.example',
  ]) {
    const result = addWebCors(
      new Response(null, { status: 204, headers: { 'Access-Control-Allow-Origin': '*' } }),
      new Request('https://edge.example', { headers: { Origin: origin } }),
      'https://custom.example/',
    );
    assert.equal(
      result.headers.get('access-control-allow-origin'),
      ['https://unrelated.example', 'https://faderdeck.com.br.attacker.example'].includes(origin)
        ? null
        : origin,
    );
    assert.notEqual(result.headers.get('access-control-allow-origin'), '*');
    assert.equal(
      result.headers.get('cache-control'),
      'no-store, no-cache, must-revalidate, private',
    );
    assert.match(result.headers.get('vary'), /Origin/i);
  }
});
