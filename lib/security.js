import net from "node:net";

/**
 * Return true if the URL is publicly reachable.
 * Private IP ranges, loopback, link-local, metadata and localhost are rejected.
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
  if (lower.startsWith("fe80:")) return true; // link-local
  if (lower.startsWith("fc") || lower.startsWith("fd")) return true; // unique local
  return false;
}

/**
 * Fetch a URL with timeout and body size limit.
 * Throws if URL is not public, on timeout, or if body > 1 MiB.
 */
export async function safeFetch(url, { timeoutMs = 5000 } = {}) {
  if (!isPublicUrl(url)) {
    throw new Error(`UNSAFE_URL: ${url}`);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let currentUrl = url;
    let response;
    let hops = 0;
    while (true) {
      response = await fetch(currentUrl, { signal: controller.signal, redirect: "manual" });
      if ([301, 302, 303, 307, 308].includes(response.status) && response.headers.has("location")) {
        hops++;
        if (hops > 5) {
          throw new Error("TOO_MANY_REDIRECTS");
        }
        const location = response.headers.get("location");
        const resolved = new URL(location, currentUrl).toString();
        if (!isPublicUrl(resolved)) {
          throw new Error("UNSAFE_URL: " + resolved);
        }
        currentUrl = resolved;
        continue;
      }
      break;
    }

    if (!response.body) return response; // no body to check

    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    const limit = 1_048_576; // 1 MiB

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        total += value.byteLength;
        if (total > limit) {
          controller.abort();
          throw new Error("BODY_TOO_LARGE");
        }
      }
    } finally {
      reader.releaseLock();
    }

    return new Response(new Blob(chunks), {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  } finally {
    clearTimeout(timeout);
  }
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
