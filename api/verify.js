import { URL } from "node:url";
import { runChecks } from "../lib/checks.js";
import { scoreChecks } from "../lib/scoring.js";
import { synthesizeExplanation } from "../lib/llm.js";
import { createRateLimiter } from "../lib/security.js";

let deps = {
  runChecksFn: async (url) => {
    const checks = await runChecks(url);
    const { verdict, score } = scoreChecks(checks);
    return { verdict, score, checks };
  },
  synthesizeFn: synthesizeExplanation,
  limiter: createRateLimiter(),
};

export function __setDeps(newDeps) {
  deps = { ...deps, ...newDeps };
}

export default async function verifyHandler(req, res) {
  try {
    if (req.method !== "POST") {
      res.writeHead(405, {
        "Content-Type": "application/json",
        Allow: "POST",
      });
      res.end(JSON.stringify({ error: "Method not allowed" }));
      return;
    }

    const MAX_BODY_SIZE = 64 * 1024;
    const bodyChunks = [];
    let bodySize = 0;
    let tooLarge = false;

    for await (const chunk of req) {
      bodySize += chunk.length;
      if (bodySize > MAX_BODY_SIZE) {
        tooLarge = true;
        break;
      }
      bodyChunks.push(chunk);
    }
    const bodyData = Buffer.concat(bodyChunks).toString("utf-8");

    if (tooLarge) {
      res.writeHead(413, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Request body too large" }));
      return;
    }

    let body;
    try {
      body = JSON.parse(bodyData);
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON" }));
      return;
    }

    const { url } = body || {};
    if (typeof url !== "string" || url.trim() === "") {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Missing or invalid url" }));
      return;
    }

    try {
      new URL(url);
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Missing or invalid url" }));
      return;
    }

    const ip = req.socket?.remoteAddress || "unknown";
    const limitResult = deps.limiter.check(ip);
    if (!limitResult.allowed) {
      const retryAfterSec = limitResult.retryAfterMs
        ? Math.ceil(limitResult.retryAfterMs / 1000)
        : 60;
      res.writeHead(429, {
        "Content-Type": "application/json",
        "Retry-After": String(retryAfterSec),
      });
      res.end(JSON.stringify({ error: "Too many requests" }));
      return;
    }

    const result = await deps.runChecksFn(url);
    const synth = await deps.synthesizeFn(
      result.checks,
      result.verdict,
      result.score
    );

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        verdict: result.verdict,
        score: result.score,
        checks: result.checks,
        aiGenerated: synth.aiGenerated,
        aiExplanation: synth.aiExplanation,
      })
    );
  } catch {
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Internal server error" }));
    } else {
      res.end();
    }
  }
}
