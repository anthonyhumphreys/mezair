# Mezair Compliance

The website runs the workspace under /compliance, the public Beta page at
/products/compliance and the project APIs at /api/compliance. The hosted
Worker owns admission, membership and billing. Use a fresh, separate
PostgreSQL database for each environment. Never point this schema at the
legacy Clerk database or import provider credentials from that project.

## Deploy and verify

1. Apply hosted billing migrations through `0010_checkout_subscription.sql`
   before deploying the Worker with billing and the signed compliance-retention route.
   This additive column keeps completed personal checkouts pending until the
   corresponding subscription arrives.
   Keep the existing checkout and signup gates. Check both billing and
   retention with the matching signed website channel before enabling the UI.
2. Set MEZAIR_STAGING_COMPLIANCE_DATABASE_URL or
   MEZAIR_PRODUCTION_COMPLIANCE_DATABASE_URL on the matching website
   deployment only. Use a TLS-verified pooled endpoint for the runtime.
   The unscoped COMPLIANCE_DATABASE_URL is accepted only in staging at runtime.
   For local migrations export COMPLIANCE_DATABASE_URL for the intended
   database connection in the shell. Run these commands in mezair-website.

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm compliance:migrate
pnpm compliance:seed
pnpm test:compliance
```

3. Set a unique CRON_SECRET for the deployment. Vercel invokes
   /api/compliance/cron/purge daily in production. For a preview, test the
   route manually with its bearer secret and a disposable project. Confirm
   that unknown accounts stay intact. Confirm deletion only on disposable
   accounts. The job removes expired grants, project data after its 30-day
   window and workspaces for confirmed deleted accounts and closed teams.
4. PDF exports stream directly by default. Only the export record, hash and
   revision remain. If private Blob retention is required, configure an
   isolated private Vercel Blob store and BLOB_READ_WRITE_TOKEN. Retain its
   credentials to download and purge archived PDFs. Desktop always receives
   the PDF directly. Rate limits use PostgreSQL unless both
   UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN are configured.
5. For integration tests point COMPLIANCE_TEST_DATABASE_URL to a separate
   migrated and seeded disposable database. The test exercises retention
   and must never run against a shared deployment. WorkOS, billing and the
   signed retention lookup are replaced in this test. For release checks
   also sign in with an admitted test identity, exercise both prices and a
   funded team seat, then revoke the seat and check that access ends.

## Stripe

Use the existing webhook, signed checkout channel and per-environment Stripe
customer. Set STRIPE_PRICE_COMPLIANCE_MONTHLY (GBP 599 pence) and
STRIPE_PRICE_COMPLIANCE_ANNUAL (GBP 5990 pence) to distinct recurring prices.
Leave an interval unset to disable its initial rollout. Keep price IDs for
the lifetime of active subscriptions. Checkout validates active price,
currency, amount, interval, quantity and test/live mode. Preserve the
staging automation guard that keeps checkout off.

In the customer's Stripe portal configuration enable price changes between
Compliance and personal Sync. Test the subscription_update_confirm flow in
a sandbox, including proration and payment failure. This updates one
subscription. Sync access waits for a confirmed invoice for the new plan.
Team subscriptions have a separate billing owner. Never cancel an existing
personal subscription when a team seat is assigned.

## Desktop

Use the same deployment's website and Worker. Connect in a system browser
on the same computer. Only the main process holds the verifier and the
encrypted project credential. Reconnecting resets local repository links.
External MCP tokens are separate and revocable. See the
[setup guide](../content/docs/compliance/get-started.md).

## Rollback

Disable checkout first. Roll back Desktop and website releases before
removing Worker support. Preserve the catalog, private storage and database
until active subscriptions, retention and exports have been reconciled.
The additive Desktop tables can remain in place during rollback. Never
restore an old credential backup to re-enable a revoked session.
