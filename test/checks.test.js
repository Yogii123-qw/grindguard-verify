import test from 'node:test';
import assert from 'node:assert/strict';
import { runChecks } from '../lib/checks.js';
import { CHECKS } from '../lib/checks.js';
import { isPublicUrl } from '../lib/security.js';

test('runChecks returns results in correct order with required fields', async () => {
  const dummyFetch = async () => ({ ok: true, json: async () => ({}) });
  const dummyRpc = async () => ({ result: '0x1234' });

  const results = await runChecks('https://example.com', {
    fetchFn: dummyFetch,
    rpcFetch: dummyRpc,
    now: () => new Date('2024-01-01T00:00:00Z'),
  });

  assert.equal(results.length, CHECKS.length);
  for (let i = 0; i < CHECKS.length; i++) {
    const checkResult = results[i];
    const expectedName = CHECKS[i].name;
    assert.equal(checkResult.name, expectedName);
    assert.ok(['pass', 'warn', 'fail', 'unknown'].includes(checkResult.status));
    assert.ok(typeof checkResult.timestamp === 'string');
    assert.ok(!Number.isNaN(Date.parse(checkResult.timestamp)));
    // source, evidence may be undefined - just ensure they exist (optional)
    assert.ok('source' in checkResult);
    assert.ok('evidence' in checkResult);
  }
});

test('unsafe target URL yields site fail and others unknown', async () => {
  const unsafeUrl = 'http://127.0.0.1';
  assert.equal(isPublicUrl(unsafeUrl), false);

  const results = await runChecks(unsafeUrl, {
    fetchFn: async () => ({ ok: true }),
    rpcFetch: async () => ({}),
    now: () => new Date(),
  });

  assert.equal(results.length, CHECKS.length);
  const siteResult = results[0];
  assert.equal(siteResult.name, CHECKS[0].name);
  assert.equal(siteResult.status, 'fail');
  assert.equal(siteResult.evidence, 'blocked by SSRF guard');

  for (let i = 1; i < results.length; i++) {
    assert.equal(results[i].status, 'unknown');
  }
});
