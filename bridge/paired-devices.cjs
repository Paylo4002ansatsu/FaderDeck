'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const { safeEqual } = require('./auth.cjs');

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HEX_32 = /^[a-f0-9]{64}$/i;
const HEX_16 = /^[a-f0-9]{32}$/i;

function createPairedDevices(filePath, { now = Date.now } = {}) {
  let devices = {};
  const challenges = new Map();
  try {
    devices = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!devices || typeof devices !== 'object' || Array.isArray(devices))
      throw new Error('Lista de dispositivos inválida.');
    for (const [id, entry] of Object.entries(devices)) {
      if (!ID.test(id) || !entry || !HEX_32.test(entry.key) || typeof entry.origin !== 'string')
        throw new Error('Registro de dispositivo inválido.');
    }
    fs.chmodSync(filePath, 0o600);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  function persist(next) {
    const temporary = `${filePath}.${crypto.randomBytes(8).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(temporary, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
      fs.renameSync(temporary, filePath);
      devices = next;
    } catch (error) {
      try {
        fs.unlinkSync(temporary);
      } catch (cleanupError) {
        if (cleanupError.code !== 'ENOENT')
          console.error(
            'Não foi possível remover o arquivo temporário de dispositivos:',
            cleanupError,
          );
      }
      throw error;
    }
  }

  function register(id, origin) {
    if (typeof id !== 'string' || !ID.test(id)) throw new TypeError('Dispositivo inválido.');
    const url = new URL(origin);
    if (url.protocol !== 'http:' || url.origin !== origin)
      throw new TypeError('Origem de dispositivo inválida.');
    const secret = crypto.randomBytes(32).toString('hex');
    const key = crypto.createHash('sha256').update(secret).digest('hex');
    persist({ ...devices, [id]: { key, origin, pairedAt: new Date(now()).toISOString() } });
    for (const [nonce, challenge] of challenges) if (challenge.id === id) challenges.delete(nonce);
    return secret;
  }

  function allowsOrigin(id, origin) {
    return typeof id === 'string' && ID.test(id) && devices[id]?.origin === origin;
  }

  function sign(id, message) {
    return crypto
      .createHmac('sha256', Buffer.from(devices[id].key, 'hex'))
      .update(message)
      .digest('hex');
  }

  function issue(id, origin, purpose) {
    if (!allowsOrigin(id, origin)) return null;
    const activeForDevice = [];
    for (const [nonce, challenge] of challenges)
      if (challenge.expires <= now()) challenges.delete(nonce);
      else if (challenge.id === id && challenge.purpose === purpose) activeForDevice.push(nonce);
    if (activeForDevice.length >= 3) challenges.delete(activeForDevice[0]);
    if (challenges.size >= 256) throw new Error('Limite de desafios de pareamento atingido.');
    const nonce = crypto.randomBytes(16).toString('hex');
    challenges.set(nonce, { id, origin, purpose, expires: now() + 15000 });
    return nonce;
  }

  function challenge(id, origin, clientNonce) {
    if (typeof clientNonce !== 'string' || !HEX_16.test(clientNonce)) return null;
    const nonce = issue(id, origin, 'auth');
    if (!nonce) return null;
    return { nonce, proof: sign(id, `bridge:${id}:${clientNonce}:${nonce}`) };
  }

  function verify(id, origin, nonce, proof, purpose) {
    if (
      typeof nonce !== 'string' ||
      !HEX_16.test(nonce) ||
      typeof proof !== 'string' ||
      !HEX_32.test(proof)
    )
      return false;
    const entry = challenges.get(nonce);
    if (!entry || entry.id !== id || entry.origin !== origin || entry.purpose !== purpose)
      return false;
    challenges.delete(nonce);
    if (entry.expires <= now() || !allowsOrigin(id, origin)) return false;
    return safeEqual(sign(id, `${purpose}:${id}:${nonce}`), proof);
  }

  function clear() {
    persist({});
    challenges.clear();
  }

  function list() {
    return Object.entries(devices).map(([id, entry]) => ({
      id,
      pairedAt: entry.pairedAt || null,
    }));
  }

  function revoke(id) {
    if (typeof id !== 'string' || !ID.test(id) || !devices[id]) return false;
    const next = { ...devices };
    delete next[id];
    persist(next);
    for (const [nonce, challenge] of challenges) if (challenge.id === id) challenges.delete(nonce);
    return true;
  }

  return { register, allowsOrigin, challenge, issue, verify, clear, list, revoke };
}

module.exports = { createPairedDevices };
