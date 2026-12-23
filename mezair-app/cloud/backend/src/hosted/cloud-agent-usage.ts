import {
  isCloudAgentRoute,
  permitsWorkerLogin,
  type CloudAgentRoute,
  type EnvironmentLimitsResult,
} from '../../../contract/environment';
import { RpcFailure } from '../rpc';
import { getEntitlement, resolveHostedLimits } from './billing';
import { cloudAgentPlan, type CloudAgentPlan } from './cloud-agent-plan';
import { findBillingBySyncAccount } from './store';
import { stripeConfigured } from './stripe';

const CAPS = { maxTtlSeconds: 1800, maxConcurrent: 1 } as const;
export interface ManagedCapacity extends EnvironmentLimitsResult {
  term?: { plan: CloudAgentPlan; periodEnd: number; accessEnd: number };
  networkPolicy?: string[];
}

export function managedPolicy(
  env: Env,
): { routes: CloudAgentRoute[]; networkPolicy: string[] } | null {
  const routes = [...new Set(env.CLOUD_AGENTS_ROUTES?.split(',').map((v) => v.trim()) ?? [])];
  const networkPolicy = [
    ...new Set(env.CLOUD_AGENTS_ALLOWED_HOSTS?.split(',').map((v) => v.trim()) ?? []),
  ];
  if (
    !routes.length ||
    !routes.every(isCloudAgentRoute) ||
    !networkPolicy.length ||
    networkPolicy.length > 64 ||
    !networkPolicy.every(
      (host) =>
        host.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host),
    )
  )
    return null;
  try {
    const backend = new URL(env.MEZAIR_PUBLIC_API_URL ?? '');
    if (
      backend.protocol !== 'https:' ||
      backend.port ||
      backend.username ||
      backend.password ||
      !networkPolicy.includes(backend.hostname)
    )
      return null;
  } catch {
    return null;
  }
  const available = routes.filter((route) => permitsWorkerLogin(route, networkPolicy));
  return available.length ? { routes: available, networkPolicy } : null;
}

/** A compute-only add-on still needs a usable customer-funded route.
 * For existing accounts an operator can disable one route independently. */
export function enabledCloudAgentRoutes(
  env: Env,
  plan: CloudAgentPlan,
  routes: CloudAgentRoute[],
): CloudAgentRoute[] {
  return routes.filter(
    (route) =>
      route !== 'mezair-included' ||
      (plan.includedRequests > 0 && Boolean(env.CLOUD_AGENTS_OPENAI_KEY?.trim())),
  );
}

/** No Stripe network calls in the admission path. Only signed/reconciled paid
 * terms count. A free preview, an expired term or grace cannot fund compute.
 * The add-on is personal even when the base Sync seat is sponsored by a team. */
export async function managedCapacity(
  env: Env,
  sql: SqlStorage,
  accountId: string,
  now: number,
): Promise<ManagedCapacity> {
  if (env.MEZAIR_CLOUD_AGENTS_ENABLED !== 'true' || !env.MANAGED_PROVISIONER)
    throw new RpcFailure('forbidden', { reason: 'cloud-agents-disabled' });
  // Only the local test spike simulates capacity without a paid term.
  if (
    env.MEZAIR_DEV_SPIKE === 'true' &&
    env.HOSTED_BILLING_ENVIRONMENT === 'staging' &&
    env.HOSTED_BILLING_ENFORCEMENT === 'false'
  )
    return {
      ...CAPS,
      ...(env.CLOUD_AGENTS_ROUTES === 'codex-account'
        ? { routes: ['codex-account'] as CloudAgentRoute[] }
        : {}),
    };
  const plan = cloudAgentPlan(env);
  const policy = managedPolicy(env);
  const db = env.HOSTED_DB;
  if (
    !db ||
    !plan ||
    !policy ||
    env.HOSTED_BILLING_ENFORCEMENT !== 'true' ||
    !stripeConfigured(env)
  )
    throw new RpcFailure('unavailable', { reason: 'cloud-agents-unconfigured' });
  const billing = await findBillingBySyncAccount(db, accountId);
  if (!billing) throw new RpcFailure('forbidden', { reason: 'cloud-agents-subscription-required' });
  const base = await getEntitlement(db, billing, now, resolveHostedLimits(env), false);
  if (base.state !== 'active' || base.source !== 'subscription' || !base.accessUntil)
    throw new RpcFailure('forbidden', { reason: 'paid-sync-required' });
  const paid = await db
    .prepare(
      `SELECT paid_through FROM stripe_subscriptions
      WHERE billing_account_id = ? AND organization_id IS NULL AND plan_key = 'cloud_agents'
        AND interval = 'month' AND seat_quantity = 1 AND status IN ('active','past_due','canceled')
        AND has_paid_invoice = 1 AND paid_through > ? AND verified_at > 0 AND verified_at <= ?
      ORDER BY paid_through DESC LIMIT 1`,
    )
    .bind(billing.id, now, now)
    .first<{ paid_through: number }>();
  if (!paid || !Number.isSafeInteger(paid.paid_through) || paid.paid_through > now + 32 * 86400000)
    throw new RpcFailure('forbidden', { reason: 'cloud-agents-subscription-required' });
  const periodEnd = paid.paid_through;
  const accessEnd = Math.min(Date.parse(base.accessUntil), periodEnd);
  const routes = enabledCloudAgentRoutes(env, plan, policy.routes);
  if (!routes.length) throw new RpcFailure('unavailable', { reason: 'cloud-agents-no-routes' });
  const computeSecondsRemaining = Math.max(0, plan.computeSeconds - usedSeconds(sql, periodEnd));
  const includedRequestsRemaining = routes.includes('mezair-included')
    ? Math.max(0, plan.includedRequests - usedRequests(sql, periodEnd))
    : 0;
  return {
    maxTtlSeconds: Math.min(
      CAPS.maxTtlSeconds,
      computeSecondsRemaining,
      Math.max(0, Math.floor((accessEnd - now) / 1000)),
    ),
    maxConcurrent: CAPS.maxConcurrent,
    routes,
    networkPolicy: policy.networkPolicy,
    term: { plan, periodEnd, accessEnd },
    allowance: {
      computeSecondsRemaining,
      includedRequestsRemaining,
      ...(routes.includes('mezair-included') ? { includedModel: plan.model } : {}),
      resetsAt: new Date(periodEnd).toISOString(),
    },
  };
}

