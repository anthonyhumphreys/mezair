// Checkout can be closed while webhook reconciliation still uses these IDs.
// Allow a gradual rollout by interval, but never reuse a price for another plan.
export function compliancePriceIssues(vars) {
  const seen = new Set([
    vars.STRIPE_PRICE_SYNC_MONTHLY,
    vars.STRIPE_PRICE_SYNC_ANNUAL,
    vars.STRIPE_PRICE_TEAM_MONTHLY,
    vars.STRIPE_PRICE_TEAM_ANNUAL,
  ]);
  const issues = [];
  for (const name of ['STRIPE_PRICE_COMPLIANCE_MONTHLY', 'STRIPE_PRICE_COMPLIANCE_ANNUAL']) {
    const value = vars[name];
    if (value === undefined || value === '') continue;
    if (typeof value !== 'string' || !/^price_[A-Za-z0-9_]+$/.test(value)) {
      issues.push(`vars.${name} must be a Stripe price ID`);
    } else if (seen.has(value)) {
      issues.push(`vars.${name} must be unique across products and intervals`);
    }
    seen.add(value);
  }
  return issues;
}
