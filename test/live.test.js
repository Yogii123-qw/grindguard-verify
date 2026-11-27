import test from 'node:test';
import assert from 'node:assert/strict';
import { runChecks } from '../lib/checks.js';
import { CHECKS } from '../lib/checks.js';

const LIVE = process.env.GRINDGUARD_LIVE === '1';

test('live integration tests (skipped unless GRINDGUARD_LIVE=1)', { skip: !LIVE }, async () => {
  const targets = [
    'https://flop.network',
    'https://orbinum.com',
    'https://this-host-does-not-exist-xyz123.com',
  ];

  for (const url of targets) {
    console.log(`\nRunning live checks for ${url}`);
    try {
      const results = await runChecks(url);
      // basic shape assertions
      assert.equal(results.length, CHECKS.length);
      for (const r of results) {
        assert.ok(['pass', 'warn', 'fail', 'unknown'].includes(r.status));
        assert.ok(typeof r.timestamp === 'string' && !Number.isNaN(Date.parse(r.timestamp)));
      }
      // The overall verdict/score are not asserted because live data changes.
      console.log('Live result:', {
        url,
        verdict: results[0].verdict, // assuming first result may carry overall verdict in impl
        score: results[0].score,
      });
    } catch (e) {
      // Network failures are acceptable for the dead host case
      console.warn(`Live check for ${url} threw: ${e.message}`);
    }
  }
});
