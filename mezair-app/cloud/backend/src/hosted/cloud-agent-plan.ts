/** Private flat-rate add-on. One included request is a bounded Responses API call,
 * not a turn (tool use can require several calls). There are no paid overages. */
export interface CloudAgentPlan {
  price: string;
  monthlyPence: number;
  computeSeconds: number;
  includedRequests: number;
  model?: string;
}

function integer(value: string | undefined, min: number, max: number): number | null {
  if (!value || !/^(0|[1-9]\d*)$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}

export function cloudAgentPrice(env: Env): string | undefined {
  const price = env.STRIPE_PRICE_CLOUD_AGENTS_MONTHLY;
  return price &&
    /^price_[A-Za-z0-9_]+$/.test(price) &&
    ![
      env.STRIPE_PRICE_SYNC_MONTHLY,
      env.STRIPE_PRICE_SYNC_ANNUAL,
      env.STRIPE_PRICE_TEAM_MONTHLY,
      env.STRIPE_PRICE_TEAM_ANNUAL,
      env.STRIPE_PRICE_COMPLIANCE_MONTHLY,
      env.STRIPE_PRICE_COMPLIANCE_ANNUAL,
    ].includes(price)
    ? price
    : undefined;
}

export function cloudAgentPlan(env: Env): CloudAgentPlan | null {
  const price = cloudAgentPrice(env);
  const monthlyPence = integer(env.CLOUD_AGENTS_MONTHLY_PENCE, 1, 99_999_999);
  const computeSeconds = integer(env.CLOUD_AGENTS_COMPUTE_SECONDS, 60, 31 * 86400);
  const includedRequests = integer(env.CLOUD_AGENTS_INCLUDED_REQUESTS, 0, 1_000_000);
  const model = env.CLOUD_AGENTS_INCLUDED_MODEL;
  if (!price || !monthlyPence || !computeSeconds || includedRequests === null) return null;
  if (includedRequests && (!model || !/^[a-z0-9][a-z0-9.-]{0,95}$/.test(model))) return null;
  return {
    price,
    monthlyPence,
    computeSeconds,
    includedRequests,
    ...(includedRequests ? { model } : {}),
  };
}
