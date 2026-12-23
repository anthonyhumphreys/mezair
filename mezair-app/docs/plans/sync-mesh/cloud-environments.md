# Cloud agent environments (ENV-01…ENV-09)

Current product and rollout boundaries are in the [decision record](decisions.md). This document
describes the separate environment-provisioning implementation. Mezair Cloud Agents and the
`mezair-managed` provider stay disabled by default; container provisioning is not part of the free
Sync/Mesh staging workflow. This implementation document does not authorize a staging deployment.

The four providers share an enrollment and teardown contract. AWS Lambda
MicroVMs, Cloudflare Sandbox and Vercel Sandbox can run in a customer's
account. Mezair uses a separate Cloudflare deployment for managed workers.

A cloud environment is a remote machine that runs Mezair work on the
account's behalf: an AWS microVM, a Cloudflare Sandbox, a Vercel Sandbox,
or a Mezair-operated Cloudflare environment (`mezair-managed`). It is not a
new execution model — an environment boots the **mezair-worker** image,
redeems an ephemeral-class enrollment code, and then claims jobs through
the exact same `worker.connect` → `job.claim` → fenced attempt → artifact
path a desktop or daemon worker uses. Observation and control from any device
use the same mesh journal, durable events, approvals, and activity frames as
ordinary claims. Hosted write and job access still follows the hosted
entitlement policy.

## Architecture

```txt
source device (desktop app)
  │  mints environmentId + creates provision-environment job
  │  requestedTarget: { kind:'auto', requirements:{ capabilities:['provision:aws-lambda-microvm'] } }
  ▼
provisioner device (desktop or mezair-daemon holding provider credentials)
  │  claims the job → mints a class-bound ephemeral enrollment code
  │  → provider.create(code, backendUrl, ttl)
  │  reports lifecycle via environment.report
  ▼
provider (AWS Lambda MicroVMs · Cloudflare Sandbox · Vercel Sandbox · Mezair-managed)
  │  boots mezair-worker image with the bootstrap payload
  ▼
environment (ephemeral enrollment)
  │  mezair-daemon enroll-environment --code → device.policy.publish → worker.connect
  │  environment.report { state:'enrolled', enrollmentId:<self> }
  │  claims environment-targeted + auto jobs; pulls credential grants
  │  per attempt; terminates on TTL or reap intent
```

Customer provider credentials and sandbox handles stay on the provisioner.
The backend stores its own managed worker handles and brokers sealed
credential grants. It cannot decrypt those grants.

## Contract surface (`cloud/contract/environment.ts`)

- `EnvironmentProviderId`: `aws-lambda-microvm`, `cloudflare-sandbox`,
  `vercel-sandbox`, `mezair-managed`.
- `EnvironmentState`: `provisioning` → `enrolled` → `running` →
  (`suspended`) → `terminating` → `terminated`; `reap-requested`,
  `expired`, and `failed` are cleanup/audit states. `expired` marks TTL
  elapsed without a verified teardown.
- `environment.report` (worker role): upserts lifecycle state. The
  provisioner reports creation and verifies termination. The environment
  can only link its own enrollment to the existing, live environment.
- `environment.reap` records durable cleanup intent. When the issuing device
  requests deletion it acts immediately. It also checks on reconnect and
  worker heartbeats for requests from other devices or failed deletions.
  The provisioner can acknowledge verified deletion after opting out of new jobs.
- `provision-environment` job kind: claimed by workers advertising
  `provision:<provider>` capability. The manifest `inputs` carries
  `ProvisionEnvironmentInputs` (environmentId, provider, ttlSeconds,
  optional imageRef/networkPolicy/resources/connectionId/displayName).
- `credential.deliver` (user role) / `credential.pull` (worker role):
  per-attempt sealed credential grants (ENV-06), bound to
  (job, attempt, fence, target enrollment) and fenced against stale
  incarnations.

## Ephemeral enrollment (ENV-01)

`EnrollmentClass` distinguishes `device` from `ephemeral`. An ephemeral
session:

- redeems only an `ephemeral`-class enrollment code — the class is bound
  into the code at issuance and can never widen to a device session;
- has a bounded lifetime (`enrollment_expires_at`; issuance clamps
  `sessionTtlSeconds` to backend bounds);
- uses `sync.push` only to create its own recipient identity. The coordinator
  rejects other writes, pulls, scans and snapshot reads. The worker skips
  account recovery, peer discovery and desktop scheduling across restarts
  and token refreshes.
