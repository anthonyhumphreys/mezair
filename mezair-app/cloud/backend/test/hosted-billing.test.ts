import { PROTOCOL } from '../../contract/version';
import type { RpcResponse } from '../../contract/envelope';
import type { JobCreateResult, JobClaimResult } from '../../contract/jobs';
import type { EnvironmentLimitsResult, EnvironmentGetResult } from '../../contract/environment';
import { expectSuccess } from './helpers';
import {
  managedCapacity,
  reserveCompute,
  settleCompute,
  reserveInference,
} from '../src/hosted/cloud-agent-usage';
import { recordInference } from '../src/hosted/cloud-inference';
import { setSyncAccountLink } from '../src/hosted/store';
import { env, SELF, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { HostedEntitlement } from '../../contract/entitlements';
import { getOrCreateAdmittedBillingAccount } from '../src/hosted/admission';
import {
  getEntitlement,
  getEntitlementSnapshot,
  hostedPlanForPrice,
  latestOpenCheckout,
  recordCheckoutSession,
} from '../src/hosted/billing';
import type { HostedIdentity } from '../src/hosted/identity';
import { DEFAULT_HOSTED_LIMITS, PREVIEW_END_MS } from '../src/hosted/policy';
import { handleHostedRequest } from '../src/hosted/routes';
import { signHostedServiceRequest } from '../src/hosted/service-auth';
import {
  getBillingAccountByIdentity,
  getOrCreateBillingAccount,
  type BillingAccountRow,
} from '../src/hosted/store';
import migration0001 from '../migrations/hosted-billing/0001_init.sql?raw';
import migration0002 from '../migrations/hosted-billing/0002_billing.sql?raw';

const SERVICE_KEY_ID = 'test';
const SERVICE_SECRET = 'a'.repeat(32);
const SERVICE_AUDIENCE = 'mezair-hosted';
const WEBHOOK_SECRET = 'whsec_testfake0123456789';
const STRIPE_API = 'https://api.stripe.com';
const WORKOS_API = 'https://api.workos.com';
const WORKOS_API_KEY = 'sk_test_workos_fake';
const HOSTED_CLIENT_ID = 'client_hosted_test';
const DAY = 86_400_000;
const HOUR = 3_600_000;
const MONTHLY_PRICE = 'price_test_monthly';
const ANNUAL_PRICE = 'price_test_annual';
/** A fixed evaluation instant safely past the 2026-11-01 preview cutoff. */
const POST_PREVIEW = PREVIEW_END_MS + 30 * DAY;

const ENV_DEFAULTS: Record<string, string> = {
  HOSTED_BILLING_ENFORCEMENT: 'false',
  STRIPE_PRICE_CLOUD_AGENTS_MONTHLY: '',
  CLOUD_AGENTS_COMPUTE_SECONDS: '',
  CLOUD_AGENTS_INCLUDED_REQUESTS: '',
  CLOUD_AGENTS_INCLUDED_MODEL: '',
  CLOUD_AGENTS_MONTHLY_PENCE: '',
  CLOUD_AGENTS_CHECKOUT_ENABLED: '',
  CLOUD_AGENTS_ROUTES: '',
  CLOUD_AGENTS_OPENAI_KEY: '',
  CLOUD_AGENTS_ALLOWED_HOSTS: '',
  MEZAIR_PUBLIC_API_URL: 'https://backend.example.com/v1/',
  STRIPE_SECRET_KEY: 'sk_test_fake',
  STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
  WORKOS_API_KEY,
  HOSTED_WORKOS_CLIENT_ID: HOSTED_CLIENT_ID,
  HOSTED_BILLING_ENVIRONMENT: 'staging',
  HOSTED_CHECKOUT_ENABLED: 'true',
  HOSTED_ALLOW_EARLY_CHECKOUT: '',
  STRIPE_PRICE_COMPLIANCE_MONTHLY: '',
  STRIPE_PRICE_SYNC_MONTHLY: 'price_test_monthly',
  STRIPE_PRICE_SYNC_ANNUAL: 'price_test_annual',
  HOSTED_CHECKOUT_SUCCESS_URL: 'https://example.test/checkout/success',
  HOSTED_CHECKOUT_CANCEL_URL: 'https://example.test/checkout/cancel',
  HOSTED_PORTAL_RETURN_URL: 'https://example.test/account',
};

function hostedDb(): D1Database {
  const db = env.HOSTED_DB;
  if (db === undefined) throw new Error('HOSTED_DB binding missing in test env');
  return db;
}

function applyMigration(sql: string): Promise<unknown> {
  const statements = sql
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n')
    .split(';')
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
  const db = hostedDb();
  return db.batch(statements.map((statement) => db.prepare(statement)));
}

beforeEach(async () => {
  await applyMigration(migration0001);
  await applyMigration(migration0002);
  await fetch(`${WORKOS_API}/__workos-stub/reset`, { method: 'POST' });
  // Outbound Stripe calls are served by the miniflare outbound stub in
  // vitest.config.ts; reset its queue between tests.
  await fetch(`${STRIPE_API}/__stripe-stub/reset`, { method: 'POST' });
});

afterEach(async () => {
  // Restore any env mutations and prove every queued Stripe response was
  // consumed — a leftover means an expected provider call never happened.
  for (const [key, value] of Object.entries(ENV_DEFAULTS)) {
    (env as unknown as Record<string, string>)[key] = value;
  }
  vi.restoreAllMocks();
  const pending = (await (await fetch(`${STRIPE_API}/__stripe-stub/pending`)).json()) as {
    pending: unknown[];
  };
  expect(pending.pending).toEqual([]);
  const pendingWorkOS = (await (await fetch(`${WORKOS_API}/__workos-stub/pending`)).json()) as {
    pending: unknown[];
  };
  expect(pendingWorkOS.pending).toEqual([]);
});

function makeIdentity(tag: string): HostedIdentity {
  return { workosClientId: HOSTED_CLIENT_ID, workosUserId: `user_${tag}` };
}

function waitlistPath(email: string): string {
  const query = new URLSearchParams({
    state: 'approved',
    email: email.trim().toLowerCase(),
    limit: '10',
  });
  return `/user_management/waitlists/default/entries?${query.toString()}`;
}

async function stubWorkOS(
  method: string,
  path: string,
  body: unknown,
  status = 200,
): Promise<void> {
  const response = await fetch(`${WORKOS_API}/__workos-stub/enqueue`, {
    method: 'POST',
    body: JSON.stringify({ method, path, status, body }),
  });
  expect(response.status).toBe(200);
}

async function stubApprovedWaitlist(identity: HostedIdentity): Promise<void> {
  await stubWaitlist(identity, 'approved');
}

async function stubWaitlist(
  identity: HostedIdentity,
  state: 'approved' | 'pending',
): Promise<void> {
  const email = `${identity.workosUserId}@example.test`;
  await stubWorkOS('GET', `/user_management/users/${identity.workosUserId}`, {
    object: 'user',
    id: identity.workosUserId,
    email,
    email_verified: true,
  });
  await stubWorkOS('GET', waitlistPath(email), {
    object: 'list',
    data: [{ email, state }],
  });
}

async function admittedAccount(identity: HostedIdentity): Promise<BillingAccountRow> {
  await stubApprovedWaitlist(identity);
  const account = await getOrCreateAdmittedBillingAccount(env, hostedDb(), identity);
  if (account === null) throw new Error('The test WorkOS identity was not admitted.');
  return account;
}

/** Signs and POSTs a service request to an /internal/hosted/* route. */
async function signedHostedPost(
  path: string,
  body: unknown,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const payload = new TextEncoder().encode(JSON.stringify(body));
  const url = `https://spike.test${path}`;
  const headers = await signHostedServiceRequest(
    new Request(url, { method: 'POST' }),
    payload,
    { audience: SERVICE_AUDIENCE, keyId: SERVICE_KEY_ID, secret: SERVICE_SECRET },
    Date.now(),
  );
  const response = await SELF.fetch(new Request(url, { method: 'POST', headers, body: payload }));
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** Queues one canned Stripe API response on the miniflare outbound stub. */
async function stubStripe(
  method: string,
  path: string,
  body: unknown,
  status = 200,
): Promise<void> {
  const response = await fetch(`${STRIPE_API}/__stripe-stub/enqueue`, {
    method: 'POST',
    body: JSON.stringify({ method, path, status, body }),
  });
  expect(response.status).toBe(200);
}

async function signStripePayload(rawBody: string, timestampMs: number): Promise<string> {
  const seconds = Math.floor(timestampMs / 1000);
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(WEBHOOK_SECRET),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`${seconds}.${rawBody}`),
  );
  const hex = [...new Uint8Array(signature)].map((v) => v.toString(16).padStart(2, '0')).join('');
  return `t=${seconds},v1=${hex}`;
}

function stripeEvent(id: string, type: string, object: unknown): string {
  return JSON.stringify({ id, object: 'event', type, livemode: false, data: { object } });
}

