import { safeFetch, isPublicUrlAsync } from "./security.js";

export const CHECKS = [
  { id: "site", name: "Site reachable" },
  { id: "team", name: "Team identity" },
  { id: "contract", name: "Contract code" },
  { id: "token", name: "Token and TGE" },
  { id: "costs", name: "Hidden costs" },
  { id: "marketing", name: "Marketing vs on-chain" },
  { id: "domain", name: "Domain age" },
  { id: "social", name: "Social presence" },
  { id: "faucet", name: "Faucet and cost" },
  { id: "payout", name: "Payout proof" },
];

export const RPC_URLS = [
  "https://cloudflare-eth.com",
  "https://bsc-dataseed.binance.org",
  "https://polygon-rpc.com",
  "https://mainnet.base.org",
  "https://arb1.arbitrum.io/rpc",
];

async function fetchText(url, fetchFn, timeoutMs) {
  const resp = await fetchFn(url, { method: "GET", timeoutMs });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return await resp.text();
}

async function rpcCall(rpcUrl, method, params, rpcFetch, timeoutMs) {
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method,
    params,
  });
  const resp = await rpcFetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    timeoutMs,
  });
  const data = await resp.json();
  if (data.error) throw new Error(data.error.message);
  return data.result;
}

function extractAddresses(html) {
  const set = new Set();
  const re = /0x[a-fA-F0-9]{40}/g;
  let m;
  while ((m = re.exec(html))) set.add(m[0]);
  return Array.from(set);
}

function extractHashes(html) {
  const set = new Set();
  const re = /0x[a-fA-F0-9]{64}/g;
  let m;
  while ((m = re.exec(html))) set.add(m[0]);
  return Array.from(set);
}

function findLinks(html) {
  const set = new Set();
  const re = /href\s*=\s*["']([^"']+)["']/gi;
  let m;
  while ((m = re.exec(html))) set.add(m[1]);
  return Array.from(set);
}

function nowIso(now) {
  const date = typeof now === 'function' ? now() : (now ? new Date(now) : new Date());
  return date.toISOString();
}


/* CHECK 1 - Site reachable */
export async function checkSite(targetUrl, ctx) {
  const { fetchFn, now } = ctx;
  const timeoutMs = 5000;
  try {
    let resp;
    try {
      resp = await fetchFn(targetUrl, { method: "HEAD", timeoutMs });
    } catch (_) {
      resp = await fetchFn(targetUrl, { method: "GET", timeoutMs });
    }
    const status = resp.status;
    const ts = nowIso(now);
    const src = targetUrl;
    if (status >= 200 && status < 300) {
      return { name: "Site reachable", status: "pass", source: src, timestamp: ts, evidence: `HTTP ${status}` };
    }
    if (status >= 300 && status < 400) {
      return { name: "Site reachable", status: "warn", source: src, timestamp: ts, evidence: `HTTP ${status}` };
    }
    return { name: "Site reachable", status: "fail", source: src, timestamp: ts, evidence: `HTTP ${status}` };
  } catch (e) {
    const ts = nowIso(now);
    const src = targetUrl;
    const msg = e.message.replace(/\s+/g, " ").trim();
    // If there was no response object at all, mark unknown
    if (msg.toLowerCase().includes("timeout") || msg.toLowerCase().includes("network")) {
      return { name: "Site reachable", status: "unknown", source: src, timestamp: ts, evidence: msg };
    }
    return { name: "Site reachable", status: "fail", source: src, timestamp: ts, evidence: msg };
  }
}

/* CHECK 2 - Team identity */
export async function checkTeam(targetUrl, ctx) {
  const { html, now } = ctx;
  const ts = nowIso(now);
  const src = targetUrl;
  if (!html) {
    return { name: "Team identity", status: "unknown", source: src, timestamp: ts, evidence: "no html" };
  }
  const links = findLinks(html);
  const hasPage = links.some(l => /\/about|\/team/i.test(l));
  const handles = [];
  const handleRe = /(github\.com\/[A-Za-z0-9_-]+|linkedin\.com\/in\/[A-Za-z0-9_-]+|twitter\.com\/[A-Za-z0-9_]+|x\.com\/[A-Za-z0-9_]+)/gi;
  let m;
  while ((m = handleRe.exec(html))) handles.push(m[0]);
  const hasHandle = handles.length > 0;
  const evidence = `handles:${handles.join(",")} pages:${links.filter(l => /\/about|\/team/i.test(l)).join(",")}`;
  if (hasHandle && hasPage) {
    return { name: "Team identity", status: "pass", source: src, timestamp: ts, evidence };
  }
  if (hasHandle && !hasPage) {
    return { name: "Team identity", status: "warn", source: src, timestamp: ts, evidence };
  }
  return { name: "Team identity", status: "fail", source: src, timestamp: ts, evidence };
}

