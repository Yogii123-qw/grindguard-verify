import net from "node:net";
import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import tls from "node:tls";

/**
 * Return true if the URL is publicly reachable.
 * Private IP ranges, loopback, link-local, metadata and localhost are rejected.
 *
 * NOTE: this check is synchronous and can only judge IP literals. A hostname
 * always returns true here because no DNS lookup happens. Never use this
 * function alone to decide whether a hostname is safe to fetch; use
 * isPublicUrlAsync (which resolves DNS and rejects private answers) and
 * safeFetch (which pins the resolved IP) instead.
 */
export function isPublicUrl(urlString) {
  let url;
  try {
    url = new URL(urlString);
  } catch {
    return false;
  }

  if (!["http:", "https:"].includes(url.protocol)) return false;

  const host = url.hostname;
  // Strip a single pair of surrounding brackets from IPv6 literals
  const strippedHost = host.replace(/^\[(.*)\]$/, '$1');

  // localhost hostname
  if (/^localhost$/i.test(strippedHost)) return false;

  const ipVersion = net.isIP(strippedHost);
  if (ipVersion === 4) {
    return !isPrivateIPv4(strippedHost);
  }
  if (ipVersion === 6) {
    // IPv4-mapped IPv6 address ::ffff:1.2.3.4
    const mapped = strippedHost.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    if (mapped) {
      return !isPrivateIPv4(mapped[1]);
    }
    // IPv4-mapped IPv6 address in hex form ::ffff:xxxx:xxxx
    const hexMapped = strippedHost.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (hexMapped) {
      const part1 = parseInt(hexMapped[1], 16);
      const part2 = parseInt(hexMapped[2], 16);
      const octets = [
        (part1 >> 8) & 0xff,
        part1 & 0xff,
        (part2 >> 8) & 0xff,
        part2 & 0xff,
      ];
      const ipv4 = octets.join('.');
      return !isPrivateIPv4(ipv4);
    }
    return !isPrivateIPv6(strippedHost);
  }

  // Domain name - cannot resolve, assume public
  return true;
}

function isPrivateIPv4(ip) {
  const parts = ip.split(".").map(Number);
  const [a, b, c] = parts;
  if (a === 0) return true; // 0.0.0.0/8 (this host; connects to loopback on Linux)
  if (a === 255) return true; // broadcast
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local / metadata
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  return false;
}

function isPrivateIPv6(ip) {
  const lower = ip.toLowerCase();
  if (lower === "::1") return true; // loopback
  if (lower === "::") return true; // unspecified
  if (lower.startsWith("fe80:")) return true; // link-local
  if (lower.startsWith("fc") || lower.startsWith("fd")) return true; // unique local
  if (lower.startsWith("2001:db8:")) return true; // documentation range
  return false;
}

/**
 * Return true if an IP literal is private, loopback, link-local, metadata,
 * unspecified, documentation-only, or an IPv4-mapped IPv6 address whose
 * embedded IPv4 address is private. Returns false for public IP literals
 * and for values that are not IP literals at all.
 */
function isPrivateIp(ip) {
  const stripped = String(ip).replace(/^\[(.*)\]$/, "$1");
  if (net.isIPv4(stripped)) return isPrivateIPv4(stripped);
  if (net.isIPv6(stripped)) {
    const lower = stripped.toLowerCase();
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIPv4(mapped[1]);
    const hexMapped = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMapped) {
      const part1 = parseInt(hexMapped[1], 16);
      const part2 = parseInt(hexMapped[2], 16);
      const octets = [
        (part1 >> 8) & 0xff,
        part1 & 0xff,
        (part2 >> 8) & 0xff,
        part2 & 0xff,
      ];
      return isPrivateIPv4(octets.join("."));
    }
    return isPrivateIPv6(stripped);
  }
  return false;
}

/**
 * Synchronously judge a bare host: an IP literal or a hostname.
 * Returns true for a public IP literal, false for a private/loopback/
 * link-local/metadata/localhost literal, and null for a hostname (which
 * needs an async DNS lookup via isPublicUrlAsync).
 */
export function isPublicUrlSync(input) {
  const host = String(input).replace(/^\[(.*)\]$/, "$1");
  if (/^localhost$/i.test(host)) return false;
  if (net.isIP(host) !== 0) return !isPrivateIp(host);
  return null;
}

function defaultLookup(hostname) {
  return dns.lookup(hostname, { family: 0, all: true, verbatim: true });
}