function stripePrice(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'price_test_monthly',
    object: 'price',
    active: true,
    livemode: false,
    currency: 'gbp',
    unit_amount: 800,
    recurring: { interval: 'month', interval_count: 1 },
    ...overrides,
  };
}

async function postWebhook(
  rawBody: string,
  options: { header?: string | null; timestamp?: number } = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers = new Headers({ 'content-type': 'application/json' });
  const header =
    options.header === null
      ? null
      : (options.header ?? (await signStripePayload(rawBody, options.timestamp ?? Date.now())));
  if (header !== null) headers.set('stripe-signature', header);
  const response = await SELF.fetch('https://spike.test/v1/hosted/stripe-webhook', {
    method: 'POST',
    headers,
    body: rawBody,
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

function stripeSubscription(
  customer: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const id =
    typeof overrides['id'] === 'string'
      ? overrides['id']
      : `sub_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
  const periodStart =
    typeof overrides['current_period_start'] === 'number'
      ? overrides['current_period_start']
      : Math.floor(Date.now() / 1000) - 1_000;
  const periodEnd =
    typeof overrides['current_period_end'] === 'number'
      ? overrides['current_period_end']
      : Math.floor(Date.now() / 1000) + 30 * 86_400;
  return {
    id,
    object: 'subscription',
    status: 'active',
    customer,
    current_period_start: periodStart,
    current_period_end: periodEnd,
    cancel_at_period_end: false,
    items: {
      object: 'list',
      data: [
        {
          id: `si_${id}`,
          quantity: 1,
          current_period_start: periodStart,
          current_period_end: periodEnd,
          price: {
            id: 'price_test_monthly',
            recurring: { interval: 'month', interval_count: 1 },
          },
        },
      ],
    },
    ...overrides,
  };
}

function modernInvoice(subscriptionId: string, overrides: Record<string, unknown> = {}) {
  return {
    id: `in_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`,
    object: 'invoice',
    parent: {
      type: 'subscription_details',
      subscription_details: { subscription: subscriptionId },
    },
    billing_reason: 'subscription_cycle',
    status: 'paid',
    ...overrides,
  };
}

async function insertStripeCustomer(
  billingAccountId: string,
  stripeCustomerId: string,
): Promise<void> {
  await hostedDb()
    .prepare(
      'INSERT INTO stripe_customers (stripe_customer_id, billing_account_id, created_at) VALUES (?, ?, ?)',
    )
    .bind(stripeCustomerId, billingAccountId, Date.now())
    .run();
}

async function subscriptionRow(
  stripeSubscriptionId: string,
): Promise<Record<string, unknown> | null> {
  return hostedDb()
    .prepare('SELECT * FROM stripe_subscriptions WHERE stripe_subscription_id = ?')
    .bind(stripeSubscriptionId)
    .first<Record<string, unknown>>();
}

async function webhookRow(stripeEventId: string): Promise<Record<string, unknown> | null> {
  return hostedDb()
    .prepare('SELECT * FROM webhook_events WHERE stripe_event_id = ?')
    .bind(stripeEventId)
    .first<Record<string, unknown>>();
}

async function auditKinds(billingAccountId: string): Promise<string[]> {
  const { results } = await hostedDb()
    .prepare('SELECT kind FROM billing_audit WHERE billing_account_id = ? ORDER BY id')
    .bind(billingAccountId)
    .all<{ kind: string }>();
  return (results ?? []).map((row) => row.kind);
}

describe('stripe webhook signature gate', () => {
  it('processes a validly signed event and answers received', async () => {
    const result = await postWebhook(
      stripeEvent(`evt_${crypto.randomUUID()}`, 'account.updated', { id: 'acct_x' }),
    );
    expect(result.status).toBe(200);
    expect(result.body['received']).toBe(true);
  });

  it('rejects a tampered body, a stale timestamp, and a missing header', async () => {
    const eventId = `evt_${crypto.randomUUID()}`;
    const raw = stripeEvent(eventId, 'account.updated', { id: 'acct_y' });
    const signature = await signStripePayload(raw, Date.now());
    const tampered = await postWebhook(raw.replace('acct_y', 'acct_z'), {
      header: signature,
    });
    expect(tampered.status).toBe(401);

    const stale = await postWebhook(raw, { timestamp: Date.now() - 600_000 });
    expect(stale.status).toBe(401);

    const missing = await postWebhook(raw, { header: null });
    expect(missing.status).toBe(401);

    const goodHeader = await signStripePayload(raw, Date.now());
    const corrupted = goodHeader.slice(0, -2) + (goodHeader.endsWith('00') ? 'ff' : '00');
    const wrong = await postWebhook(raw, { header: corrupted });
    expect(wrong.status).toBe(401);
    // None of the rejected deliveries reached the inbox.
    expect(await webhookRow(eventId)).toBeNull();
  });

  it('answers 404 without HOSTED_DB and without STRIPE_WEBHOOK_SECRET', async () => {
    const selfHostEnv = {
      ACCOUNT: env.ACCOUNT,
      SESSIONS: env.SESSIONS,
      ARTIFACTS: env.ARTIFACTS,
      STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    } as Env;
    const noDb = await handleHostedRequest(
      new Request('https://selfhost.test/v1/hosted/stripe-webhook', {
        method: 'POST',
        body: '{}',
      }),
      selfHostEnv,
    );
    expect(noDb.status).toBe(404);

    env.STRIPE_WEBHOOK_SECRET = '';
    const noSecret = await postWebhook(
      stripeEvent(`evt_${crypto.randomUUID()}`, 'account.updated', {}),
      { header: null },
    );
    expect(noSecret.status).toBe(404);
  });
});

describe('checkout.session.completed', () => {
  it('records checkout completion without granting access before a paid invoice', async () => {
    const identity = makeIdentity(`co-${crypto.randomUUID()}`);
    const account = await getOrCreateBillingAccount(hostedDb(), identity);
    const customerId = `cus_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const sessionId = `cs_test_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    await hostedDb()
      .prepare(
        `INSERT INTO checkout_sessions
          (stripe_session_id, billing_account_id, plan_key, interval, status, created_at, completed_at)
         VALUES (?, ?, 'sync_personal', 'month', 'open', ?, NULL)`,
      )
      .bind(sessionId, account.id, Date.now())
      .run();

    const eventId = `evt_${crypto.randomUUID()}`;
    const completed = await postWebhook(
      stripeEvent(eventId, 'checkout.session.completed', {
        id: sessionId,
        object: 'checkout.session',
        status: 'complete',
        customer: customerId,
        subscription: 'sub_new_1',
        client_reference_id: account.id,
      }),
    );
    expect(completed.status).toBe(200);
    expect(completed.body['received']).toBe(true);

    const session = await hostedDb()
      .prepare('SELECT * FROM checkout_sessions WHERE stripe_session_id = ?')
      .bind(sessionId)
      .first<Record<string, unknown>>();
    expect(session?.['status']).toBe('complete');
    expect(session?.['completed_at']).toBeTypeOf('number');
    expect((await latestOpenCheckout(hostedDb(), account.id))?.stripe_session_id).toBe(sessionId);
    expect(
      await recordCheckoutSession(
        hostedDb(),
        'cs_other',
        account.id,
        'compliance',
        'month',
        Date.now() + 3600000,
      ),
    ).toBe(false);

    const customer = await hostedDb()
      .prepare('SELECT * FROM stripe_customers WHERE billing_account_id = ?')
      .bind(account.id)
      .first<Record<string, unknown>>();
    expect(customer?.['stripe_customer_id']).toBe(customerId);
    const kinds = await auditKinds(account.id);
    expect(kinds).toContain('checkout.completed');
    const entitlement = await getEntitlement(
      hostedDb(),
      account,
      POST_PREVIEW,
      DEFAULT_HOSTED_LIMITS,
      false,
    );
    expect(entitlement).toMatchObject({
      state: 'restricted',
      source: 'none',
      reason: 'subscription-required',
    });
    const mirror = await postWebhook(
      stripeEvent(
        `evt_${crypto.randomUUID()}`,
        'customer.subscription.created',
        stripeSubscription(customerId, { id: 'sub_new_1' }),
      ),
    );
    expect(mirror.status).toBe(200);
    expect(await latestOpenCheckout(hostedDb(), account.id)).toBeNull();
  });

  it('expires an open checkout session on checkout.session.expired', async () => {
    const identity = makeIdentity(`exp-${crypto.randomUUID()}`);
    const account = await getOrCreateBillingAccount(hostedDb(), identity);
    const sessionId = `cs_test_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const now = Date.now();
    await hostedDb()
      .prepare(
        `INSERT INTO checkout_sessions
          (stripe_session_id, billing_account_id, plan_key, interval, status, created_at)
         VALUES (?, ?, 'sync_personal', 'month', 'open', ?)`,
      )
      .bind(sessionId, account.id, now)
      .run();
    const result = await postWebhook(
      stripeEvent(`evt_${crypto.randomUUID()}`, 'checkout.session.expired', {
        id: sessionId,
        object: 'checkout.session',
        status: 'expired',
        customer: null,
        subscription: null,
        client_reference_id: null,
      }),
    );
    expect(result.status).toBe(200);
    const row = await hostedDb()
      .prepare('SELECT status FROM checkout_sessions WHERE stripe_session_id = ?')
      .bind(sessionId)
      .first<{ status: string }>();
    expect(row?.status).toBe('expired');
    expect(await auditKinds(account.id)).toContain('checkout.expired');
  });

  it('fails the event for an unknown client_reference_id', async () => {
    const eventId = `evt_${crypto.randomUUID()}`;
    const result = await postWebhook(
      stripeEvent(eventId, 'checkout.session.completed', {
        id: 'cs_test_unknown',
        object: 'checkout.session',
        status: 'complete',
        customer: 'cus_ghost',
        client_reference_id: 'bill_doesnotexist',
      }),
    );
    expect(result.status).toBe(200);
    const row = await webhookRow(eventId);
    expect(row?.['status']).toBe('failed');
  });
});

