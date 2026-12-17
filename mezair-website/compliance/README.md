# Mezair Compliance

The website hosts the workspace at /compliance, browser APIs at /api/compliance,
and project-bound MCP and Desktop routes. The hosted Worker owns billing.
Use a separate fresh PostgreSQL database for each deployment. The schema is
for Mezair identities. Do not point it at a legacy Clerk database or copy
provider credentials or deployment state from the sibling project.

## Setup

Configure the website's existing WorkOS session and signed hosted service
channel for the matching deployment. Set COMPLIANCE_DATABASE_URL, private
Vercel Blob BLOB_READ_WRITE_TOKEN, UPSTASH_REDIS_REST_URL,
UPSTASH_REDIS_REST_TOKEN and CRON_SECRET for that deployment only. The daily
purge removes projects after their 30-day restoration window.

From mezair-website with the database variable exported, run

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm compliance:migrate
pnpm compliance:seed
pnpm test:compliance
```

Set COMPLIANCE_TEST_DATABASE_URL to a separately migrated and seeded disposable
database to exercise web, MCP and Desktop routes against Postgres with mocked
identity and billing. Never use the production database for tests.

## Billing

Add STRIPE_PRICE_COMPLIANCE_MONTHLY and/or STRIPE_PRICE_COMPLIANCE_ANNUAL
to the environment's protected Worker variables. Use distinct single-unit
GBP recurring prices for the corresponding intervals. Leave unset until the
price is approved. The existing checkout rollout flag, Stripe keys, webhook,
admission rules and return URLs apply. Keep price IDs configured for the
life of subscriptions, including when checkout is disabled. Use the Stripe
portal for cancellations. Buying Sync does not automatically cancel a
separate subscription. Confirm both paths in a test environment before rollout.

## Clients

Desktop uses the build-selected website origin, stores the project token in
the local encrypted credential store and sends only explicitly entered evidence.
The website stores a SHA-256 token digest. Each client request checks current
hosted access. See [the user guide](../content/docs/compliance/get-started.md).