function lookupWithTimeout(lookupPromise, timeoutMs) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error("DNS lookup timed out");
      err.code = "DNS_TIMEOUT";
      reject(err);
    }, timeoutMs);
  });
  return Promise.race([lookupPromise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Async URL validation with real DNS resolution (DNS-rebinding guard).
 *
 * - IP literals are judged synchronously (same rules as isPublicUrl).
 * - Hostnames are resolved with dns/promises; the URL is rejected if ANY
 *   returned address is private, loopback, link-local, metadata, or an
 *   IPv4-mapped address with a private embedded IPv4 address.
 * - A failed or timed-out lookup rejects the URL instead of assuming it
 *   is public (the old sync behaviour that opened the rebinding hole).
 *
 * Options: { lookup, lookupTimeoutMs }.
 * `lookup` is an injectable resolver `(hostname) => Promise<[{address, family}]>`
 * (same shape as dns.promises.lookup with { all: true }); tests inject a
 * fake resolver so no real network or host file edit is needed.
 *
 * Returns { allowed, resolvedIp?, error? }. resolvedIp is the first
 * resolved public address (or the IP literal) and is used by safeFetch
 * to pin the TCP connection, closing the DNS-to-connect race.
 */
export async function isPublicUrlAsync(urlString, { lookup, lookupTimeoutMs = 3000 } = {}) {
  let url;
  try {
    url = new URL(urlString);
  } catch {
    return { allowed: false, error: `UNSAFE_URL: ${urlString}` };
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    return { allowed: false, error: `UNSAFE_URL: ${urlString}` };
  }
  const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
  const syncVerdict = isPublicUrlSync(host);
  if (syncVerdict !== null) {
    return syncVerdict
      ? { allowed: true, resolvedIp: host }
      : { allowed: false, error: `UNSAFE_URL: ${urlString}` };
  }

  const resolve = lookup || defaultLookup;
  let addresses;
  try {
    addresses = await lookupWithTimeout(resolve(host), lookupTimeoutMs);
  } catch (err) {
    if (err && err.code === "DNS_TIMEOUT") {
      return { allowed: false, error: `DNS_TIMEOUT: ${host}` };
    }
    const cause = (err && (err.code || err.message)) || "unknown";
    return { allowed: false, error: `DNS_FAILED: ${host}: ${cause}` };
  }
  const list = Array.isArray(addresses) ? addresses : [addresses];
  for (const entry of list) {
    const ip = typeof entry === "string" ? entry : entry.address;
    if (isPrivateIp(ip)) {
      return { allowed: false, error: `DNS_REBIND_DETECTED: ${host} resolves to private address ${ip}` };
    }
  }
  const first = list[0];
  const resolvedIp = typeof first === "string" ? first : first && first.address;
  if (!resolvedIp) {
    return { allowed: false, error: `DNS_FAILED: ${host}: empty answer` };
  }
  return { allowed: true, resolvedIp };
}

/**
 * Build an agent that opens the TCP/TLS connection to `pinnedIp` while
 * keeping `hostname` for the Host header, TLS SNI, and certificate
 * validation. The socket therefore always goes to an address that was
 * already validated as public, instead of re-resolving the hostname at
 * connect time (the classic DNS-rebinding race).
 */
function pinnedAgent(pinnedIp, isHttps, hostname) {
  const Agent = isHttps ? https.Agent : http.Agent;
  const agent = new Agent();
  // NOTE: createConnection must be assigned on the instance. Passing it
  // in the Agent constructor options is silently ignored, and the agent
  // would fall back to resolving the hostname itself, which defeats
  // the pinning (caught by the hermetic pinned-request tests).
  agent.createConnection = (options, callback) => {
    let called = false;
    const done = (err, socket) => {
      if (called) return;
      called = true;
      callback(err, socket);
    };
    let socket;
    if (isHttps) {
      socket = tls.connect({
        host: pinnedIp,
        port: options.port,
        servername: hostname,
        ALPNProtocols: ["http/1.1"],
      });
      socket.once("secureConnect", () => done(null, socket));
    } else {
      socket = net.connect({ host: pinnedIp, port: options.port });
      socket.once("connect", () => done(null, socket));
    }
    socket.once("error", done);
    return socket;
  };
  return agent;
}

/**
 * Single pinned GET request. Returns { status, statusText, headers, body }
 * with headers as a Headers instance and body as a Buffer. Throws
 * BODY_TOO_LARGE if the response body exceeds `bodyLimit` bytes.
 *
 * Exported for tests: the hermetic pinned-request tests drive this
 * function directly against a loopback server, since the sandbox
 * network policy blocks direct TCP to any non-loopback address.
 */
export function pinnedRequest(urlString, pinnedIp, { signal, bodyLimit }) {
  const url = new URL(urlString);
  const isHttps = url.protocol === "https:";
  const lib = isHttps ? https : http;
  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (err, value) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(value);
    };
    const req = lib.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: url.pathname + url.search,
        method: "GET",
        agent: pinnedAgent(pinnedIp, isHttps, url.hostname),
        signal,
      },
      (res) => {
        const chunks = [];
        let total = 0;
        res.on("data", (chunk) => {
          total += chunk.length;
          if (total > bodyLimit) {
            req.destroy(new Error("BODY_TOO_LARGE"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => {
          const headers = new Headers();
          for (const [name, value] of Object.entries(res.headers)) {
            if (value === undefined) continue;
            if (Array.isArray(value)) {
              for (const item of value) headers.append(name, item);
            } else {
              headers.set(name, value);
            }
          }
          settle(null, {
            status: res.statusCode,
            statusText: res.statusMessage || "",
            headers,
            body: Buffer.concat(chunks),
          });
        });
        res.on("error", settle);
      }
    );
    req.on("error", settle);
    req.end();
  });
}

/**
 * Fetch a URL with timeout and body size limit.
 * Throws if URL is not public, on timeout, or if body > 1 MiB.
 *
 * DNS-rebinding guard: the hostname is resolved once up front and every
 * redirect target is re-validated the same way (isPublicUrlAsync). Each
 * request connects to the pinned IP returned by that validation, so the
 * address the socket opens is always an address already judged public.
 * Residual risk, stated honestly: validation covers the addresses the
 * resolver returns at validation time; a public IP that is later
 * reassigned to a private range cannot be reached from the public
 * internet, so no private service is reachable through this path.
 *
 * Options: { timeoutMs, lookup, lookupTimeoutMs, transport }. `lookup` is the same
 * injectable resolver isPublicUrlAsync accepts, for hermetic tests.
 * `transport` is an injectable request function with the same signature as
 * the internal pinned request (used by tests to answer with canned
 * responses without a socket); it defaults to the pinned request.
 * GET-only by design (matches the historical behaviour of this helper;
 * callers that need POST pass their own fetch function).
 */
export async function safeFetch(url, { timeoutMs = 5000, lookup, lookupTimeoutMs, transport } = {}) {
  const validateOpts = { lookup, lookupTimeoutMs };
  const first = await isPublicUrlAsync(url, validateOpts);
  if (!first.allowed) {
    throw new Error(first.error);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const bodyLimit = 1_048_576; // 1 MiB
  const request = transport || pinnedRequest;

  try {
    let currentUrl = url;
    let pinnedIp = first.resolvedIp;
    let hops = 0;
    while (true) {
      const response = await request(currentUrl, pinnedIp, {
        signal: controller.signal,
        bodyLimit,
      });
      if (
        [301, 302, 303, 307, 308].includes(response.status) &&
        response.headers.has("location")
      ) {
        hops++;
        if (hops > 5) {
          throw new Error("TOO_MANY_REDIRECTS");
        }
        const location = response.headers.get("location");
        const resolved = new URL(location, currentUrl).toString();
        const check = await isPublicUrlAsync(resolved, validateOpts);
        if (!check.allowed) {
          throw new Error(`REDIRECT_BLOCKED: ${resolved} -> ${check.error}`);
        }
        currentUrl = resolved;
        pinnedIp = check.resolvedIp;
        continue;
      }

      return new Response(new Blob([response.body]), {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      });
    }
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Extract the client IP from a request.
 *
 * On Vercel, req.socket.remoteAddress is the edge proxy address, so every
 * user would share one rate-limit bucket if it were used raw. The first
 * entry of x-forwarded-for is the client IP as seen by the edge: Vercel
 * overwrites/appends that header, so the leftmost entry is the original
 * client. Only an entry that parses as a literal IP is trusted; a
 * malformed first entry falls through to the socket address, and if
 * neither yields a valid IP the result is "unknown".
 *
 * Spoofing note: x-forwarded-for can be spoofed by a client that talks
 * to the origin directly. Behind Vercel (or any proxy that sets the
 * header itself) the leftmost entry is the edge-observed client IP.
 * No other header (x-real-ip, cf-connecting-ip, ...) is trusted.
 */
export function getClientIp(req) {
  const headers = (req && req.headers) || {};
  const xff = headers["x-forwarded-for"];
  const entries = typeof xff === "string" ? [xff] : Array.isArray(xff) ? xff : [];
  for (const entry of entries) {
    const first = String(entry).split(",")[0].trim().replace(/%.*$/, "");
    if (first && net.isIP(first) !== 0) return first;
  }
  const sock = req && req.socket && req.socket.remoteAddress;
  if (typeof sock === "string") {
    const stripped = sock.replace(/%.*$/, "");
    if (stripped && net.isIP(stripped) !== 0) return stripped;
  }
  return "unknown";
}

/**
 * Simple IP based rate limiter.
 * Keeps at most `max` requests per `windowMs` per IP.
 */
export function createRateLimiter({ max = 20, windowMs = 60000 } = {}) {
  const store = new Map(); // ip -> array of timestamps

  function prune() {
    const now = Date.now();
    for (const [ip, times] of store) {
      const filtered = times.filter((t) => now - t < windowMs);
      if (filtered.length) {
        store.set(ip, filtered);
      } else {
        store.delete(ip);
      }
    }
    // keep store size bounded
    while (store.size > 10000) {
      const firstKey = store.keys().next().value;
      store.delete(firstKey);
    }
  }

  return {
    check(ip) {
      prune();
      const now = Date.now();
      const times = store.get(ip) || [];
      if (times.length < max) {
        times.push(now);
        store.set(ip, times);
        return { allowed: true };
      }
      const earliest = times[0];
      const retryAfterMs = earliest + windowMs - now;
      return { allowed: false, retryAfterMs };
    },
    size() {
      prune();
      return store.size;
    },
  };
}