describe('subscription lifecycle webhooks', () => {
  it('upserts subscription state verbatim and cancels on deleted', async () => {
    const identity = makeIdentity(`sub-${crypto.randomUUID()}`);
    const account = await getOrCreateBillingAccount(hostedDb(), identity);
    const customerId = `cus_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    await insertStripeCustomer(account.id, customerId);

    const sub = stripeSubscription(customerId);
    const created = await postWebhook(
      stripeEvent(`evt_${crypto.randomUUID()}`, 'customer.subscription.created', sub),
    );
    expect(created.status).toBe(200);
    let row = await subscriptionRow(sub['id'] as string);
    expect(row).not.toBeNull();
    expect(row?.['status']).toBe('active');
    expect(row?.['billing_account_id']).toBe(account.id);
    expect(row?.['interval']).toBe('month');
    expect(row?.['has_paid_invoice']).toBe(0);

    // Move verified_at backwards so the next upsert provably advances it.
    const earlier = (row?.['verified_at'] as number) - 60_000;
    await hostedDb()
      .prepare('UPDATE stripe_subscriptions SET verified_at = ? WHERE stripe_subscription_id = ?')
      .bind(earlier, sub['id'])
      .run();
    const periodEnd = Math.floor(Date.now() / 1000) + 60 * 86_400;
    const updated = await postWebhook(
      stripeEvent(
        `evt_${crypto.randomUUID()}`,
        'customer.subscription.updated',
        stripeSubscription(customerId, {
          id: sub['id'],
          status: 'past_due',
          current_period_end: periodEnd,
          cancel_at_period_end: true,
        }),
      ),
    );
    expect(updated.status).toBe(200);
    row = await subscriptionRow(sub['id'] as string);
    expect(row?.['status']).toBe('past_due');
    expect(row?.['cancel_at_period_end']).toBe(1);
    expect(row?.['current_period_end']).toBe(periodEnd * 1000);
    expect(row?.['verified_at'] as number).toBeGreaterThan(earlier);

    const deleted = await postWebhook(
      stripeEvent(
        `evt_${crypto.randomUUID()}`,
        'customer.subscription.deleted',
        stripeSubscription(customerId, { id: sub['id'], status: 'canceled' }),
      ),
    );
    expect(deleted.status).toBe(200);
    row = await subscriptionRow(sub['id'] as string);
    expect(row?.['status']).toBe('canceled');
    expect(await auditKinds(account.id)).toContain('subscription.deleted');
  });

  it('processes events for unknown customers without side-effects', async () => {
    const eventId = `evt_${crypto.randomUUID()}`;
    const result = await postWebhook(
      stripeEvent(
        eventId,
        'customer.subscription.created',
        stripeSubscription(`cus_stray_${crypto.randomUUID().slice(0, 8)}`),
      ),
    );
    expect(result.status).toBe(200);
    expect(result.body['received']).toBe(true);
    const row = await webhookRow(eventId);
    expect(row?.['status']).toBe('processed');
    const audit = await hostedDb()
      .prepare(
        "SELECT kind FROM billing_audit WHERE kind = 'subscription.ignored-unknown-customer'",
      )
      .all<{ kind: string }>();
    expect((audit.results ?? []).length).toBeGreaterThan(0);
  });

  it('dedupes redelivered event ids without double side-effects', async () => {
    const identity = makeIdentity(`dup-${crypto.randomUUID()}`);
    const account = await getOrCreateBillingAccount(hostedDb(), identity);
    const customerId = `cus_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    await insertStripeCustomer(account.id, customerId);
    const sub = stripeSubscription(customerId, { status: 'active' });
    const eventId = `evt_${crypto.randomUUID()}`;
    const raw = stripeEvent(eventId, 'customer.subscription.updated', sub);

    const first = await postWebhook(raw);
    expect(first.status).toBe(200);
    const again = await postWebhook(raw);
    expect(again.status).toBe(200);
    expect(again.body['duplicate']).toBe(true);

    const count = await hostedDb()
      .prepare('SELECT COUNT(*) AS n FROM stripe_subscriptions WHERE stripe_subscription_id = ?')
      .bind(sub['id'])
      .first<{ n: number }>();
    expect(count?.n).toBe(1);
    const event = await webhookRow(eventId);
    expect(event?.['attempts']).toBe(1);
  });
});

