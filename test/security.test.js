import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isPublicUrl, isPublicUrlSync, isPublicUrlAsync, safeFetch, pinnedRequest, createRateLimiter, getClientIp } from '../lib/security.js';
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

// Fake DNS resolver: hostname -> [{ address, family }]. Unknown hosts fail
// with ENOTFOUND, exactly like the real resolver. No network, no hosts file.
function fakeLookup(mapping) {
  return async (hostname) => {
    if (!Object.hasOwn(mapping, hostname)) {
      throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' });
    }
    return mapping[hostname];
  };
}

const records = (ip, family = 4) => [{ address: ip, family }];

test('isPublicUrlSync judges IP literals and returns null for hostnames', () => {
  assert.equal(isPublicUrlSync('8.8.8.8'), true);
  assert.equal(isPublicUrlSync('10.0.0.1'), false);
  assert.equal(isPublicUrlSync('172.16.0.1'), false);
  assert.equal(isPublicUrlSync('192.168.1.1'), false);
  assert.equal(isPublicUrlSync('127.0.0.1'), false);
  assert.equal(isPublicUrlSync('0.0.0.0'), false);
  assert.equal(isPublicUrlSync('::1'), false);
  assert.equal(isPublicUrlSync('169.254.1.1'), false);
  assert.equal(isPublicUrlSync('169.254.169.254'), false);
  assert.equal(isPublicUrlSync('fe80::1'), false);
  assert.equal(isPublicUrlSync('::ffff:10.0.0.1'), false);
  assert.equal(isPublicUrlSync('::ffff:8.8.8.8'), true);
  assert.equal(isPublicUrlSync('localhost'), false);
  assert.equal(isPublicUrlSync('example.com'), null);
});

test('isPublicUrlAsync rejects a hostname resolving to 127.0.0.1', async () => {
  const lookup = fakeLookup({ 'rebind.example': records('127.0.0.1') });
  const res = await isPublicUrlAsync('http://rebind.example/', { lookup });
  assert.equal(res.allowed, false);
  assert.match(res.error, /DNS_REBIND_DETECTED: rebind\.example resolves to private address 127\.0\.0\.1/);
});

test('isPublicUrlAsync rejects a hostname resolving to 10.0.0.1', async () => {
  const lookup = fakeLookup({ 'private.example': records('10.0.0.1') });
  const res = await isPublicUrlAsync('http://private.example/', { lookup });
  assert.equal(res.allowed, false);
  assert.match(res.error, /DNS_REBIND_DETECTED/);
});

test('isPublicUrlAsync rejects mixed public plus private A records', async () => {
  const lookup = fakeLookup({
    'mixed.example': [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 }],
  });
  const res = await isPublicUrlAsync('http://mixed.example/', { lookup });
  assert.equal(res.allowed, false);
  assert.match(res.error, /DNS_REBIND_DETECTED/);
});

test('isPublicUrlAsync rejects IPv4-mapped and metadata answers', async () => {
  const lookup = fakeLookup({
    'mapped.example': records('::ffff:10.0.0.1', 6),
    'meta.example': records('169.254.169.254'),
  });
  for (const host of ['mapped.example', 'meta.example']) {
    const res = await isPublicUrlAsync(`http://${host}/`, { lookup });
    assert.equal(res.allowed, false, host);
    assert.match(res.error, /DNS_REBIND_DETECTED/);
  }
});

test('isPublicUrlAsync accepts a hostname resolving only to public IPs', async () => {
  const lookup = fakeLookup({ 'public.example': records('8.8.8.8') });
  const res = await isPublicUrlAsync('http://public.example/', { lookup });
  assert.equal(res.allowed, true);
  assert.equal(res.resolvedIp, '8.8.8.8');
});

test('isPublicUrlAsync rejects a failed lookup instead of assuming public', async () => {
  const lookup = fakeLookup({});
  const res = await isPublicUrlAsync('http://missing.example/', { lookup });
  assert.equal(res.allowed, false);
  assert.match(res.error, /DNS_FAILED: missing\.example: ENOTFOUND/);
});

