'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  configureAuthStorage,
  getSupabaseClient,
  getSavedSession,
  invokeEdgeFunction,
  signInWithEmailAndPassword,
  signOut,
} = require('../bridge/supabase-client.cjs');

test('remember choice controls whether the auth session is saved to secure storage', async () => {
  process.env.SUPABASE_URL = 'https://example.invalid';
  process.env.SUPABASE_ANON_KEY = 'test-key';
  const saved = new Map();
  configureAuthStorage({
    getItem: async (key) => saved.get(key) ?? null,
    setItem: async (key, value) => saved.set(key, value),
    removeItem: async (key) => saved.delete(key),
    clear: async () => saved.clear(),
  });
  const auth = getSupabaseClient().auth;
  await auth.initializePromise;
  auth.signInWithPassword = async () => ({ data: {}, error: null });
  await signInWithEmailAndPassword('user@example.invalid', 'password', false);
  await auth.storage.setItem(auth.storageKey, 'temporary-session');
  assert.equal(saved.has(auth.storageKey), false);
  assert.equal(await auth.storage.getItem(auth.storageKey), 'temporary-session');
  await signInWithEmailAndPassword('user@example.invalid', 'password', true);
  await auth.storage.setItem(auth.storageKey, 'remembered-session');
  assert.equal(saved.get(auth.storageKey), 'remembered-session');
  await assert.rejects(getSavedSession(), /sessão salva está inválida/i);
  await auth.storage.setItem(
    auth.storageKey,
    JSON.stringify({
      access_token: 'access',
      refresh_token: 'refresh',
      user: { id: 'user' },
    }),
  );
  assert.equal((await getSavedSession()).user.id, 'user');
  const offline = Object.assign(new Error('offline'), { name: 'AuthRetryableFetchError' });
  auth.getSession = async () => ({
    data: { session: { access_token: 'token' } },
    error: null,
  });
  auth.getUser = async () => ({ data: { user: null }, error: offline });
  await assert.rejects(invokeEdgeFunction('license-validate'), (error) => error === offline);
  auth.getSession = async () => ({ data: { session: null }, error: offline });
  await assert.rejects(invokeEdgeFunction('license-validate'), (error) => error === offline);
  auth.signOut = async () => ({ error: new Error('offline') });
  await assert.rejects(signOut(), /offline/);
  assert.equal(saved.size, 0);
});
