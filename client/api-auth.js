/* global window, fetch, Headers */
'use strict';

window.faderDeckApiFetch = async function faderDeckApiFetch(url, options = {}) {
  const authResponse = await fetch('/api/auth', { method: 'POST', cache: 'no-store' });
  if (!authResponse.ok) throw new Error('Não foi possível autorizar a interface local.');
  const auth = await authResponse.json();
  if (typeof auth.token !== 'string' || !auth.token) {
    throw new Error('A ponte não forneceu um código de autorização.');
  }
  const headers = new Headers(options.headers);
  headers.set('X-FaderDeck-Token', auth.token);
  return fetch(url, { ...options, headers });
};