/* CHECK 3 - Contract code */
export async function checkContract(targetUrl, ctx) {
  const { html, rpcFetch, now } = ctx;
  const ts = nowIso(now);
  const src = targetUrl;
  const addresses = extractAddresses(html);
  if (addresses.length === 0) {
    return { name: "Contract code", status: "fail", source: src, timestamp: ts, evidence: "no contract address found" };
  }
  let anyRpcFailed = true;
  for (const addr of addresses) {
    for (const rpcUrl of RPC_URLS) {
      try {
        const code = await rpcCall(rpcUrl, "eth_getCode", [addr, "latest"], rpcFetch, 10000);
        anyRpcFailed = false;
        if (code && code !== "0x") {
          return {
            name: "Contract code",
            status: "pass",
            source: rpcUrl,
            timestamp: ts,
            evidence: `${addr} on ${rpcUrl}`,
          };
        }
      } catch (_) {
        // continue to next RPC
      }
    }
  }
  if (!anyRpcFailed) {
    return {
      name: "Contract code",
      status: "warn",
      source: src,
      timestamp: ts,
      evidence: `${addresses[0]} has no code on any chain`,
    };
  }
  return {
    name: "Contract code",
    status: "unknown",
    source: src,
    timestamp: ts,
    evidence: "rpc calls failed",
  };
}

/* CHECK 4 - Token and TGE */
export async function checkToken(targetUrl, ctx) {
  const { fetchFn, rpcFetch, now } = ctx;
  const ts = nowIso(now);
  const src = targetUrl;
  let token = "";
  try {
    const urlObj = new URL(targetUrl);
    token = urlObj.hostname.split(".")[0];
  } catch (_) {
    token = "unknown";
  }
  const dexUrl = `https://api.dexscreener.com/latest/dex/search/?q=${encodeURIComponent(token)}`;
  try {
    const resp = await fetchFn(dexUrl, { method: "GET", timeoutMs: 10000 });
    const data = await resp.json();
    if (!data.pairs || data.pairs.length === 0) {
      return { name: "Token and TGE", status: "fail", source: dexUrl, timestamp: ts, evidence: "no pair found" };
    }
    const pair = data.pairs[0];
    const pairAddr = pair.baseToken?.address || pair.pairAddress;
    const chain = pair.chainId || pair.chain || "unknown";
    const createdAt = pair.createdAt || pair.pairCreatedAt;
    const rpcMap = {
      1: RPC_URLS[0],
      56: RPC_URLS[1],
      137: RPC_URLS[2],
      8453: RPC_URLS[3],
      42161: RPC_URLS[4],
    };
    const rpcUrl = rpcMap[chain] || RPC_URLS[0];
    const callData = "0x18160ddd" + "0".repeat(24) + pairAddr.slice(2).padStart(40, "0");
    let totalSupplyHex = "0x0";
    try {
      totalSupplyHex = await rpcCall(rpcUrl, "eth_call", [{ to: pairAddr, data: callData }, "latest"], rpcFetch, 10000);
    } catch (_) {
      // ignore rpc error
    }
    const totalSupply = BigInt(totalSupplyHex);
    const nowMs = Date.now();
    const createdMs = createdAt ? new Date(createdAt).getTime() : 0;
    const ageOk = nowMs - createdMs <= 365 * 24 * 60 * 60 * 1000;
    if (totalSupply > 0n && ageOk) {
      return {
        name: "Token and TGE",
        status: "pass",
        source: dexUrl,
        timestamp: ts,
        evidence: `${pairAddr} on ${chain}`,
      };
    }
    return {
      name: "Token and TGE",
      status: "warn",
      source: dexUrl,
      timestamp: ts,
      evidence: `${pairAddr} on ${chain}`,
    };
  } catch (e) {
    const msg = e.message.replace(/\s+/g, " ").trim();
    return {
      name: "Token and TGE",
      status: "unknown",
      source: dexUrl,
      timestamp: ts,
      evidence: msg,
    };
  }
}