- uses the worker and execution operations listed in `EPHEMERAL_ALLOWED_OPERATIONS`
  in `contract/operations.ts`. It cannot create jobs, issue enrollment codes
  or administer devices or accounts.
- is pinned on the account object's `enrollments` row at first sight, so
  a dropped class header cannot downgrade it;
- may carry an `environment_id` binding (code issuance → session →
  forwarded `x-mezair-environment-id` → pinned on the enrollment row) —
  this is what lets the environment authorize its own `enrolled` report
  and prevents it from claiming other environments' records;
- has its own live-session quota separate from the device cap.

Environment bootstrap carries a plain, one-time enrollment code with no
account-key material. `issueEnrollmentCode({ enrollmentClass:'ephemeral',
provider, sessionTtlSeconds, environmentId })` binds the code to the
environment. The image redeems it through the internal
`mezair-daemon enroll-environment` command; the runtime requires the backend's
enrollment response to identify the new session as `ephemeral` before it
installs the session. The command name does not grant ephemeral authority.

## The mezair-worker image contract

The environment's boot process is the only provider-specific surface —
and it is still a contract, not a per-provider fork:

1. The provisioner passes a JSON bootstrap payload through the provider's
   opaque bootstrap channel (`runHookPayload` on AWS; the provisioner
   request body on Cloudflare; `MEZAIR_BOOTSTRAP_JSON` on Vercel):

   ```json
   {
     "kind": "mezair.mesh-environment",
     "schemaVersion": "0.2",
     "environmentId": "env_…",
     "provider": "vercel-sandbox",
     "backendUrl": "https://sync.mezair.example",
     "enrollmentCode": "mezair-ec-…",
     "ttlSeconds": 1800
   }
   ```

   `provider` feeds `MEZAIR_ENVIRONMENT_PROVIDER` so the worker's
   self-report and `provision:<provider>` capability line up with the
   record the provisioner created.

2. The image's run hook (`boot.mjs`, wrapped by `mezair-worker-boot`)
   parses the payload, scrubs `MEZAIR_BOOTSTRAP_JSON` from its own
   environment, writes `MEZAIR_ENVIRONMENT_ID` /
   `MEZAIR_ENVIRONMENT_PROVIDER` for the daemon, redeems
   `mezair-daemon enroll-environment --api-url $backendUrl --code $enrollmentCode --worker`
   and waits for the enrollment process to exit. It then starts
   `mezair-daemon run` and the TTL watchdog. The saved configuration enables
   the worker and disables the companion server. The code is single-use.

3. On boot the worker publishes `device.policy { worker.allowJobs: true }`
   and `worker.connect`, advertises the `ephemeral-env` capability plus
   any `grant:<name>` grant kinds it accepts, and reports
   `environment.report { state:'enrolled', enrollmentId:<self> }`.
   Queued `{ kind:'environment', environmentId }` jobs resolve onto the
   enrollment the moment the report lands (`job.available` fans out).

4. For each claimed attempt the worker calls
   `credential.pull { attemptId, fence }`, unseals each grant with its
   device key (`credentialGrantAssociatedData` AD), and injects the
   `env` vars into the provider spawn environment — in-memory only,
   discarded at attempt terminal. A new turn/fence means a new grant.

5. `ttlSeconds` is the hard cap: the provider enforces it
   (`maximumDurationInSeconds` on AWS), and the backend sweep converts
   elapsed TTL into `expired` + reap intent for provisioners to finish.
   Idle suspension/resume is provider-config (`idlePolicy` on AWS).

## Provider connections (provisioner side)

`cloud_provider_connections` (migration 84) stores, per (backend,
account): `provider`, `display_name`, `config_json` (non-secret — e.g.
AWS `region`, `imageIdentifier`, `idlePolicy` knobs, `logGroup`, network
connector ids), and `secret_blob` (safeStorage-encrypted credentials —
e.g. `{accessKeyId, secretAccessKey, sessionToken}`).

The daemon manages them headlessly:

```sh
mezair-daemon provider add aws-lambda-microvm \
  --name prod-aws \
  --config '{"region":"us-east-1","imageIdentifier":"<image-arn-or-id>"}' \
  --secret '{"accessKeyId":"…","secretAccessKey":"…"}'
mezair-daemon provider list
mezair-daemon provider remove <connectionId>
```

Request customer environments from the daemon. List and stop any environment here.