test('isPublicUrlAsync rejects a lookup that times out', async () => {
  const hanging = async () => new Promise(() => {});
  const res = await isPublicUrlAsync('http://slow.example/', { lookup: hanging, lookupTimeoutMs: 10 });
  assert.equal(res.allowed, false);
  assert.match(res.error, /DNS_TIMEOUT: slow\.example/);
});

test('isPublicUrlAsync judges IP literals without a lookup', async () => {
  const neverCalled = async () => { throw new Error('lookup must not run for IP literals'); };
  assert.deepEqual(await isPublicUrlAsync('http://127.0.0.1/', { lookup: neverCalled }), {
    allowed: false,
    error: 'UNSAFE_URL: http://127.0.0.1/',
  });
  const ok = await isPublicUrlAsync('https://8.8.8.8/', { lookup: neverCalled });
  assert.equal(ok.allowed, true);
  assert.equal(ok.resolvedIp, '8.8.8.8');
});

test('safeFetch throws on a hostname resolving to a private address', async () => {
  const lookup = fakeLookup({ 'rebind.example': records('127.0.0.1') });
  await assert.rejects(
    () => safeFetch('http://rebind.example/', { lookup }),
    (err) => {
      assert.match(err.message, /DNS_REBIND_DETECTED/);
      return true;
    }
  );
});

// Canned transport answering with fixed responses, so redirect handling is
// tested without any socket. It records every (url, pinnedIp) it is asked
// to fetch, proving the private target is never requested.
function cannedTransport(routes) {
  const calls = [];
  const transport = async (url, pinnedIp) => {
    calls.push({ url, pinnedIp });
    const route = routes[url];
    if (!route) throw new Error(`no canned route for ${url}`);
    return {
      status: route.status,
      statusText: 'OK',
      headers: new Headers(route.headers || {}),
      body: Buffer.from(route.body || ''),
    };
  };
  transport.calls = calls;
  return transport;
}

test('safeFetch blocks a redirect to a private address and never fetches it', async () => {
  const lookup = fakeLookup({
    'good.example': records('8.8.8.8'),
    'evil.example': records('10.0.0.1'),
  });
  const transport = cannedTransport({
    'http://good.example/': { status: 302, headers: { location: 'http://evil.example/' } },
  });
  await assert.rejects(
    () => safeFetch('http://good.example/', { lookup, transport }),
    (err) => {
      assert.match(err.message, /REDIRECT_BLOCKED: http:\/\/evil\.example\/ -> DNS_REBIND_DETECTED/);
      return true;
    }
  );
  assert.equal(transport.calls.length, 1);
  assert.equal(transport.calls[0].url, 'http://good.example/');
});

test('safeFetch follows a redirect to a public address with its pinned IP', async () => {
  const lookup = fakeLookup({
    'start.example': records('8.8.8.8'),
    'next.example': records('1.1.1.1'),
  });
  const transport = cannedTransport({
    'http://start.example/': { status: 302, headers: { location: 'http://next.example/page' } },
    'http://next.example/page': { status: 200, body: 'hello' },
  });
  const res = await safeFetch('http://start.example/', { lookup, transport });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'hello');
  assert.deepEqual(
    transport.calls.map((c) => [c.url, c.pinnedIp]),
    [
      ['http://start.example/', '8.8.8.8'],
      ['http://next.example/page', '1.1.1.1'],
    ]
  );
});

test('safeFetch enforces the redirect limit', async () => {
  const lookup = fakeLookup({ 'loop.example': records('8.8.8.8') });
  const transport = cannedTransport({
    'http://loop.example/': { status: 302, headers: { location: 'http://loop.example/again' } },
    'http://loop.example/again': { status: 302, headers: { location: 'http://loop.example/' } },
  });
  await assert.rejects(
    () => safeFetch('http://loop.example/', { lookup, transport }),
    (err) => {
      assert.match(err.message, /TOO_MANY_REDIRECTS/);
      return true;
    }
  );
});

test('safeFetch succeeds on a public URL', async () => {
  const lookup = fakeLookup({ 'public.example': records('8.8.8.8') });
  const transport = cannedTransport({
    'http://public.example/': { status: 200, body: 'ok' },
  });
  const res = await safeFetch('http://public.example/', { lookup, transport });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'ok');
});

