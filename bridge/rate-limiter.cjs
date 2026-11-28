'use strict';

const WINDOW_MS = 5 * 60 * 1000;
const BLOCK_MS = 15 * 60 * 1000;
const MAX_FAILURES = 5;
const MAX_IDENTIFIERS = 10000;

function requestAddress(request) {
  const address = request.socket.remoteAddress || 'unknown';
  return address === '::1' ? '127.0.0.1' : address.replace(/^::ffff:/, '');
}

function rateLimitMessage(retryAfter, busy = false) {
  return busy
    ? 'Aguarde a tentativa de autenticação em andamento.'
    : `Muitas tentativas. Aguarde ${Math.ceil(retryAfter / 60)} minuto(s) antes de tentar novamente.`;
}

function createAttemptLimiter({ now = Date.now, windowMs = WINDOW_MS, blockMs = BLOCK_MS } = {}) {
  const entries = new Map();
  const timer = setInterval(cleanup, 60 * 1000);
  timer.unref();

  function cleanup() {
    const time = now();
    for (const [key, entry] of entries) {
      if (entry.blockedUntil && entry.blockedUntil <= time) {
        entry.blockedUntil = 0;
        entry.failures = [];
      }
      entry.failures = entry.failures.filter((at) => at > time - windowMs);
      if (!entry.busy && !entry.blockedUntil && entry.failures.length === 0) entries.delete(key);
    }
  }

  function check(key) {
    const entry = entries.get(key);
    const time = now();
    if (entry?.blockedUntil > time) {
      return { allowed: false, retryAfter: Math.ceil((entry.blockedUntil - time) / 1000) };
    }
    if (entry?.blockedUntil && entry.blockedUntil <= time) {
      entry.blockedUntil = 0;
      entry.failures = [];
      if (!entry.busy) entries.delete(key);
    }
    if (!entries.has(key) && entries.size >= MAX_IDENTIFIERS) {
      cleanup();
      if (entries.size >= MAX_IDENTIFIERS) return { allowed: false, retryAfter: 60 };
    }
    return { allowed: true };
  }

  function entryFor(key) {
    let entry = entries.get(key);
    if (!entry) {
      entry = { failures: [], blockedUntil: 0, busy: false };
      entries.set(key, entry);
    }
    return entry;
  }

  function fail(key) {
    const entry = entryFor(key);
    const time = now();
    entry.failures = entry.failures.filter((at) => at > time - windowMs);
    entry.failures.push(time);
    if (entry.failures.length >= MAX_FAILURES) {
      entry.failures = [];
      entry.blockedUntil = time + blockMs;
    }
    return check(key);
  }

  function succeed(key) {
    const entry = entries.get(key);
    if (!entry) return;
    entry.failures = [];
    entry.blockedUntil = 0;
    if (!entry.busy) entries.delete(key);
  }

  function begin(key) {
    const result = check(key);
    if (!result.allowed) return result;
    const entry = entryFor(key);
    if (entry.busy) return { allowed: false, retryAfter: 1, busy: true };
    entry.busy = true;
    return { allowed: true };
  }

  function end(key) {
    const entry = entries.get(key);
    if (!entry) return;
    entry.busy = false;
    if (!entry.blockedUntil && entry.failures.length === 0) entries.delete(key);
  }

  return { check, fail, succeed, begin, end, cleanup, close: () => clearInterval(timer) };
}

function createLoginAttemptLimiter({ now = Date.now } = {}) {
  return createAttemptLimiter({ now, windowMs: 60 * 1000, blockMs: 60 * 1000 });
}

module.exports = {
  createAttemptLimiter,
  createLoginAttemptLimiter,
  requestAddress,
  rateLimitMessage,
};
