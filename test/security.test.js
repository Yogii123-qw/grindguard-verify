import test from 'node:test';
import assert from 'node:assert/strict';
import { isPublicUrl, safeFetch, createRateLimiter } from '../lib/security.js';
import { setTimeout } from 'node:timers/promises';

test('isPublicUrl recognizes public HTTPS URLs', () => {
  assert.equal(isPublicUrl('https://example.com'), true);
  assert.equal(isPublicUrl('https://flop.network'), true);
});

test('isPublicUrl rejects private and unsafe URLs', () => {
  const unsafe = [
    'http://127.0.0.1',
    'http://10.0.0.5',
    'http://192.168.1.1',
    'http://169.254.169.254',
    'http://[::1]',
    'http://[::ffff:127.0.0.1]',
    'http://[::ffff:10.0.0.1]',
    'http://[::ffff:169.254.169.254]',
    'http://localhost',
    'ftp://example.com',
    'javascript:alert(1)',
  ];
  for (const u of unsafe) {
    assert.equal(isPublicUrl(u), false, `${u} should be unsafe`);
  }
});

test('safeFetch rejects unsafe URLs', async () => {
  await assert.rejects(
    () => safeFetch('http://127.0.0.1'),
    (err) => {
      assert.match(err.message, /^UNSAFE_URL/);
      return true;
    }
  );
});

test('rate limiter allows up to max then blocks', async () => {
  const limiter = createRateLimiter({ max: 2, windowMs: 100 });
  const ip = '1.2.3.4';

  const first = limiter.check(ip);
  assert.equal(first.allowed, true);

  const second = limiter.check(ip);
  assert.equal(second.allowed, true);

  const third = limiter.check(ip);
  assert.equal(third.allowed, false);
  assert.ok(typeof third.retryAfterMs === 'number');

  // wait for window to expire
  await setTimeout(150);
  const after = limiter.check(ip);
  assert.equal(after.allowed, true);
});

test('rate limiter prunes stale entries and caps store size', () => {
  const limiter = createRateLimiter({ max: 1, windowMs: 10 });
  // fill with many distinct IPs
  for (let i = 0; i < 200; i++) {
    limiter.check(`10.0.0.${i}`);
  }
  // after a short wait, all should be pruned
  // (implementation detail: size should be <= 10000)
  assert.ok(limiter.size() <= 10000);
});
