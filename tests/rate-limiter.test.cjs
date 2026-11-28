'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  createAttemptLimiter,
  createLoginAttemptLimiter,
  requestAddress,
} = require('../bridge/rate-limiter.cjs');

test('login blocks for one minute after five failures in one minute', (t) => {
  let time = 1000000;
  const limiter = createLoginAttemptLimiter({ now: () => time });
  t.after(() => limiter.close());
  for (let attempt = 0; attempt < 4; attempt++) limiter.fail('one');
  assert.deepEqual(limiter.fail('one'), { allowed: false, retryAfter: 60 });
  time += 59999;
  assert.equal(limiter.check('one').allowed, false);
  time += 1;
  assert.equal(limiter.check('one').allowed, true);
  for (let attempt = 0; attempt < 4; attempt++) limiter.fail('one');
  time += 60000;
  assert.equal(limiter.fail('one').allowed, true);
});

test('blocks after five failures in five minutes and expires after 15 minutes', (t) => {
  let time = 1000000;
  const limiter = createAttemptLimiter({ now: () => time });
  t.after(() => limiter.close());
  for (let attempt = 0; attempt < 4; attempt++) {
    assert.equal(limiter.fail('one').allowed, true);
  }
  assert.deepEqual(limiter.fail('one'), { allowed: false, retryAfter: 900 });
  assert.equal(limiter.check('two').allowed, true);
  time += 899999;
  assert.equal(limiter.check('one').allowed, false);
  time += 1;
  assert.equal(limiter.check('one').allowed, true);
  for (let attempt = 0; attempt < 4; attempt++) limiter.fail('one');
  time += 300000;
  assert.equal(limiter.fail('one').allowed, true);
});

test('success resets failures and concurrent login attempts cannot bypass the limiter', (t) => {
  const limiter = createAttemptLimiter();
  t.after(() => limiter.close());
  for (let attempt = 0; attempt < 4; attempt++) limiter.fail('one');
  assert.equal(limiter.begin('one').allowed, true);
  assert.deepEqual(limiter.begin('one'), { allowed: false, retryAfter: 1, busy: true });
  limiter.succeed('one');
  limiter.end('one');
  assert.equal(limiter.fail('one').allowed, true);
  assert.equal(requestAddress({ socket: { remoteAddress: '::ffff:192.168.1.3' } }), '192.168.1.3');
  assert.equal(requestAddress({ socket: { remoteAddress: '::1' } }), '127.0.0.1');
});
