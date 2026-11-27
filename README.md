# GrindGuard v2

A verdict machine for airdrop and testnet programs, built for the SLAY HACKS 2026 hackathon.

## What it is

The user pastes a program URL, and the system runs ten live checks. No mock data is used: every check reads live public sources. The checks are:
1. Site reachable
2. Team presence
3. Contract verified
4. Token and TGE
5. Hidden costs
6. Marketing vs on-chain
7. Domain age
8. Social presence
9. Faucet and fees
10. Payout evidence

The system returns a verdict of GRIND (score 67 to 100), CAUTION (score 34 to 66), or SKIP (score 0 to 33), complete with evidence, source, and timestamp for every check.

## How to run locally

- `npm test`: Runs the node:test suite.
- `npm start`: Serves the application on port 3000, or the port specified in the PORT environment variable.

## How it works

- `lib/checks.js`: Runs the ten live checks.
- `lib/scoring.js`: Weights the checks. Weights sum to 100. A pass awards full weight, a warning awards half, an unknown awards a quarter, and a fail awards zero. Fresh programs and SSRF-blocked sites are capped at a maximum score of 66.
- `lib/llm.js`: Optionally writes a short AI explanation when the `GROQ_API_KEY` environment variable is set.
- `api/verify.js`: Handles POST requests to `/api/verify`.
- `api/health.js`: Handles GET requests to `/api/health`.

## Deploy

This repository is ready for Vercel (`vercel.json` included; serverless functions reside in the root `api/` directory). Set `GROQ_API_KEY` in the project settings only if you want AI explanations. The application works fully without it and reports `aiGenerated: false`.

## Honest limits

Checks read live public data. A target site can block a check. The marketing versus on-chain comparison is a heuristic. The verdict is a research guide, not financial advice.

## License

MIT (see LICENSE).
