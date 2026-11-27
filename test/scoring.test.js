import test from 'node:test';
import assert from 'node:assert/strict';
import { CHECK_WEIGHTS, verdictForScore, scoreChecks } from '../lib/scoring.js';

test('weights sum to 100', () => {
  const sum = Object.values(CHECK_WEIGHTS).reduce((a, b) => a + b, 0);
  assert.equal(sum, 100);
});

test('verdict mapping boundaries', () => {
  assert.equal(verdictForScore(0), 'SKIP');
  assert.equal(verdictForScore(33), 'SKIP');
  assert.equal(verdictForScore(34), 'CAUTION');
  assert.equal(verdictForScore(66), 'CAUTION');
  assert.equal(verdictForScore(67), 'GRIND');
  assert.equal(verdictForScore(100), 'GRIND');
});

test('score calculations for each status', () => {
  const makeResult = (name, status) => ({ name, status });

  // contract (weight 15) contributions
  const contractPass = scoreChecks([makeResult('contract', 'pass')], { fresh: false, blocked: false });
  assert.equal(contractPass.breakdown.contract, 15);
  const contractWarn = scoreChecks([makeResult('contract', 'warn')], {});
  assert.equal(contractWarn.breakdown.contract, 7.5);
  const contractUnknown = scoreChecks([makeResult('contract', 'unknown')], {});
  assert.equal(contractUnknown.breakdown.contract, 3.75);
  const contractFail = scoreChecks([makeResult('contract', 'fail')], {});
  assert.equal(contractFail.breakdown.contract, 0);

  // domain (weight 5) contributions
  const domainPass = scoreChecks([makeResult('domain', 'pass')], {});
  assert.equal(domainPass.breakdown.domain, 5);
  const domainWarn = scoreChecks([makeResult('domain', 'warn')], {});
  assert.equal(domainWarn.breakdown.domain, 2.5);
  const domainUnknown = scoreChecks([makeResult('domain', 'unknown')], {});
  assert.equal(domainUnknown.breakdown.domain, 1.25);
  const domainFail = scoreChecks([makeResult('domain', 'fail')], {});
  assert.equal(domainFail.breakdown.domain, 0);
});

test('all-pass yields 100 GRIND', () => {
  const results = Object.keys(CHECK_WEIGHTS).map((id) => ({ name: id, status: 'pass' }));
  const { score, verdict, capped } = scoreChecks(results);
  assert.equal(score, 100);
  assert.equal(verdict, 'GRIND');
  assert.equal(capped, false);
});

test('all-fail yields 0 SKIP', () => {
  const results = Object.keys(CHECK_WEIGHTS).map((id) => ({ name: id, status: 'fail' }));
  const { score, verdict, capped } = scoreChecks(results);
  assert.equal(score, 0);
  assert.equal(verdict, 'SKIP');
  assert.equal(capped, false);
});

test('fresh or blocked caps score at 66', () => {
  const results = Object.keys(CHECK_WEIGHTS).map((id) => ({ name: id, status: 'pass' }));
  const fresh = scoreChecks(results, { fresh: true });
  assert.equal(fresh.score, 66);
  assert.equal(fresh.verdict, 'CAUTION');
  assert.equal(fresh.capped, true);

  const blocked = scoreChecks(results, { blocked: true });
  assert.equal(blocked.score, 66);
  assert.equal(blocked.verdict, 'CAUTION');
  assert.equal(blocked.capped, true);
});

test('unknown check id throws', () => {
  const bad = [{ name: 'nonexistent', status: 'pass' }];
  assert.throws(() => scoreChecks(bad), {
    name: 'Error',
  });
});