describe('invoice webhooks', () => {
  async function seedSubscription(
    overrides: {
      status?: string;
      hasPaidInvoice?: number;
      firstFailedRenewalAt?: number | null;
    } = {},
  ): Promise<{ account: BillingAccountRow; subscriptionId: string; customerId: string }> {
    const identity = makeIdentity(`inv-${crypto.randomUUID()}`);
    const account = await getOrCreateBillingAccount(hostedDb(), identity);
    const customerId = `cus_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    await insertStripeCustomer(account.id, customerId);
    const subscriptionId = `sub_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const now = Date.now();
    const currentPeriodEnd = now + 30 * DAY;
    const hasPaidInvoice = overrides.hasPaidInvoice ?? 0;
    await hostedDb()
      .prepare(
        `INSERT INTO stripe_subscriptions
          (stripe_subscription_id, stripe_customer_id, billing_account_id,
           status, plan_key, interval, current_period_end, paid_through,
           paid_seat_quantity, cancel_at_period_end, has_paid_invoice,
           first_failed_renewal_at, verified_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'sync_personal', 'month', ?, ?, 1, 0, ?, ?, ?, ?, ?)`,
      )
      .bind(
        subscriptionId,
        customerId,
        account.id,
        overrides.status ?? 'active',
        currentPeriodEnd,
        hasPaidInvoice === 1 ? currentPeriodEnd : null,
        hasPaidInvoice,
        overrides.firstFailedRenewalAt ?? null,
        now,
        now,
        now,
      )
      .run();
    return { account, subscriptionId, customerId };
  }

  it('requires both a paid base and a separately paid add-on, fences retries and reconciles term usage', async () => {
    const { account, customerId, subscriptionId } = await seedSubscription({ hasPaidInvoice: 1 });
    const accountId = 'test-' + crypto.randomUUID();
    await setSyncAccountLink(hostedDb(), account.id, accountId);
    const addOnId = 'sub_' + crypto.randomUUID().replaceAll('-', '');
    const price = 'price_private_agents';
    const checkout = () =>
      signedHostedPost('/internal/hosted/checkout', {
        workosUserId: account.workos_user_id,
        workosClientId: account.workos_client_id,
        interval: 'month',
        planKey: 'cloud_agents',
      });
    expect((await checkout()).status).toBe(503);
    Object.assign(env, {
      HOSTED_BILLING_ENFORCEMENT: 'true',
      STRIPE_PRICE_CLOUD_AGENTS_MONTHLY: price,
      CLOUD_AGENTS_COMPUTE_SECONDS: '600',
      CLOUD_AGENTS_INCLUDED_REQUESTS: '2',
      CLOUD_AGENTS_INCLUDED_MODEL: 'model-test',
      CLOUD_AGENTS_MONTHLY_PENCE: '123',
      CLOUD_AGENTS_CHECKOUT_ENABLED: 'true',
      CLOUD_AGENTS_ROUTES: 'mezair-included',
      CLOUD_AGENTS_OPENAI_KEY: 'test-only',
      CLOUD_AGENTS_ALLOWED_HOSTS: 'backend.example.com',
    });
    // No Stripe requests are stubbed yet. A compute-only plan requires
    // a customer-funded route. A sold bundle requires its own funded route.
    Object.assign(env, { CLOUD_AGENTS_INCLUDED_REQUESTS: '0' });
    expect((await checkout()).status).toBe(503);
    Object.assign(env, {
      CLOUD_AGENTS_INCLUDED_REQUESTS: '2',
      CLOUD_AGENTS_ROUTES: 'codex-account',
    });
    expect((await checkout()).status).toBe(503);
    Object.assign(env, {
      CLOUD_AGENTS_ROUTES: 'mezair-included,codex-account',
      CLOUD_AGENTS_OPENAI_KEY: '  ',
    });
    expect((await checkout()).status).toBe(503);
    Object.assign(env, {
      CLOUD_AGENTS_ROUTES: 'mezair-included',
      CLOUD_AGENTS_OPENAI_KEY: 'test-only',
    });
    expect(hostedPlanForPrice(env, price, 'year', 1)).toBe('unsupported');
    expect(hostedPlanForPrice(env, price, 'month', 2)).toBe('unsupported');
    expect(
      hostedPlanForPrice({ ...env, STRIPE_PRICE_SYNC_MONTHLY: price }, price, 'month', 1),
    ).toBe('unsupported');
    await stubStripe('GET', '/v1/prices/' + price, {
      id: price,
      active: true,
      livemode: false,
      currency: 'gbp',
      unit_amount: 123,
      recurring: { interval: 'month', interval_count: 1 },
    });
    await stubStripe('POST', '/v1/checkout/sessions', {
      id: 'cs_addon',
      status: 'open',
      customer: customerId,
      url: 'https://checkout.stripe.com/test',
    });
    expect((await checkout()).status).toBe(200);
    const stub = env.ACCOUNT.get(env.ACCOUNT.idFromName(accountId));
    const capacity = () =>
      runInDurableObject(stub, async (_, state) =>
        managedCapacity(env, state.storage.sql, accountId, Date.now()),
      );
    await expect(capacity()).rejects.toThrow('forbidden');
    const invoice = modernInvoice(addOnId, { id: 'in_agents' });
    const sub = stripeSubscription(customerId, {
      id: addOnId,
      latest_invoice: { id: invoice.id, status: 'paid' },
    });
    (sub.items as { data: { price: { id: string } }[] }).data[0].price.id = price;
    // First delivery may precede the subscription event. Resolve the owner,
    // then re-read latest_invoice before crediting the paid term.
    await stubStripe('GET', '/v1/subscriptions/' + addOnId, sub);
    await stubStripe('GET', '/v1/subscriptions/' + addOnId, sub);
    const event = stripeEvent('evt_' + crypto.randomUUID(), 'invoice.paid', invoice);
    expect((await postWebhook(event)).status).toBe(200);
    expect(await subscriptionRow(addOnId)).toMatchObject({
      plan_key: 'cloud_agents',
      has_paid_invoice: 1,
    });
    const caps = await capacity();
    expect(caps).toMatchObject({
      maxTtlSeconds: 600,
      maxConcurrent: 1,
      allowance: {
        computeSecondsRemaining: 600,
        includedRequestsRemaining: 2,
        includedModel: 'model-test',
      },
    });
    const now = Date.now();
    await runInDurableObject(stub, (_, state) => {
      const sql = state.storage.sql;
      reserveCompute(sql, caps, 'boot1', 500, now);
      expect(() => reserveCompute(sql, caps, 'boot2', 101, now)).toThrow('quota-exceeded');
      settleCompute(sql, 'boot1', now + 20501);
      settleCompute(sql, 'boot1', now + 23000);
      reserveCompute(sql, caps, 'boot1', 579, now + 21000);
      reserveInference(sql, caps, 'attempt', 'a', now);
      expect(() => reserveInference(sql, caps, 'attempt', 'a', now)).toThrow('conflict');
      expect(() => reserveInference(sql, caps, 'attempt', 'b', now)).toThrow('conflict');
      recordInference(sql, 'a', { state: 'unknown' });
      reserveInference(sql, caps, 'attempt', 'b', now);
      expect(() => reserveInference(sql, caps, 'attempt', 'c', now)).toThrow('quota-exceeded');
      recordInference(sql, 'b', { state: 'rejected' });
      reserveInference(sql, caps, 'attempt', 'c', now);
      recordInference(sql, 'c', { state: 'completed', input: 77, output: 9 });
    });
    expect((await postWebhook(event)).status).toBe(200);
    expect(await capacity()).toMatchObject({
      maxTtlSeconds: 0,
      allowance: { includedRequestsRemaining: 0 },
    });
    await hostedDb()
      .prepare('UPDATE stripe_subscriptions SET paid_through=? WHERE stripe_subscription_id=?')
      .bind(now + 31 * DAY, addOnId)
      .run();
    expect((await capacity()).allowance?.includedRequestsRemaining).toBe(2);
    await hostedDb()
      .prepare('UPDATE stripe_subscriptions SET paid_through=? WHERE stripe_subscription_id=?')
      .bind(now - 1, subscriptionId)
      .run();
    await expect(capacity()).rejects.toThrow('forbidden');
  });

  it('ties paid worker admission and included inference to the approved runtime, enrollment and attempt', async () => {
    const { account, customerId } = await seedSubscription({ hasPaidInvoice: 1 });
    const accountId = 'test-' + crypto.randomUUID();
    await setSyncAccountLink(hostedDb(), account.id, accountId);
    const now = Date.now(),
      end = now + DAY;
    await hostedDb()
      .prepare(
        `INSERT INTO stripe_subscriptions
      (stripe_subscription_id,stripe_customer_id,billing_account_id,status,plan_key,interval,
       current_period_end,paid_through,paid_seat_quantity,cancel_at_period_end,has_paid_invoice,
       verified_at,created_at,updated_at)
      VALUES (?,?,?,'active','cloud_agents','month',?,?,1,0,1,?,?,?)`,
      )
      .bind('sub_' + crypto.randomUUID(), customerId, account.id, end, end, now, now, now)
      .run();
    const bindings = {
      HOSTED_BILLING_ENFORCEMENT: 'true',
      STRIPE_PRICE_CLOUD_AGENTS_MONTHLY: 'price_private_agents',
      CLOUD_AGENTS_COMPUTE_SECONDS: '600',
      CLOUD_AGENTS_INCLUDED_REQUESTS: '2',
      CLOUD_AGENTS_INCLUDED_MODEL: 'model-test',
      CLOUD_AGENTS_MONTHLY_PENCE: '123',
      CLOUD_AGENTS_ROUTES: 'mezair-included',
      CLOUD_AGENTS_OPENAI_KEY: 'test-only',
      CLOUD_AGENTS_ALLOWED_HOSTS: 'backend.example.com',
      MEZAIR_PUBLIC_API_URL: 'https://backend.example.com',
    };
    const stub = env.ACCOUNT.get(env.ACCOUNT.idFromName(accountId));
    await runInDurableObject(stub, (instance) => {
      Object.assign((instance as unknown as { env: Env }).env, bindings);
    });
    const environmentId = 'remote-' + crypto.randomUUID();
    const workerId = 'enr-worker';
    function headers(worker: boolean) {
      const headers = new Headers({
        'content-type': 'application/json',
        'x-mezair-account': accountId,
        'x-mezair-enrollment': worker ? workerId : 'enr-source',
        'x-mezair-enrollment-class': worker ? 'ephemeral' : 'device',
      });
      if (worker) headers.set('x-mezair-environment-id', environmentId);
      return headers;
    }
    async function call(operation: string, params: unknown, worker = false) {
      const response = await stub.fetch('https://internal.mezair/v1/rpc', {
        method: 'POST',
        headers: headers(worker),
        body: JSON.stringify({
          protocol: PROTOCOL,
          requestId: crypto.randomUUID(),
          operation,
          params,
        }),
      });
      return { status: response.status, body: (await response.json()) as RpcResponse };
    }
    async function ok<T = unknown>(operation: string, params: unknown, worker = false) {
      return expectSuccess<T>(await call(operation, params, worker));
    }
    const limits = () => ok<EnvironmentLimitsResult>('environment.limits', {});
    expect(await limits()).toMatchObject({
      availableSlots: 1,
      maxTtlSeconds: 600,
      routes: ['mezair-included'],
    });
    const base = {
      workspaceDefinitionRevision: 'ws',
      repositories: [],
      bootstrapDigest: 'none',
      configVersions: {},
    };
    const provision = {
      requestId: crypto.randomUUID(),
      payloadHash: 'a'.repeat(64),
      kind: 'provision-environment',
      requestedTarget: {
        kind: 'auto',
        requirements: { capabilities: ['provision:mezair-managed'] },
      },
      inputManifest: {
        ...base,
        provider: 'mezair',
        model: 'none',
        inputs: {
          provider: 'mezair-managed',
          ttlSeconds: 300,
          environmentId,
          hostedRemoteChat: true,
          cloudAgentRoute: 'mezair-included',
        },
      },
    };
    expect(
      (
        await call('job.create', {
          ...provision,
          inputManifest: {
            ...provision.inputManifest,
            inputs: { ...provision.inputManifest.inputs, cloudAgentRoute: 'openai-api' },
          },
        })
      ).body,
    ).toMatchObject({ error: { details: { reason: 'cloud-agent-route-disabled' } } });
    await ok('environment.bootstrap', {
      environmentId,
      payload: 'mezair-ec-AAAAA-BBBBB-CCCCC-DDDDD',
    });
    const created = await ok<JobCreateResult>('job.create', provision);
    const sweep = () =>
      stub
        .fetch('https://internal.mezair/internal/sweep', { method: 'POST' })
        .then((r) => r.text());
    await sweep();
    expect((await ok<JobCreateResult>('job.create', provision)).job.id).toBe(created.job.id);
    const { environment } = await ok<EnvironmentGetResult>('environment.get', { environmentId });
    expect(environment.handle?.providerRef).toMatch(/^remote-/);
    expect(environment.handle?.providerRef).not.toBe(environmentId);
    expect(environment.handle?.cloudAgentRoute).toBe('mezair-included');
    expect(await limits()).toMatchObject({ availableSlots: 0, maxTtlSeconds: 300 });
    await ok(
      'device.policy.publish',
      { worker: { allowJobs: true, allowedSources: ['same-account'], maxConcurrentJobs: 1 } },
      true,
    );
    await ok('worker.connect', {}, true);
    const report = {
      environmentId,
      provider: 'mezair-managed',
      state: 'enrolled',
      enrollmentId: workerId,
    };
    expect(
      (await call('environment.report', { ...report, handle: { providerRef: 'other' } }, true))
        .body,
    ).toMatchObject({ error: { details: { reason: 'managed-environment-read-only' } } });
    await ok('environment.report', report, true);
    const publish = (...caps: string[]) =>
      ok(
        'worker.capabilities.publish',
        { os: 'linux', arch: 'x64', capabilities: ['sealed-results-only/v1', ...caps] },
        true,
      );
    await publish();
    const start = (provider = 'codex', model = 'model-test') => ({
      requestId: crypto.randomUUID(),
      payloadHash: 'b'.repeat(64),
      kind: 'start-session',
      requestedTarget: { kind: 'device', enrollmentId: workerId },
      inputManifest: {
        ...base,
        provider,
        model,
        inputs: { workspaceId: 'ws', cloudAgentRoute: 'mezair-included' },
      },
      sealedInputs: {
        enc: 'aes-256-gcm',
        nonce: btoa('0123456789ab'),
        ct: btoa('sealed-task-inputs-payload'),
      },
    });
    expect((await call('job.create', start('devin'))).body).toMatchObject({
      error: { details: { reason: 'cloud-provider-retired' } },
    });
    const { job } = await ok<JobCreateResult>('job.create', start());
    expect((await call('job.claim', { jobId: job.id }, true)).body).toMatchObject({
      error: { details: { reason: 'cloud-agent-runtime-required' } },
    });
    await publish('cloud-agent-runtime/v1');
    const bad = await ok<JobCreateResult>('job.create', start('codex', 'wrong-model'));
    expect((await call('job.claim', { jobId: bad.job.id }, true)).body).toMatchObject({
      error: { details: { reason: 'cloud-agent-route-mismatch' } },
    });
    const { attempt } = await ok<JobClaimResult>('job.claim', { jobId: job.id }, true);
    const requestId = crypto.randomUUID();
    const infer = (id: string, worker = true, fence = attempt.fence) =>
      stub.fetch('https://internal.mezair/v1/cloud-agents/responses', {
        method: 'POST',
        headers: headers(worker),
        body: JSON.stringify({
          requestId: id,
          attemptId: attempt.id,
          fence,
          body: { model: 'model-test', stream: true, input: 'simulated input' },
        }),
      });
    expect((await infer(requestId, false)).ok).toBe(false);
    expect((await infer(requestId, true, attempt.fence + 1)).ok).toBe(false);
    expect((await limits()).allowance?.includedRequestsRemaining).toBe(2);
    const first = await infer(requestId);
    expect(await first.text()).toContain('response.completed');
    expect(first.headers.get('authorization')).toBeNull();
    expect((await infer(requestId)).status).toBe(409);
    expect((await limits()).allowance?.includedRequestsRemaining).toBe(1);
    await runInDurableObject(stub, (_, state) => {
      const ledger = state.storage.sql.exec('SELECT * FROM cloud_inference').one();
      expect(ledger).toMatchObject({ state: 'completed', input_tokens: 8, output_tokens: 3 });
      expect(JSON.stringify(ledger)).not.toContain('simulated input');
    });
    await ok('job.cancel', { jobId: job.id });
    expect((await infer(crypto.randomUUID())).ok).toBe(false);
    expect((await limits()).allowance?.includedRequestsRemaining).toBe(1);
    await ok('environment.reap', { environmentId });
    await sweep();
    expect((await limits()).maxTtlSeconds).toBeGreaterThan(300);
  });

  it('separates paid Compliance from Sync, including expired and unpaid records', async () => {
    const { account, subscriptionId } = await seedSubscription({ hasPaidInvoice: 1 });
    const snapshot = (now = Date.now()) =>
      getEntitlementSnapshot(hostedDb(), account, now, DEFAULT_HOSTED_LIMITS, false);
    expect((await snapshot()).complianceAccess).toBe('sync');
    env.STRIPE_PRICE_COMPLIANCE_MONTHLY = 'price_compliance';
    expect(hostedPlanForPrice(env, 'price_compliance', 'month', 1)).toBe('compliance');
    expect(hostedPlanForPrice(env, 'price_compliance', 'year', 1)).toBe('unsupported');
    expect(hostedPlanForPrice(env, 'price_compliance', 'month', 2)).toBe('unsupported');
    const conflict = { ...env, STRIPE_PRICE_SYNC_MONTHLY: 'price_compliance' };
    expect(hostedPlanForPrice(conflict, 'price_compliance', 'month', 1)).toBe('unsupported');
    await hostedDb()
      .prepare(
        "UPDATE stripe_subscriptions SET plan_key = 'compliance' WHERE stripe_subscription_id = ?",
      )
      .bind(subscriptionId)
      .run();
    expect(await snapshot()).toMatchObject({
      complianceAccess: 'standalone',
      entitlement: { capabilities: { syncWrite: false, meshSubmit: false } },
    });
    const end = Date.now() + DAY;
    await hostedDb()
      .prepare('UPDATE stripe_subscriptions SET paid_through = ? WHERE stripe_subscription_id = ?')
      .bind(end, subscriptionId)
      .run();
    expect((await snapshot(end - 1)).complianceAccess).toBe('standalone');
    expect(await snapshot(end)).toMatchObject({
      complianceAccess: null,
      complianceArchiveUntil: end + 30 * DAY,
      complianceTeamArchiveUntil: null,
    });
    await hostedDb()
      .prepare("UPDATE stripe_subscriptions SET status = 'unpaid' WHERE stripe_subscription_id = ?")
      .bind(subscriptionId)
      .run();
    expect((await snapshot(end + 30 * DAY - 1)).complianceArchiveUntil).toBe(end + 30 * DAY);
    expect((await snapshot(end + 30 * DAY)).complianceArchiveUntil).toBeNull();
    await hostedDb()
      .prepare(
        'UPDATE stripe_subscriptions SET has_paid_invoice = 0 WHERE stripe_subscription_id = ?',
      )
      .bind(subscriptionId)
      .run();
    expect((await snapshot(end)).complianceArchiveUntil).toBeNull();
    expect((await snapshot()).complianceAccess).toBeNull();
  });

  it.each(['sync', 'standalone'])(
    'activates %s access after a fully discounted paid invoice',
    async (product) => {
      if (product === 'standalone') {
        env.STRIPE_PRICE_SYNC_MONTHLY = 'price_other';
        env.STRIPE_PRICE_COMPLIANCE_MONTHLY = MONTHLY_PRICE;
      }
      const identity = makeIdentity(`invoice-refetch-${crypto.randomUUID()}`);
      const account = await getOrCreateBillingAccount(hostedDb(), identity);
      const customerId = `cus_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
      const subscriptionId = `sub_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
      await insertStripeCustomer(account.id, customerId);
      const invoice = modernInvoice(subscriptionId, {
        billing_reason: 'subscription_create',
        amount_due: 0,
        amount_paid: 0,
      });
      const provider = stripeSubscription(customerId, {
        id: subscriptionId,
        latest_invoice: { id: invoice.id, status: 'paid' },
      });
      await stubStripe('GET', `/v1/subscriptions/${subscriptionId}`, provider);
      await stubStripe('GET', `/v1/subscriptions/${subscriptionId}`, provider);

      const result = await postWebhook(
        stripeEvent(`evt_${crypto.randomUUID()}`, 'invoice.paid', invoice),
      );

      expect(result.status).toBe(200);
      const row = await subscriptionRow(subscriptionId);
      expect(row?.['status']).toBe('active');
      expect(row?.['stripe_subscription_item_id']).toBe(`si_${subscriptionId}`);
      expect(row?.['paid_seat_quantity']).toBe(1);
      const overview = await signedHostedPost('/internal/hosted/billing', { ...identity });
      expect(overview.body).toMatchObject({
        complianceAccess: product,
        entitlement: {
          capabilities: { syncWrite: product === 'sync', meshSubmit: product === 'sync' },
        },
      });
      expect(row?.['paid_through']).toBe(row?.['current_period_end']);
      expect(row?.['has_paid_invoice']).toBe(1);
    },
  );

  it('marks has_paid_invoice and clears a recorded renewal failure', async () => {
    const { account, subscriptionId, customerId } = await seedSubscription({
      firstFailedRenewalAt: Date.now() - DAY,
    });
    const invoice = modernInvoice(subscriptionId, { id: 'in_paid_1' });
    await stubStripe(
      'GET',
      `/v1/subscriptions/${subscriptionId}`,
      stripeSubscription(customerId, {
        id: subscriptionId,
        latest_invoice: { id: invoice.id, status: 'paid' },
      }),
    );
    const result = await postWebhook(
      stripeEvent(`evt_${crypto.randomUUID()}`, 'invoice.paid', {
        ...invoice,
      }),
    );
    expect(result.status).toBe(200);
    const row = await subscriptionRow(subscriptionId);
    expect(row?.['has_paid_invoice']).toBe(1);
    expect(row?.['first_failed_renewal_at']).toBeNull();
    expect(await auditKinds(account.id)).toContain('invoice.paid');
  });

  it('records the first renewal failure once and never moves it', async () => {
    const { subscriptionId, customerId } = await seedSubscription({ status: 'past_due' });
    const invoice = modernInvoice(subscriptionId, { id: 'in_cycle_failed', status: 'open' });
    const failed = async () => {
      await stubStripe(
        'GET',
        `/v1/subscriptions/${subscriptionId}`,
        stripeSubscription(customerId, {
          id: subscriptionId,
          status: 'past_due',
          latest_invoice: { id: invoice.id, status: 'open' },
        }),
      );
      return postWebhook(
        stripeEvent(`evt_${crypto.randomUUID()}`, 'invoice.payment_failed', invoice),
      );
    };
    expect((await failed()).status).toBe(200);
    const first = (await subscriptionRow(subscriptionId))?.['first_failed_renewal_at'];
    expect(first).toBeTypeOf('number');

    // A later failure must not restart the grace clock.
    const pinned = (first as number) - 2 * HOUR;
    await hostedDb()
      .prepare(
        'UPDATE stripe_subscriptions SET first_failed_renewal_at = ? WHERE stripe_subscription_id = ?',
      )
      .bind(pinned, subscriptionId)
      .run();
    expect((await failed()).status).toBe(200);
    expect((await subscriptionRow(subscriptionId))?.['first_failed_renewal_at']).toBe(pinned);
  });

  it('ignores non-cycle failure reasons', async () => {
    const { subscriptionId } = await seedSubscription();
    const result = await postWebhook(
      stripeEvent(
        `evt_${crypto.randomUUID()}`,
        'invoice.payment_failed',
        modernInvoice(subscriptionId, {
          id: 'in_create_1',
          billing_reason: 'subscription_create',
          status: 'open',
        }),
      ),
    );
    expect(result.status).toBe(200);
    expect((await subscriptionRow(subscriptionId))?.['first_failed_renewal_at']).toBeNull();
  });
});