/* CHECK 5 - Hidden costs */
export async function checkCosts(targetUrl, ctx) {
  const { html, now } = ctx;
  const ts = nowIso(now);
  const src = targetUrl;
  if (!html) {
    return { name: "Hidden costs", status: "unknown", source: src, timestamp: ts, evidence: "no html" };
  }
  const feeRe = /\b(fee|commission|tax|charge)\b\s*[:=]?\s*\d+(\.\d+)?\s*%/gi;
  const hiddenRe = /\bhidden\s+fee\b/i;
  const matches = [];
  let m;
  while ((m = feeRe.exec(html))) matches.push(m[0]);
  if (hiddenRe.test(html)) {
    return { name: "Hidden costs", status: "fail", source: src, timestamp: ts, evidence: "hidden fee" };
  }
  if (matches.length === 0) {
    return { name: "Hidden costs", status: "pass", source: src, timestamp: ts, evidence: "no fee found" };
  }
  let maxPct = 0;
  for (const txt of matches) {
    const num = parseFloat(txt.replace(/[^\d.]/g, ""));
    if (!isNaN(num) && num > maxPct) maxPct = num;
  }
  if (maxPct > 5) {
    return { name: "Hidden costs", status: "fail", source: src, timestamp: ts, evidence: matches.join(", ") };
  }
  return { name: "Hidden costs", status: "warn", source: src, timestamp: ts, evidence: matches.join(", ") };
}

export async function checkMarketing(targetUrl, ctx) {
  const ts = nowIso(ctx?.now);
  const name = CHECKS.find(c => c.id === "marketing").name;
  const source = targetUrl;
  const html = ctx?.html || "";
  const fetchFn = ctx?.fetchFn || safeFetch;

  const apyMatch = html.match(/(\d+(?:\.\d+)?)\s*%\s*APY/i);
  if (!apyMatch) {
    return { name, status: "unknown", source, timestamp: ts, evidence: "no APY claim found" };
  }
  const claimedApy = parseFloat(apyMatch[1]);

  let tokenName = "";
  try {
    const urlObj = new URL(targetUrl);
    tokenName = urlObj.hostname.split(".")[0];
  } catch {
    tokenName = "token";
  }

  const dexUrl = `https://api.dexscreener.com/latest/dex/search/?q=${encodeURIComponent(tokenName)}`;
  let pair24h = null;
  try {
    const text = await fetchText(dexUrl, fetchFn, 5000);
    const data = JSON.parse(text);
    if (data && Array.isArray(data.pairs) && data.pairs.length > 0) {
      pair24h = data.pairs[0]?.priceChange?.h24;
    }
  } catch {
    return { name, status: "unknown", source: dexUrl, timestamp: ts, evidence: "DexScreener error" };
  }

  if (pair24h === null || pair24h === undefined) {
    return { name, status: "fail", source: dexUrl, timestamp: ts, evidence: "heuristic: APY claim vs 24h price change (no on-chain data)" };
  }

  const diff = Math.abs(claimedApy - pair24h);
  const pctDiff = (diff / Math.max(Math.abs(claimedApy), 1)) * 100;

  let status = "pass";
  if (pctDiff > 30) {
    status = "fail";
  } else if (pctDiff > 10) {
    status = "warn";
  }

  return {
    name,
    status,
    source: dexUrl,
    timestamp: ts,
    evidence: `heuristic: APY claim vs 24h price change (claimed ${claimedApy}%, 24h ${pair24h}%)`
  };
}

