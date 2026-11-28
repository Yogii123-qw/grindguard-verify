import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import verifyHandler from '../api/verify.js';
import healthHandler from '../api/health.js';
import { __setDeps as setVerifyDeps } from '../api/verify.js';

// Helper to start a tiny server for the duration of a test
async function withServer(fn) {
  const server = http.createServer((req, res) => {
    if (req.url === '/api/verify') verifyHandler(req, res);
    else if (req.url === '/api/health') healthHandler(req, res);
    else {
      res.statusCode = 404;
      res.end('Not found');
    }
  });
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  try {
    await fn(`http://localhost:${port}`);
  } finally {
    server.close();
  }
}

// Stub dependencies
const stubRunChecks = async () => {
  const checks = [
    { name: 'site', status: 'pass', source: null, timestamp: new Date().toISOString(), evidence: null },
    // fill remaining 9 with dummy pass objects
    ...Array(9).fill().map(() => ({
      name: 'dummy',
      status: 'pass',
      source: null,
      timestamp: new Date().toISOString(),
      evidence: null,
    })),
  ];
  return {
    verdict: 'GRIND',
    score: 100,
    checks,
    aiGenerated: false,
    aiExplanation: null,
  };
};

const stubSynthesize = async () => ({
  aiGenerated: false,
  aiExplanation: null,
});

const allowLimiter = { check: () => ({ allowed: true }) };
const denyLimiter = { check: () => ({ allowed: false, retryAfterMs: 1000 }) };

test('POST /api/verify returns 200 with expected payload', async (t) => {
  setVerifyDeps({ runChecksFn: stubRunChecks, synthesizeFn: stubSynthesize, limiter: allowLimiter });

  await withServer(async (base) => {
    const data = JSON.stringify({ url: 'https://example.com' });
    const req = http.request(
      `${base}/api/verify`,
      { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
      (res) => {
        assert.equal(res.statusCode, 200);
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          const json = JSON.parse(body);
          assert.equal(json.verdict, 'GRIND');
          assert.equal(json.score, 100);
          assert.equal(json.aiGenerated, false);
          assert.equal(json.aiExplanation, null);
          assert.ok(Array.isArray(json.checks));
          assert.equal(json.checks.length, 10);
        });
      }
    );
    req.end(data);
    await once(req, 'response');
  });
});

test('POST /api/verify missing url returns 400', async () => {
  setVerifyDeps({ runChecksFn: stubRunChecks, synthesizeFn: stubSynthesize, limiter: allowLimiter });

  await withServer(async (base) => {
    const data = JSON.stringify({});
    const req = http.request(
      `${base}/api/verify`,
      { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
      (res) => {
        assert.equal(res.statusCode, 400);
      }
    );
    req.end(data);
    await once(req, 'response');
  });
});

test('POST /api/verify invalid JSON returns 400', async () => {
  setVerifyDeps({ runChecksFn: stubRunChecks, synthesizeFn: stubSynthesize, limiter: allowLimiter });

  await withServer(async (base) => {
    const req = http.request(
      `${base}/api/verify`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' } },
      (res) => {
        assert.equal(res.statusCode, 400);
      }
    );
    req.end('this is not json');
    await once(req, 'response');
  });
});

test('GET /api/verify returns 405', async () => {
  setVerifyDeps({ runChecksFn: stubRunChecks, synthesizeFn: stubSynthesize, limiter: allowLimiter });

  await withServer(async (base) => {
    const req = http.request(`${base}/api/verify`, { method: 'GET' }, (res) => {
      assert.equal(res.statusCode, 405);
    });
    req.end();
    await once(req, 'response');
  });
});

test('oversized request body returns 413', async () => {
  setVerifyDeps({ runChecksFn: stubRunChecks, synthesizeFn: stubSynthesize, limiter: allowLimiter });

  await withServer(async (base) => {
    const huge = 'a'.repeat(70 * 1024); // 70KB > 64KB
    const data = JSON.stringify({ url: huge });
    const req = http.request(
      `${base}/api/verify`,
      { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
      (res) => {
        assert.equal(res.statusCode, 413);
      }
    );
    req.end(data);
    await once(req, 'response');
  });
});

test('rate limiter refusal returns 429', async () => {
  setVerifyDeps({ runChecksFn: stubRunChecks, synthesizeFn: stubSynthesize, limiter: denyLimiter });

  await withServer(async (base) => {
    const data = JSON.stringify({ url: 'https://example.com' });
    const req = http.request(
      `${base}/api/verify`,
      { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
      (res) => {
        assert.equal(res.statusCode, 429);
      }
    );
    req.end(data);
    await once(req, 'response');
  });
});

test('GET /api/health returns 200 with ok status', async () => {
  await withServer(async (base) => {
    const req = http.request(`${base}/api/health`, { method: 'GET' }, (res) => {
      assert.equal(res.statusCode, 200);
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => {
        const json = JSON.parse(body);
        assert.equal(json.status, 'ok');
        assert.ok(typeof json.message === 'string');
      });
    });
    req.end();
    await once(req, 'response');
  });
});

test('error responses do not leak internal messages', async () => {
  // Force an internal error by providing a runChecksFn that throws
  const badRun = async () => {
    throw new Error('Secret internal failure');
  };
  setVerifyDeps({ runChecksFn: badRun, synthesizeFn: stubSynthesize, limiter: allowLimiter });

  await withServer(async (base) => {
    const data = JSON.stringify({ url: 'https://example.com' });
    const req = http.request(
      `${base}/api/verify`,
      { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
      (res) => {
        assert.equal(res.statusCode, 500);
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          assert.ok(!/Error:/.test(body));
        });
      }
    );
    req.end(data);
    await once(req, 'response');
  });
});

test('POST /api/verify returns aiGenerated true when synthesize stub succeeds', async () => {
  const stubSynthesizeOk = async () => ({
    aiGenerated: true,
    aiExplanation: 'Stubbed AI explanation for test.',
  });
  setVerifyDeps({ runChecksFn: stubRunChecks, synthesizeFn: stubSynthesizeOk, limiter: allowLimiter });

  await withServer(async (base) => {
    const data = JSON.stringify({ url: 'https://example.com' });
    const json = await new Promise((resolve, reject) => {
      const req = http.request(
        `${base}/api/verify`,
        { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } },
        (res) => {
          assert.equal(res.statusCode, 200);
          let body = '';
          res.on('data', (c) => (body += c));
          res.on('end', () => resolve(JSON.parse(body)));
          res.on('error', reject);
        }
      );
      req.on('error', reject);
      req.end(data);
    });
    assert.equal(json.aiGenerated, true);
    assert.equal(json.aiExplanation, 'Stubbed AI explanation for test.');
  });
});