describe('entitlement over stored provider truth', () => {
  it('reports active paid access through the stored period end', async () => {
    const identity = makeIdentity(`ent-${crypto.randomUUID()}`);
    const account = await getOrCreateBillingAccount(hostedDb(), identity);
    const customerId = `cus_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    await insertStripeCustomer(account.id, customerId);
    const paidThroughSec = Math.floor((Math.max(POST_PREVIEW, Date.now()) + 30 * DAY) / 1000);
    const invoice = modernInvoice(`sub_unused`, {
      id: 'in_1',
      billing_reason: 'subscription_create',
    });
    const sub = stripeSubscription(customerId, {
      status: 'active',
      current_period_end: paidThroughSec,
      latest_invoice: { id: invoice.id, status: 'paid' },
    });
    expect(
      (
        await postWebhook(
          stripeEvent(`evt_${crypto.randomUUID()}`, 'customer.subscription.created', sub),
        )
      ).status,
    ).toBe(200);
    invoice.parent = {
      type: 'subscription_details',
      subscription_details: { subscription: sub['id'] as string },
    };
    await stubStripe('GET', `/v1/subscriptions/${sub['id'] as string}`, sub);
    await postWebhook(stripeEvent(`evt_${crypto.randomUUID()}`, 'invoice.paid', invoice));
    // Webhooks stamp verification with the running clock. Evaluate after that stamp.
    const entitlement = await getEntitlement(
      hostedDb(),
      account,
      Math.max(POST_PREVIEW, Date.now()),
      DEFAULT_HOSTED_LIMITS,
      false,
    );
    expect(entitlement.state).toBe('active');
    expect(entitlement.source).toBe('subscription');
    expect(entitlement.planKey).toBe('sync_personal');
    expect(entitlement.reason).toBe('paid');
    expect(entitlement.accessUntil).toBe(new Date(paidThroughSec * 1000).toISOString());
    expect(entitlement.capabilities).toEqual({ syncWrite: true, meshSubmit: true });
  });

  it('allows bounded grace after a failed renewal even during a billing outage', async () => {
    const identity = makeIdentity(`grace-${crypto.randomUUID()}`);
    const account = await getOrCreateBillingAccount(hostedDb(), identity);
    const customerId = `cus_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    await insertStripeCustomer(account.id, customerId);
    const periodEnd = POST_PREVIEW + 5 * DAY;
    const subscriptionId = `sub_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const now = Date.now();
    await hostedDb()
      .prepare(
        `INSERT INTO stripe_subscriptions
          (stripe_subscription_id, stripe_customer_id, billing_account_id,
           status, plan_key, interval, current_period_end, paid_through,
           paid_seat_quantity, cancel_at_period_end, has_paid_invoice,
           first_failed_renewal_at, verified_at, created_at, updated_at)
         VALUES (?, ?, ?, 'past_due', 'sync_personal', 'month', ?, ?, 1, 0, 1, ?, ?, ?, ?)`,
      )
      .bind(
        subscriptionId,
        customerId,
        account.id,
        periodEnd,
        periodEnd,
        periodEnd,
        periodEnd + HOUR,
        now,
        now,
      )
      .run();
    const entitlement = await getEntitlement(
      hostedDb(),
      account,
      periodEnd + 3 * DAY,
      DEFAULT_HOSTED_LIMITS,
      true,
    );
    expect(entitlement.state).toBe('grace');
    expect(entitlement.source).toBe('renewal-grace');
    expect(entitlement.reason).toBe('renewal-failed');
    expect(entitlement.graceUntil).toBe(new Date(periodEnd + 7 * DAY).toISOString());
  });

  it('denies access before and after the old preview deadline for an incomplete subscription', async () => {
    const identity = makeIdentity(`inc-${crypto.randomUUID()}`);
    const account = await getOrCreateBillingAccount(hostedDb(), identity);
    const customerId = `cus_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    await insertStripeCustomer(account.id, customerId);
    const subscriptionId = `sub_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const now = Date.now();
    await hostedDb()
      .prepare(
        `INSERT INTO stripe_subscriptions
          (stripe_subscription_id, stripe_customer_id, billing_account_id,
           status, plan_key, interval, current_period_end, cancel_at_period_end,
           has_paid_invoice, first_failed_renewal_at, verified_at, created_at, updated_at)
         VALUES (?, ?, ?, 'incomplete', 'sync_personal', 'month', ?, 0, 0, NULL, ?, ?, ?)`,
      )
      .bind(subscriptionId, customerId, account.id, now + DAY, now, now, now)
      .run();
    const postCutoff = await getEntitlement(
      hostedDb(),
      account,
      POST_PREVIEW,
      DEFAULT_HOSTED_LIMITS,
      false,
    );
    expect(postCutoff.state).toBe('restricted');
    expect(postCutoff.reason).toBe('subscription-required');
    const preCutoff = await getEntitlement(
      hostedDb(),
      account,
      PREVIEW_END_MS - DAY,
      DEFAULT_HOSTED_LIMITS,
      false,
    );
    expect(preCutoff.state).toBe('restricted');
    expect(preCutoff.reason).toBe('subscription-required');
  });
});

describe('internal billing routes', () => {
  it('admits an approved website signup without granting a subscription or requiring a device', async () => {
    const identity = makeIdentity(`approved-signup-${crypto.randomUUID()}`);
    await stubApprovedWaitlist(identity);
    const overview = await signedHostedPost('/internal/hosted/billing', identity);
    expect(overview.status).toBe(200);
    expect(overview.body).toMatchObject({
      subscription: null,
      entitlement: {
        state: 'restricted',
        source: 'none',
        fundedBy: 'none',
        capabilities: { syncWrite: false, meshSubmit: false },
      },
    });
    const account = await getBillingAccountByIdentity(hostedDb(), identity);
    expect(account).toMatchObject({ lifecycle: 'active', sync_account_id: null });
    const entitlement = await signedHostedPost('/internal/hosted/entitlement', identity);
    expect(entitlement.status).toBe(200);
    expect(entitlement.body['capabilities']).toEqual({ syncWrite: false, meshSubmit: false });
  });

  it.each([
    {
      interval: 'month',
      priceId: 'price_compliance',
      amount: 599,
      stage: 'staging',
      key: 'sk_test_fake',
    },
    {
      interval: 'year',
      priceId: 'price_compliance_year',
      amount: 5990,
      stage: 'staging',
      key: 'sk_test_fake',
    },
    {
      interval: 'month',
      priceId: MONTHLY_PRICE,
      amount: 899,
      stage: 'staging',
      key: 'sk_test_fake',
    },
    {
      interval: 'year',
      priceId: ANNUAL_PRICE,
      amount: 8990,
      stage: 'staging',
      key: 'rk_test_fake',
    },
    {
      interval: 'month',
      priceId: MONTHLY_PRICE,
      amount: 899,
      stage: 'production',
      key: 'rk_live_fake',
    },
  ] as const)(
    'opens $stage $interval checkout with $key without granting access before payment',
    async ({ interval, priceId, amount, stage, key }) => {
      env.HOSTED_BILLING_ENVIRONMENT = stage;
      env.STRIPE_SECRET_KEY = key;
      env.STRIPE_PRICE_COMPLIANCE_MONTHLY = 'price_compliance';
      env.STRIPE_PRICE_COMPLIANCE_ANNUAL = 'price_compliance_year';
      const planKey = priceId.startsWith('price_compliance') ? 'compliance' : 'sync_personal';
      const identity = makeIdentity(`paid-checkout-${crypto.randomUUID()}`);
      const account = await admittedAccount(identity);
      const customerId = `cus_${crypto.randomUUID().replaceAll('-', '')}`;
      const sessionId = `cs_${crypto.randomUUID().replaceAll('-', '')}`;
      await stubStripe('GET', `/v1/prices/${priceId}`, {
        id: priceId,
        active: true,
        livemode: stage === 'production',
        currency: 'gbp',
        unit_amount: amount,
        recurring: { interval, interval_count: 1 },
      });
      await stubStripe('POST', '/v1/customers', { id: customerId });
      await stubStripe('POST', '/v1/checkout/sessions', {
        id: sessionId,
        status: 'open',
        customer: customerId,
        url: 'https://checkout.stripe.com/test',
      });
      const checkout = await signedHostedPost('/internal/hosted/checkout', {
        ...identity,
        interval,
        planKey,
      });
      expect(checkout.status).toBe(200);
      expect(checkout.body).toEqual({ checkoutUrl: 'https://checkout.stripe.com/test', sessionId });
      const calls = (await (await fetch(`${STRIPE_API}/__stripe-stub/calls`)).json()) as {
        calls: { method: string; path: string; params: Record<string, string> }[];
      };
      expect(calls.calls.find((call) => call.path === '/v1/checkout/sessions')).toMatchObject({
        method: 'POST',
        params: { mode: 'subscription', allow_promotion_codes: 'true' },
      });
      expect(
        (await getEntitlement(hostedDb(), account, Date.now(), DEFAULT_HOSTED_LIMITS, false)).state,
      ).toBe('restricted');
      await stubStripe('GET', `/v1/checkout/sessions/${sessionId}`, {
        id: sessionId,
        status: 'open',
        customer: customerId,
        url: 'https://checkout.stripe.com/test',
      });
      expect(
        (await signedHostedPost('/internal/hosted/checkout', { ...identity, interval, planKey }))
          .body,
      ).toEqual(checkout.body);
    },
  );

  it('rejects a mispriced standalone plan even when its price ID matches', async () => {
    const identity = makeIdentity('bad-compliance-' + crypto.randomUUID());
    await admittedAccount(identity);
    env.STRIPE_PRICE_COMPLIANCE_MONTHLY = 'price_wrong';
    await stubStripe('GET', '/v1/prices/price_wrong', {
      id: 'price_wrong',
      active: true,
      livemode: false,
      currency: 'gbp',
      unit_amount: 600,
      recurring: { interval: 'month', interval_count: 1 },
    });
    expect(
      (
        await signedHostedPost('/internal/hosted/checkout', {
          ...identity,
          interval: 'month',
          planKey: 'compliance',
        })
      ).status,
    ).toBe(503);
  });

  it('requires confirmation to upgrade the exact paid standalone item, without opening another checkout', async () => {
    const identity = makeIdentity('upgrade-' + crypto.randomUUID());
    const db = hostedDb();
    const account = await admittedAccount(identity);
    const customerId = 'cus_' + crypto.randomUUID();
    const subscriptionId = 'sub_' + crypto.randomUUID();
    await insertStripeCustomer(account.id, customerId);
    env.STRIPE_PRICE_COMPLIANCE_MONTHLY = 'price_upgrade';
    const now = Date.now();
    const provider = stripeSubscription(customerId, { id: subscriptionId });
    const items = provider['items'] as { data: Array<{ price: { id: string } }> };
    items.data[0].price.id = 'price_upgrade';
    const { upsertSubscriptionFromStripe, recordInvoicePaid } =
      await import('../src/hosted/billing');
    const { parseStripeSubscription } = await import('../src/hosted/stripe');
    await upsertSubscriptionFromStripe(
      db,
      account.id,
      parseStripeSubscription(provider)!,
      now,
      env,
    );
    await recordInvoicePaid(db, subscriptionId, now);
    const checkout = (planKey: string) =>
      signedHostedPost('/internal/hosted/checkout', { ...identity, interval: 'month', planKey });
    expect((await checkout('compliance')).status).toBe(409);
    const price = {
      id: MONTHLY_PRICE,
      active: true,
      livemode: false,
      currency: 'gbp',
      unit_amount: 899,
      recurring: { interval: 'month', interval_count: 1 },
    };
    await stubStripe('GET', '/v1/prices/' + MONTHLY_PRICE, price);
    await stubStripe('GET', '/v1/subscriptions/' + subscriptionId, {
      ...provider,
      customer: 'cus_other',
    });
    expect((await checkout('sync_personal')).status).toBe(409);
    await stubStripe('GET', '/v1/prices/' + MONTHLY_PRICE, price);
    await stubStripe('GET', '/v1/subscriptions/' + subscriptionId, provider);
    await stubStripe('POST', '/v1/billing_portal/sessions', {
      id: 'bps_upgrade',
      url: 'https://billing.stripe.test/upgrade',
    });
    expect((await checkout('sync_personal')).body).toMatchObject({
      checkoutUrl: 'https://billing.stripe.test/upgrade',
    });
    const { calls } = (await (await fetch(STRIPE_API + '/__stripe-stub/calls')).json()) as {
      calls: { path: string; params: Record<string, string> }[];
    };
    expect(calls.some((call) => call.path === '/v1/checkout/sessions')).toBe(false);
    expect(calls.find((call) => call.path === '/v1/billing_portal/sessions')?.params).toMatchObject(
      {
        customer: customerId,
        'flow_data[type]': 'subscription_update_confirm',
        'flow_data[subscription_update_confirm][subscription]': subscriptionId,
        'flow_data[subscription_update_confirm][items][0][id]': 'si_' + subscriptionId,
        'flow_data[subscription_update_confirm][items][0][price]': MONTHLY_PRICE,
      },
    );
    expect(
      (await getEntitlementSnapshot(db, account, now, DEFAULT_HOSTED_LIMITS, false))
        .complianceAccess,
    ).toBe('standalone');
    items.data[0].price.id = MONTHLY_PRICE;
    await upsertSubscriptionFromStripe(
      db,
      account.id,
      parseStripeSubscription(provider)!,
      now + 1,
      env,
    );
    expect(
      (await getEntitlementSnapshot(db, account, now + 1, DEFAULT_HOSTED_LIMITS, false))
        .complianceAccess,
    ).toBeNull();
    await recordInvoicePaid(db, subscriptionId, now + 2);
    expect(
      (await getEntitlementSnapshot(db, account, now + 2, DEFAULT_HOSTED_LIMITS, false))
        .complianceAccess,
    ).toBe('sync');
  });

  it.each([
    { interval: 'month', priceId: MONTHLY_PRICE, amount: 600 },
    { interval: 'year', priceId: ANNUAL_PRICE, amount: 6000 },
    { interval: 'month', priceId: MONTHLY_PRICE, amount: 8990 },
    { interval: 'year', priceId: ANNUAL_PRICE, amount: 899 },
  ])(
    'rejects unapproved waitlist identities and a $interval price of $amount pence',
    async ({ interval, priceId, amount }) => {
      const identity = makeIdentity(`unapproved-checkout-${crypto.randomUUID()}`);
      await stubWaitlist(identity, 'pending');
      const denied = await signedHostedPost('/internal/hosted/checkout', {
        ...identity,
        interval,
      });
      expect(denied.status).toBe(403);
      expect(await getBillingAccountByIdentity(hostedDb(), identity)).toBeNull();
      await admittedAccount(identity);
      await stubStripe('GET', `/v1/prices/${priceId}`, {
        id: priceId,
        active: true,
        livemode: false,
        currency: 'gbp',
        unit_amount: amount,
        recurring: { interval, interval_count: 1 },
      });
      expect(
        (await signedHostedPost('/internal/hosted/checkout', { ...identity, interval })).status,
      ).toBe(503);
      expect(
        (
          await signedHostedPost('/internal/hosted/checkout', {
            ...identity,
            interval: 'month',
            planKey: 'sync_team',
            organizationId: 'org_foreign',
            seats: 5,
          })
        ).status,
      ).toBe(403);
    },
  );

  it('keeps personal and team checkout disabled until launch without provider or account mutation', async () => {
    const identity = makeIdentity(`retired-checkout-${crypto.randomUUID()}`);
    const countsBefore = await hostedDb()
      .prepare(
        `SELECT (SELECT COUNT(*) FROM stripe_customers) AS customers,
                (SELECT COUNT(*) FROM checkout_sessions) AS checkouts`,
      )
      .first<{ customers: number; checkouts: number }>();
    for (const checkoutEnabled of ['', 'false']) {
      env.HOSTED_CHECKOUT_ENABLED = checkoutEnabled;
      env.STRIPE_SECRET_KEY = '';
      for (const planKey of ['sync_personal', 'sync_team']) {
        const result = await signedHostedPost('/internal/hosted/checkout', {
          ...identity,
          interval: 'month',
          planKey,
        });
        expect(result.status).toBe(403);
        expect((result.body['error'] as { details: { reason: string } }).details.reason).toBe(
          'sync-checkout-disabled',
        );
      }
    }
    expect(await getBillingAccountByIdentity(hostedDb(), identity)).toBeNull();
    const rows = await hostedDb()
      .prepare(
        `SELECT (SELECT COUNT(*) FROM stripe_customers) AS customers,
                (SELECT COUNT(*) FROM checkout_sessions) AS checkouts`,
      )
      .first<{ customers: number; checkouts: number }>();
    expect(rows).toEqual(countsBefore);
  });

  it('portal 404s without a customer and returns a portal URL with one', async () => {
    const identity = makeIdentity(`portal-${crypto.randomUUID()}`);
    const missing = await signedHostedPost('/internal/hosted/portal', identity);
    expect(missing.status).toBe(404);

    const account = await getOrCreateBillingAccount(hostedDb(), identity);
    const noCustomer = await signedHostedPost('/internal/hosted/portal', identity);
    expect(noCustomer.status).toBe(404);

    const customerId = `cus_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    await insertStripeCustomer(account.id, customerId);
    await stubStripe('POST', '/v1/billing_portal/sessions', {
      id: 'bps_test_1',
      url: 'https://billing.stripe.test/session/bps_test_1',
    });
    const portal = await signedHostedPost('/internal/hosted/portal', identity);
    expect(portal.status).toBe(200);
    expect(portal.body['portalUrl']).toBe('https://billing.stripe.test/session/bps_test_1');
  });

  it('billing overview and entitlement answer the stored state', async () => {
    const identity = makeIdentity(`over-${crypto.randomUUID()}`);
    await stubWaitlist(identity, 'pending');
    const unknown = await signedHostedPost('/internal/hosted/billing', identity);
    expect(unknown.status).toBe(404);

    await getOrCreateBillingAccount(hostedDb(), identity);
    const entitlement = await signedHostedPost('/internal/hosted/entitlement', identity);
    expect(entitlement.status).toBe(200);
    expect(entitlement.body['state']).toBe('restricted');
    expect(entitlement.body['reason']).toBe('subscription-required');

    const overview = await signedHostedPost('/internal/hosted/billing', identity);
    expect(overview.status).toBe(200);
    expect(overview.body['lifecycle']).toBe('active');
    expect(overview.body['subscription']).toBeNull();
    expect(overview.body['pendingCheckout']).toBeNull();
    expect(overview.body['lastReconcileAt']).toBeNull();
    expect(overview.body['entitlement'] as HostedEntitlement).toMatchObject({
      state: 'restricted',
      source: 'none',
      reason: 'subscription-required',
      capabilities: { syncWrite: false, meshSubmit: false },
    });
  });
});