export async function checkDomain(targetUrl, ctx) {
  const ts = nowIso(ctx?.now);
  const name = CHECKS.find(c => c.id === "domain").name;
  const fetchFn = ctx?.fetchFn || safeFetch;
  let hostname = "";
  try {
    hostname = new URL(targetUrl).hostname;
  } catch {
    hostname = targetUrl;
  }

  const rdapUrl = `https://rdap.org/domain/${hostname}`;
  let regDate = null;
  let sourceUsed = rdapUrl;

  try {
    const text = await fetchText(rdapUrl, fetchFn, 5000);
    const data = JSON.parse(text);
    if (Array.isArray(data.events)) {
      for (const ev of data.events) {
        if (ev.eventAction === "registration" && ev.eventDate) {
          regDate = new Date(ev.eventDate);
          break;
        }
      }
    }
  } catch {
    // rdap failed or no data
  }

  if (!regDate || isNaN(regDate.getTime())) {
    const crtUrl = `https://crt.sh/?q=${encodeURIComponent(hostname)}&output=json`;
    sourceUsed = crtUrl;
    try {
      const text = await fetchText(crtUrl, fetchFn, 5000);
      const data = JSON.parse(text);
      if (Array.isArray(data) && data.length > 0) {
        let earliest = Infinity;
        for (const item of data) {
          if (item.not_before) {
            const d = new Date(item.not_before).getTime();
            if (!isNaN(d) && d < earliest) {
              earliest = d;
            }
          }
        }
        if (earliest !== Infinity) {
          regDate = new Date(earliest);
        }
      }
    } catch {
      // crt.sh also failed
    }
  }

  if (!regDate || isNaN(regDate.getTime())) {
    return { name, status: "unknown", source: sourceUsed, timestamp: ts, evidence: "registration date not found" };
  }

  const nowTime = ctx?.now ? new Date(ctx.now).getTime() : Date.now();
  const diffDays = Math.floor((nowTime - regDate.getTime()) / (1000 * 60 * 60 * 24));

  let status = "fail";
  if (diffDays >= 365) {
    status = "pass";
  } else if (diffDays >= 30) {
    status = "warn";
  }

  return {
    name,
    status,
    source: sourceUsed,
    timestamp: ts,
    evidence: `${diffDays} days`
  };
}

export async function checkSocial(targetUrl, ctx) {
  const ts = nowIso(ctx?.now);
  const name = CHECKS.find(c => c.id === "social").name;
  const source = targetUrl;
  const html = ctx?.html;

  if (html === undefined || html === null) {
    return { name, status: "unknown", source, timestamp: ts, evidence: "empty context html" };
  }

  const links = findLinks(html);
  const socialDomains = ["twitter.com", "x.com", "discord.com", "discord.gg", "t.me", "telegram.org"];
  const foundLinks = new Set();

  for (const link of links) {
    try {
      const u = new URL(link);
      if (socialDomains.some(d => u.hostname.includes(d))) {
        foundLinks.add(link);
      }
    } catch {
      // ignore invalid
    }
  }

  if (foundLinks.size === 0) {
    return { name, status: "fail", source, timestamp: ts, evidence: "no social links found" };
  }

  const fetchFn = ctx?.fetchFn || safeFetch;
  let allOk = true;
  let platforms = new Set();

  for (const link of foundLinks) {
    try {
      try {
        const u = new URL(link);
        if (u.hostname.includes("twitter") || u.hostname.includes("x.com")) platforms.add("x");
        if (u.hostname.includes("discord")) platforms.add("discord");
        if (u.hostname.includes("t.me") || u.hostname.includes("telegram")) platforms.add("telegram");
      } catch {}

      const res = await fetchFn(link, { method: "HEAD" });
      if (!res.ok) {
        allOk = false;
      }
    } catch {
      allOk = false;
    }
  }

  let status = "pass";
  if (platforms.size < 2 || !allOk) {
    status = "warn";
  }

  return {
    name,
    status,
    source,
    timestamp: ts,
    evidence: `found ${platforms.size} platforms, allOk: ${allOk}`
  };
}

