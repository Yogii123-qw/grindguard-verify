// Scoring utilities for GrindGuard v2. No external dependencies.

export const CHECK_WEIGHTS = {
  site: 10,
  team: 10,
  contract: 15,
  token: 15,
  costs: 10,
  marketing: 15,
  domain: 5,
  social: 5,
  faucet: 5,
  payout: 10,
};

/**
 * Convert a numeric score (0-100) to a verdict string.
 * @param {number} score
 * @returns {'SKIP'|'CAUTION'|'GRIND'}
 */
export function verdictForScore(score) {
  if (score <= 33) return 'SKIP';
  if (score <= 66) return 'CAUTION';
  return 'GRIND';
}

/**
 * Compute a score from a list of check results.
 *
 * @param {Array<{name:string,status:string}>} results - exactly 10 items.
 * @param {{fresh?:boolean, blocked?:boolean}} [options={}]
 * @returns {{
 *   score:number,
 *   verdict:string,
 *   capped:boolean,
 *   breakdown:Record<string,number>
 * }}
 *
 * @throws {Error} on invalid input.
 */
export function scoreChecks(
  results,
  { fresh = false, blocked = false } = {}
) {
  if (!Array.isArray(results) || results.length < 1 || results.length > 10) {
    throw new Error('Results array must contain between 1 and 10 items');
  }

  const allowedStatuses = new Set(['pass', 'warn', 'fail', 'unknown']);
  const breakdown = {};
  let total = 0;

  for (const item of results) {
    const { status } = item;
    const key = item.id || item.name;
    if (!Object.prototype.hasOwnProperty.call(CHECK_WEIGHTS, key)) {
      throw new Error(`Unknown check id: ${key}`);
    }
    if (!allowedStatuses.has(status)) {
      throw new Error(`Unknown status: ${status}`);
    }

    const weight = CHECK_WEIGHTS[key];
    let contribution;

    switch (status) {
      case 'pass':
        contribution = weight;
        break;
      case 'warn':
        contribution = weight * 0.5;
        break;
      case 'unknown':
        contribution = weight * 0.25;
        break;
      case 'fail':
        contribution = 0;
        break;
    }

    contribution = Number(contribution.toFixed(2));
    breakdown[key] = contribution;
    total += contribution;
  }

  const rawScore = Number(total.toFixed(2));
  let capped = false;
  let finalScore = rawScore;

  if ((fresh || blocked) && finalScore > 66) {
    finalScore = 66;
    capped = true;
  }

  finalScore = Number(finalScore.toFixed(2));

  return {
    score: finalScore,
    verdict: verdictForScore(finalScore),
    capped,
    breakdown,
  };
}