export function assertManagedRoute(caps: ManagedCapacity, route: unknown): void {
  if (!caps.routes) return;
  if (!isCloudAgentRoute(route) || !caps.routes.includes(route))
    throw new RpcFailure('forbidden', { reason: 'cloud-agent-route-disabled' });
  if (route === 'mezair-included' && !caps.allowance?.includedRequestsRemaining)
    throw new RpcFailure('quota-exceeded', { reason: 'included-requests-exhausted' });
}

function usedSeconds(sql: SqlStorage, periodEnd: number): number {
  return sql
    .exec<{ used: number }>(
      'SELECT COALESCE(SUM(seconds),0) AS used FROM cloud_compute WHERE period_end = ?',
      periodEnd,
    )
    .one().used;
}
function usedRequests(sql: SqlStorage, periodEnd: number): number {
  return sql
    .exec<{ used: number }>(
      "SELECT COUNT(*) AS used FROM cloud_inference WHERE period_end = ? AND state != 'rejected'",
      periodEnd,
    )
    .one().used;
}

/** Call in the same synchronous DO transaction as boot/attempt admission.
 * Unknown provider outcomes keep the full reservation. */
export function reserveCompute(
  sql: SqlStorage,
  caps: ManagedCapacity,
  id: string,
  seconds: number,
  now: number,
): void {
  if (!Number.isSafeInteger(seconds) || seconds < 60 || seconds > caps.maxTtlSeconds)
    throw new RpcFailure('forbidden', {
      reason: 'managed-ttl-exceeds-cap',
      maxTtlSeconds: caps.maxTtlSeconds,
    });
  if (!caps.term) return;
  const { plan, periodEnd, accessEnd } = caps.term;
  if (
    now + seconds * 1000 > accessEnd ||
    usedSeconds(sql, periodEnd) + seconds > plan.computeSeconds
  )
    throw new RpcFailure('quota-exceeded', { reason: 'managed-compute-exhausted' });
  sql.exec(
    'INSERT INTO cloud_compute(environment_id,period_end,started_at,seconds) VALUES (?,?,?,?)',
    id,
    periodEnd,
    now,
    seconds,
  );
  sql.exec('DELETE FROM cloud_compute WHERE period_end < ?', now - 90 * 86400000);
  sql.exec('DELETE FROM cloud_inference WHERE period_end < ?', now - 90 * 86400000);
}

export function settleCompute(sql: SqlStorage, id: string, now: number): void {
  // Only the latest boot can be proven stopped by this receipt.
  sql.exec(
    `UPDATE cloud_compute SET stopped_at = ?, seconds = MIN(seconds,MAX(1,CAST((? - started_at + 999)/1000 AS INTEGER)))
    WHERE id = (SELECT MAX(id) FROM cloud_compute WHERE environment_id = ?) AND stopped_at IS NULL`,
    now,
    now,
    id,
  );
}

export function reserveInference(
  sql: SqlStorage,
  caps: ManagedCapacity,
  attemptId: string,
  requestId: string,
  now: number,
): void {
  assertManagedRoute(caps, 'mezair-included');
  const term = caps.term;
  if (
    !term ||
    now >= term.accessEnd ||
    usedRequests(sql, term.periodEnd) >= term.plan.includedRequests
  )
    throw new RpcFailure('quota-exceeded', { reason: 'included-requests-exhausted' });
  // A three-minute window outlasts the two-minute upstream timeout. An
  // interrupted Worker cannot block a later request or give back its charge.
  sql.exec(
    "UPDATE cloud_inference SET state='unknown' WHERE state='reserved' AND created_at<=?",
    now - 180_000,
  );
  if (sql.exec("SELECT 1 FROM cloud_inference WHERE state='reserved' LIMIT 1").toArray().length)
    throw new RpcFailure('conflict', { reason: 'included-request-active' });
  if (
    sql
      .exec<{ n: number }>(
        'SELECT COUNT(*) AS n FROM cloud_inference WHERE created_at>?',
        now - 60_000,
      )
      .one().n >= 60
  )
    throw new RpcFailure('quota-exceeded', { reason: 'included-request-frequency' });
  const inserted = sql.exec(
    `INSERT INTO cloud_inference(request_id,attempt_id,period_end,created_at,state)
    VALUES(?,?,?,?,'reserved') ON CONFLICT(request_id) DO NOTHING`,
    requestId,
    attemptId,
    term.periodEnd,
    now,
  );
  if (!inserted.rowsWritten)
    throw new RpcFailure('conflict', { reason: 'duplicate-inference-request' });
}