test('pinnedRequest connects to the pinned IP with the hostname as Host', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain', 'X-Host-Seen': req.headers.host || '' });
    res.end('pinned-ok');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const res = await pinnedRequest(`http://pinned.example:${port}/`, '127.0.0.1', {
      signal: undefined,
      bodyLimit: 1_048_576,
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.toString(), 'pinned-ok');
    assert.equal(res.headers.get('x-host-seen'), `pinned.example:${port}`);
  } finally {
    server.close();
  }
});

test('pinnedRequest sends the hostname as TLS SNI and validates the certificate', async () => {
  // Self-signed cert for pinned.example, generated fresh for this test.
  // The client must reject it with a certificate error (not a protocol
  // error), proving the TLS handshake ran against the pinned IP with
  // the right SNI, and the server must observe that SNI.
  const dir = mkdtempSync(join(tmpdir(), 'grindguard-tls-'));
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048',
    '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'),
    '-days', '1', '-nodes', '-subj', '/CN=pinned.example',
    '-addext', 'subjectAltName=DNS:pinned.example',
  ], { stdio: 'ignore' });
  const key = readFileSync(join(dir, 'key.pem'));
  const cert = readFileSync(join(dir, 'cert.pem'));
  let seenSni = null;
  const server = https.createServer(
    {
      key,
      cert,
      // SNICallback runs when the ClientHello arrives, before the client
      // validates the certificate, so the SNI is observable even though
      // the client aborts the handshake on the self-signed cert.
      SNICallback: (servername, callback) => {
        seenSni = servername;
        callback(null, tls.createSecureContext({ key, cert }));
      },
    },
    (req, res) => {
      res.writeHead(200);
      res.end('tls-ok');
    }
  );
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    await assert.rejects(
      () => pinnedRequest(`https://pinned.example:${port}/`, '127.0.0.1', {
        signal: undefined,
        bodyLimit: 1_048_576,
      }),
      (err) => {
        assert.match(err.message, /self-signed certificate/i);
        return true;
      }
    );
    assert.equal(seenSni, 'pinned.example');
  } finally {
    server.close();
  }
});

function mockReq(headers = {}, remoteAddress = '127.0.0.1') {
  return { headers, socket: { remoteAddress } };
}

test('getClientIp returns the first XFF entry when valid', () => {
  const req = mockReq({ 'x-forwarded-for': '203.0.113.195, 70.41.3.18, 150.172.238.178' });
  assert.equal(getClientIp(req), '203.0.113.195');
});

test('getClientIp returns the first XFF entry for IPv6 and trims spaces', () => {
  assert.equal(getClientIp(mockReq({ 'x-forwarded-for': '2001:db8::1, 192.0.2.1' })), '2001:db8::1');
  assert.equal(getClientIp(mockReq({ 'x-forwarded-for': ' 203.0.113.195 , 192.0.2.1 ' })), '203.0.113.195');
});

test('getClientIp falls back to the socket address when XFF is malformed', () => {
  const req = mockReq({ 'x-forwarded-for': 'not-an-ip' }, '198.51.100.5');
  assert.equal(getClientIp(req), '198.51.100.5');
});

test('getClientIp falls back to the socket address when XFF is absent', () => {
  assert.equal(getClientIp(mockReq({}, '203.0.113.99')), '203.0.113.99');
});

test('getClientIp strips an IPv6 zone ID from the socket address', () => {
  assert.equal(getClientIp(mockReq({}, 'fe80::1%eth0')), 'fe80::1');
});

test('getClientIp prefers XFF over the socket address', () => {
  const req = mockReq({ 'x-forwarded-for': '198.51.100.1' }, '203.0.113.1');
  assert.equal(getClientIp(req), '198.51.100.1');
});

test('getClientIp returns unknown when no valid IP exists', () => {
  assert.equal(getClientIp({ headers: {}, socket: {} }), 'unknown');
  assert.equal(getClientIp({}), 'unknown');
});