describe('reconcile', () => {
  it('marks reconciled with zero subscriptions when no customer exists', async () => {
    const identity = makeIdentity(`rec-${crypto.randomUUID()}`);
    await getOrCreateBillingAccount(hostedDb(), identity);
    const result = await signedHostedPost('/internal/hosted/reconcile', identity);
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ reconciled: true, subscriptions: 0 });
    const meta = await hostedDb()
      .prepare("SELECT value FROM billing_meta WHERE key = 'last_reconcile_at'")
      .first<{ value: string }>();
    expect(meta).not.toBeNull();
  });

  it('upserts the canonical subscription list and repairs stale rows', async () => {
    const identity = makeIdentity(`rec-${crypto.randomUUID()}`);
    const account = await getOrCreateBillingAccount(hostedDb(), identity);
    const customerId = `cus_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    await insertStripeCustomer(account.id, customerId);

    // Out-of-order delivery: a stale updated lands after a newer state.
    const subId = `sub_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const newerEnd = Math.floor(Date.now() / 1000) + 60 * 86_400;
    const olderEnd = Math.floor(Date.now() / 1000) + 30 * 86_400;
    await postWebhook(
      stripeEvent(
        `evt_${crypto.randomUUID()}`,
        'customer.subscription.updated',
        stripeSubscription(customerId, { id: subId, current_period_end: newerEnd }),
      ),
    );
    await postWebhook(
      stripeEvent(
        `evt_${crypto.randomUUID()}`,
        'customer.subscription.updated',
        stripeSubscription(customerId, {
          id: subId,
          status: 'past_due',
          current_period_end: olderEnd,
        }),
      ),
    );
    let row = await subscriptionRow(subId);
    expect(row?.['status']).toBe('past_due');
    expect(row?.['current_period_end']).toBe(olderEnd * 1000);

    // Reconciliation restores provider truth.
    await stubStripe('GET', '/v1/subscriptions', {
      object: 'list',
      data: [stripeSubscription(customerId, { id: subId, current_period_end: newerEnd })],
      has_more: false,
    });
    const reconciled = await signedHostedPost('/internal/hosted/reconcile', identity);
    expect(reconciled.status).toBe(200);
    expect(reconciled.body).toMatchObject({ reconciled: true, subscriptions: 1 });
    row = await subscriptionRow(subId);
    expect(row?.['status']).toBe('active');
    expect(row?.['current_period_end']).toBe(newerEnd * 1000);
    expect(await auditKinds(account.id)).toContain('reconcile');
  });

  it('propagates a provider failure without marking the account reconciled', async () => {
    const identity = makeIdentity(`rec-${crypto.randomUUID()}`);
    const account = await getOrCreateBillingAccount(hostedDb(), identity);
    await insertStripeCustomer(
      account.id,
      `cus_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`,
    );
    const before = await hostedDb()
      .prepare("SELECT value FROM billing_meta WHERE key = 'last_reconcile_at'")
      .first<{ value: string }>();
    await stubStripe('GET', '/v1/subscriptions', { error: { message: 'boom' } }, 500);
    const result = await signedHostedPost('/internal/hosted/reconcile', identity);
    expect(result.status).toBe(503);
    expect((result.body['error'] as { code: string }).code).toBe('unavailable');
    const meta = await hostedDb()
      .prepare("SELECT value FROM billing_meta WHERE key = 'last_reconcile_at'")
      .first<{ value: string }>();
    expect(meta?.value ?? null).toBe(before?.value ?? null);
  });
});

describe('audit hygiene', () => {
  it('writes no secret or token material into billing_audit', async () => {
    const identity = makeIdentity(`audit-${crypto.randomUUID()}`);
    const account = await getOrCreateBillingAccount(hostedDb(), identity);
    const customerId = `cus_${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    await insertStripeCustomer(account.id, customerId);
    await postWebhook(
      stripeEvent(
        `evt_${crypto.randomUUID()}`,
        'customer.subscription.created',
        stripeSubscription(customerId),
      ),
    );
    await signedHostedPost('/internal/hosted/billing', identity);
    const { results } = await hostedDb()
      .prepare('SELECT kind, detail FROM billing_audit WHERE billing_account_id = ?')
      .bind(account.id)
      .all<{ kind: string; detail: string | null }>();
    expect((results ?? []).length).toBeGreaterThan(0);
    const blob = JSON.stringify(results ?? []);
    for (const secret of ['sk_test_fake', 'whsec_testfake', SERVICE_SECRET]) {
      expect(blob).not.toContain(secret);
    }
    expect(blob).not.toContain('Authorization');
  });
});