export async function checkFaucet(targetUrl, ctx) {
  const ts = nowIso(ctx?.now);
  const name = CHECKS.find(c => c.id === "faucet").name;
  const source = targetUrl;
  const html = ctx?.html || "";
  const fetchFn = ctx?.fetchFn || safeFetch;

  const links = findLinks(html);
  let faucetUrl = "";
  for (const l of links) {
    if (l.toLowerCase().includes("faucet")) {
      faucetUrl = l;
      break;
    }
  }

  if (!faucetUrl) {
    try {
      const u = new URL(targetUrl);
      faucetUrl = `${u.origin}/faucet`;
    } catch {
      faucetUrl = "";
    }
  }

  let faucetHtml = "";
  let faucetFetched = false;
  if (faucetUrl) {
    try {
      faucetHtml = await fetchText(faucetUrl, fetchFn, 5000);
      faucetFetched = true;
    } catch {
      // 404 or error
    }
  }

  if (faucetFetched) {
    const textLower = faucetHtml.toLowerCase();
    if (textLower.includes("free")) {
      return { name, status: "pass", source: faucetUrl, timestamp: ts, evidence: "faucet exists and states free" };
    } else {
      return { name, status: "warn", source: faucetUrl, timestamp: ts, evidence: "faucet exists but states a cost" };
    }
  }

  const requiresPayment = /pay|deposit|buy to (join|participate|start)/i.test(html);
  if (requiresPayment) {
    return { name, status: "fail", source, timestamp: ts, evidence: "site text requires upfront payment" };
  }

  return { name, status: "warn", source, timestamp: ts, evidence: "no faucet found" };
}

export async function checkPayout(targetUrl, ctx) {
  const ts = nowIso(ctx?.now);
  const name = CHECKS.find(c => c.id === "payout").name;
  const source = targetUrl;
  const html = ctx?.html || "";
  const rpcFetch = ctx?.rpcFetch || ctx?.fetchFn || safeFetch;

  const hashes = extractHashes(html);
  if (hashes.length === 0) {
    return { name, status: "unknown", source, timestamp: ts, evidence: "no transaction hash found" };
  }

  const txHash = hashes[0];
  let receipt = null;
  let usedRpc = "";

  for (const rpcUrl of RPC_URLS) {
    try {
      const res = await rpcCall(rpcUrl, "eth_getTransactionReceipt", [txHash], rpcFetch, 5000);
      if (res) {
        receipt = res;
        usedRpc = rpcUrl;
        break;
      }
    } catch {
      // try next rpc
    }
  }

  if (!receipt) {
    return { name, status: "fail", source, timestamp: ts, evidence: "no receipt found" };
  }

  if (receipt.status === "0x1") {
    return { name, status: "pass", source: usedRpc, timestamp: ts, evidence: "receipt confirmed" };
  } else {
    return { name, status: "warn", source: usedRpc, timestamp: ts, evidence: "receipt exists but status is 0x0" };
  }
}

export async function runChecks(targetUrl, { fetchFn = safeFetch, rpcFetch = fetchFn, now = Date.now(), lookup } = {}) {
  // Async gate: hostnames are resolved here, so a name that points at a
  // private address is blocked before any check fetches it. `lookup` is
  // an injectable resolver for hermetic tests (see isPublicUrlAsync).
  const gate = await isPublicUrlAsync(targetUrl, { lookup });
  const isPublic = gate.allowed;
  const ts = nowIso(now);

  if (!isPublic) {
    return CHECKS.map((c, idx) => {
      if (idx === 0) {
        return { id: c.id, name: c.name, status: "fail", source: targetUrl, timestamp: ts, evidence: "blocked by SSRF guard" };
      }
      return { id: c.id, name: c.name, status: "unknown", source: targetUrl, timestamp: ts, evidence: "blocked by SSRF guard" };
    });
  }

  let html = "";
  try {
    html = await fetchText(targetUrl, fetchFn, 5000);
  } catch {
    html = "";
  }

  const ctx = { fetchFn, rpcFetch, html, now };

  const results = [];
  const checkFns = [
    checkSite,
    checkTeam,
    checkContract,
    checkToken,
    checkCosts,
    checkMarketing,
    checkDomain,
    checkSocial,
    checkFaucet,
    checkPayout
  ];

  for (let i = 0; i < CHECKS.length; i++) {
    const fn = checkFns[i];
    try {
      const res = await fn(targetUrl, ctx);
      results.push({ ...res, id: CHECKS[i].id });
    } catch (err) {
      results.push({
        id: CHECKS[i].id,
        name: CHECKS[i].name,
        status: "unknown",
        source: targetUrl,
        timestamp: ts,
        evidence: "check execution error"
      });
    }
  }

  return results;
}
