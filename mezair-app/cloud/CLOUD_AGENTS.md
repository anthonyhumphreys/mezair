# Cloud Agents operator guide

This is a private pilot. Production creation, private Checkout and included
inference stay disabled. There is no launch price or public website offer.
Nothing here authorizes deploying the service, taking payment or using a
consumer subscription to fund third-party requests.

## What runs where

Start one worker per interactive session. Chat shows the worker owner, pinned
repositories, permission mode, credential choice, compute limit and inference
payer. The customer can instead deploy their own AWS, Cloudflare or
[Vercel provisioner](vercel-provisioner/README.md). Customer workers do not
consume the managed allowance. Local device sessions and provider-operated
cloud agents use their own integrations.

Start a Cloud Agent in Desktop Chat on the original enrolled device.
Keep that device connected through setup. A separate task-encrypted stream
sends the reviewed Git commits and their trees, including committed secrets.
Both managed and customer workers create a shallow checkout per chat without
a remote or the user's Git login. Uncommitted files and previous commits
stay local. Large File Storage pointers remain pointers. The pilot checks
for at most 12 repos, 75,000 tree entries and 64 MiB of files and metadata
per workspace. Submodules are unsupported. A private transfer may resume for
five minutes. The service does not keep a separate source archive. Checkpoints
contain the checkout.
Device jobs and handoffs use their existing checkout paths.

Do not use managed workers for a CLI batch, unattended workflow or generic
provisioning request. Keep unreviewed providers out of `CLOUD_AGENTS_ROUTES`.