```sh
mezair-daemon env request vercel-sandbox --ttl 3600 --connection <id>
mezair-daemon env list
mezair-daemon env terminate <environmentId>
```

`env request` creates a `provision-environment` job. `env terminate` records a
durable cleanup request. Verify the final state through the provider.

A connection makes the host advertise `provision:<provider>` and become
eligible for `provision-environment` jobs via `kind:'auto'` placement.

`mezair-managed` needs no connection — the backend holds the provider
identity and claims the job itself.

Each adapter's `config`/`secret` surface:

- `aws-lambda-microvm` — config: `region`, `imageIdentifier`,
  `idlePolicy`, `logGroup`, subnets/security groups; secret:
  `{accessKeyId, secretAccessKey, sessionToken?}`. Provisions via the
  Lambda MicroVM API; bootstrap rides `runHookPayload`.
- `cloudflare-sandbox` — config: `url` (required, the deployed
  provisioner Worker); secret: `{token?}` sent as a bearer token. Calls
  a customer-deployed provisioner Worker over `POST/GET/DELETE
/v1/environments[/:ref]`; the bootstrap payload rides in the create
  request body. The reference provisioner is `cloud/provisioner/`.
- `vercel-sandbox` requires a customer deployment of the
  [Vercel provisioner](../../../cloud/vercel-provisioner/README.md). Store its
  HTTPS origin as `url` and its separate `provisionerKey` in the encrypted
  connection. The customer project uses its own deployment OIDC to call
  Sandbox. Keep the image digest and egress policy in the customer project.
  The Desktop connection cannot accept Vercel tokens, team or project IDs,
  a caller-selected image or a caller-selected network policy.

## Job targeting

`job.create` accepts `requestedTarget: { kind:'environment',
environmentId }`:

- missing record → `not-found`; reaped → `conflict`;
- already `enrolled` → resolves to the env's enrollment immediately;
- still `provisioning` → queues unresolved (`target_enrollment_id NULL`)
  until `environment.report { enrolled }` binds it — `queueDeadline`
  must therefore cover cold start + queue time.

`provision-environment` itself targets `kind:'auto'` with a
`provision:<provider>` requirement so any credentialed provisioner
claims it.

## Managed tier (ENV-09)

Managed execution is an opt-in interactive Cloud Agents feature. Production
creation and private checkout stay off. See the
[operator guide](../../../cloud/CLOUD_AGENTS.md).

1. Chat records a reviewed checkout, model, access mode, provider route and
   maximum session time. Desktop requests a temporary worker bound to the
   thread. Generic provisioning, automations and delegated jobs cannot launch
   a managed worker.
2. The coordinator checks the paid personal add-on and active paid Sync,
   one concurrent worker per account and the remaining term allowance. A
   separate provisioner binding starts a restricted Cloudflare sandbox after
   the coordinator has reserved the session and persisted its teardown handle.
3. The worker enrolls with a one-use code. The selected route and worker
   capabilities must match at claim time. Task keys and any explicitly approved
   customer credential grants are bound to the attempt.
4. Suspend after five idle minutes. A restored checkout uses a new enrollment,
   a new vault and a fresh compute reservation. Reap on expiry or explicit
   termination. Confirm teardown before returning unused seconds. Keep
   teardown and retrieval available when new work is disabled.

## The mezair-worker image

`cloud/images/mezair-worker/` builds the OCI image every provider boots:

- `Dockerfile` — generic `node:22-bookworm-slim` image: build
  prerequisites for `better-sqlite3`/`node-pty`, Git, the bundled
  daemon, `boot.mjs` + `mezair-worker-boot` on PATH. Used for Vercel VCR
  and generic OCI/AWS microVM environments.
- `Dockerfile.cloudflare` — same image plus the Cloudflare Sandbox
  container contract (the boot binary at the path the provisioner
  execs).
- `prepare.sh` — stages the daemon bundle into the
  build context.
- `boot.mjs` — reads `MEZAIR_BOOTSTRAP_JSON` (or a provider-delivered
  payload file), validates `kind:'mezair.mesh-environment'`, exports
  `MEZAIR_ENVIRONMENT_ID`/`MEZAIR_ENVIRONMENT_PROVIDER`, scrubs the
  bootstrap variable, enrolls and supervises `mezair-daemon run`.

The image intentionally disables the companion server — an ephemeral
environment exists to run jobs, not to serve UI.
