'use strict';

const { createSerialQueue } = require('../server-utils.cjs');

const VAULT_KEY = 'faderdeck-session-vault-v1';

function createSessionVault(storage) {
  let items;
  const run = createSerialQueue(async (operation, key, value) => {
    if (operation === 'clear') {
      await storage.removeItem(VAULT_KEY);
      for (const existingKey of Object.keys(items || {})) await storage.removeItem(existingKey);
      items = {};
      return;
    }
    if (!items) {
      const saved = await storage.getItem(VAULT_KEY);
      const parsed = saved === null ? {} : JSON.parse(saved);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Cofre de sessão inválido.');
      }
      items = parsed;
    }

    if (operation === 'get') {
      if (Object.hasOwn(items, key)) return items[key];
      const legacy = await storage.getItem(key);
      if (legacy === null) return null;
      const next = { ...items, [key]: legacy };
      await storage.setItem(VAULT_KEY, JSON.stringify(next));
      items = next;
      await storage.removeItem(key);
      return legacy;
    }

    const next = { ...items };
    if (operation === 'set') next[key] = value;
    else delete next[key];
    if (Object.keys(next).length) await storage.setItem(VAULT_KEY, JSON.stringify(next));
    else await storage.removeItem(VAULT_KEY);
    items = next;
    if (operation === 'remove') await storage.removeItem(key);
  });

  return {
    getItem: (key) => run('get', key),
    setItem: (key, value) => run('set', key, value),
    removeItem: (key) => run('remove', key),
    clear: () => run('clear'),
  };
}

module.exports = { createSessionVault };