- `codex-account` uses the worker's isolated Codex device login. The user
  opens the provider link locally and completes authorization. The worker
  verifies the account binding before reuse. See [Codex authentication](https://developers.openai.com/codex/auth).
  A reusable login copy requires separate consent and a verified customer
  worker. Use a dedicated account cache and end that worker after use.
- `openai-api`, `azure-api` and `llmgateway-api` use the selected customer
  connection and its provider budget. Never silently replace a missing key.
- `grok-sdk` uses the [local SDK](https://docs.grok.com/build/agents-window/sdk/typescript)
  with a dedicated customer credential. Only scoped file tools are available.
  Writes require approval. The Grok Build Cloud REST key is separate.
- `claude-terminal` is a gated [native Claude Code](https://code.claude.com/docs/en/legal-and-compliance)
  terminal. Build and opt in as described in the [image guide](images/mezair-worker/README.md).
  Users complete the native login and approvals inside their isolated shell.
  Do not add a token form, intercept the login code or run an SDK using the
  resulting subscription. The live relay has no transcript or replay.
- `mezair-included` is a distinct, opt-in Codex model provider. It uses a
  Mezair-funded OpenAI API project. No subscription allowance is transferred.
  The HTTPS inference endpoint sees prompt content, tool output and model
  responses. Disclose this separately from encrypted Mesh transport.
  Disable this route unless the model, provider rights, data terms and
  maximum cost per request have been reviewed.

No Devin runtime, worker credential or migration is required. Bedrock and
other enterprise identities need separate adapters and acceptance tests.

## Private billing configuration

Set these only on an approved, isolated backend. Keep all values outside
public build configuration. Production deployment scripts keep the managed
gate closed.

- Require enforced hosted billing, configured Stripe keys, a working signed
  webhook and reconciliation, the managed provisioner binding and a valid
  HTTPS `MEZAIR_PUBLIC_API_URL`. Keep the provisioner behind authentication.
  Set matching `MANAGED_PROVISIONER_TOKEN` and `PROVISIONER_TOKEN` values
  and keep unauthenticated mode off.
- `STRIPE_PRICE_CLOUD_AGENTS_MONTHLY` identifies a distinct, fixed one-unit
  monthly GBP price. `CLOUD_AGENTS_MONTHLY_PENCE` is its positive integer
  amount. Set `CLOUD_AGENTS_COMPUTE_SECONDS` to the per-term compute budget
  and `CLOUD_AGENTS_INCLUDED_REQUESTS` to the per-term request count. Use zero
  requests for a compute-only pilot.
- For included requests set `CLOUD_AGENTS_INCLUDED_MODEL` to one reviewed
  OpenAI model ID, and store a dedicated, restricted project key in
  `CLOUD_AGENTS_OPENAI_KEY` as a backend secret. No customer process receives
  this key. Rotate or revoke it to stop upstream spend.
- Set `CLOUD_AGENTS_ROUTES` to a comma-separated list of approved routes.
  `CLOUD_AGENTS_ALLOWED_HOSTS` is a comma-separated list of exact HTTPS
  hostnames, including the Mesh backend and reviewed provider endpoints.
  Cloud Agent checkout needs no Git host. Only allow the access needed by this
  deployment. For Claude Code verify all [authentication hosts](https://code.claude.com/docs/en/network-config)
  and each built-in sign-in method before enabling the terminal.
  Review the Cloudflare [outbound interception](https://developers.cloudflare.com/containers/configuration/outbound-traffic/)
  boundary, including TLS termination. Avoid broadly writable domains. An
  allowlist cannot prevent disclosure to an allowed destination. Require
  separate policies or deployments where provider trust boundaries differ.
- Only after acceptance, `MEZAIR_CLOUD_AGENTS_ENABLED=true` on the backend,
  provisioner and pilot Desktop permits managed requests.
  `CLOUD_AGENTS_CHECKOUT_ENABLED=true` is a separate backend opt-in for
  signed internal Checkout with `planKey=cloud_agents` and `interval=month`.
  No public purchase control ships with the pilot. Never use the development
  spike as a billing substitute.

Require an active paid Sync entitlement and a personal add-on funded through
a verified invoice. A team seat can cover base access. An organization cannot
sponsor or pool Cloud Agents budgets. Team-wide billing needs a separate
counter and authorization design before enabling organization-funded usage.
The allowance resets at the add-on's paid-through boundary. Keep terms and
pricing fixed within a paid period. Disable new sales before rotating a price
or changing an allowance, and reconcile all paid periods first.

## Metering and recovery

- The coordinator reserves the entire session at boot or resume. Maximum
  concurrency is one per account, and one session is 60 to 1800 seconds,
  further limited by the remaining budget and paid access period. Setup,
  sign-in and idle time count. A confirmed suspend or teardown refunds unused
  whole seconds. An uncertain provider outcome retains its reservation.
- Each included Responses API request reserves one unit. One turn can take
  multiple calls. The envelope is limited to 192 KiB and output to 4096
  tokens. Only one call can be in flight per account, at most 60 attempts
  per minute. Standard service only, no hosted tools, no automatic overage
  and no fallback billing route. Before accepting payment, bound the worst
  case cost using the selected model's full input window and output cap.
  The allowance counts requests. Token usage is recorded for reconciliation.
- `cloud_compute` stores boot reservations and settlement times.
  `cloud_inference` stores unique request IDs, attempt IDs, state and
  reported token counts. Explicit upstream refusals before streaming release
  the unit. Cancellations and uncertain outcomes keep it. Do not retry a
  charge to discover whether it completed. Reconcile counts with the operator
  project before adjusting budget policy. Records more than 90 days past the
  term are pruned on later allocation.
- The live sign-in or terminal channel uses the encrypted task key and a
  fresh connection nonce. Never log input or forward it through ordinary job
  events. No request bodies, terminal contents, enrollment codes or API keys
  belong in observability. A terminal is a real user-controlled shell, and
  its operator can write files in the checkout.
- After five idle minutes the server attempts a checkpoint. Failed or cancelled
  setup and interactive sign-in failure trigger immediate suspension. Before a
  snapshot, stop writers and remove volatile credential stores. A pruning
  failure must prevent the snapshot. Failed cleanup remains retryable. A suspended
  workspace expires after 30 days. Ending the worker discards the snapshot
  pointer. Provider-managed immutable snapshot expiry is separate. A resume
  requires a fresh enrollment and can require another provider sign-in.
- For a customer worker, stop the environment from the provisioning desktop.
  The issuer keeps the provider handle locally and tries to stop the worker
  as soon as the server records the request. Requests from other devices and
  failed attempts are picked up on reconnect and during worker heartbeats.
  Keep the provisioner online with the connection intact until the provider
  confirms deletion. An acknowledgment alone does not establish deletion.
- Retain sealed review patches for seven days. Download and inspect before
  applying. A partial review lists omissions. Test commands observed by the
  runtime do not establish that every project test passed. Final encrypted
  results use the existing Mesh recovery policy. The desktop keeps its local
  transcript until removed.

## Rollout and incident checks

1. Confirm provider commercial permission and required notices, abuse response,
   project key scope, retention and approved destinations for each route.
   Build and exercise the actual image on each supported architecture.
2. On an isolated paid test account verify a real pinned task, permissions,
   sign-in rejection and expiry, reconnect, cancellation, denied egress, cold
   restore without login files, cross-account denial, allowance exhaustion,
   duplicate delivery, cancellation of Checkout and provider deletion.
3. During an incident disable private Checkout and managed creation. Remove
   affected routes, revoke relevant credentials and end running environments.
   Keep the provisioner binding, cleanup credentials and alarms available.
   Confirm provider termination and a released slot. Investigate unresolved
   reservations and any retained snapshot with the provider.
4. From `mezair-app`, run `pnpm test`, `pnpm lint`, `pnpm build:daemon` and
   `pnpm verify:mesh-devices`. Run the independent backend, Cloudflare
   provisioner, Vercel provisioner and worker image tests. Run
   `pnpm verify:cloud-inference` with the pinned Codex CLI. This checks an
   actual shell tool and two local API calls with synthetic usage data.
   See the [Codex shell environment policy](https://learn.chatgpt.com/docs/config-file/config-advanced#shell-environment-policy).
   Restore Electron's native dependencies with `pnpm run rebuild:native:electron` afterwards.
   Local doubles do not establish vendor approval, real payments, live
   deployment or provider deletion.
