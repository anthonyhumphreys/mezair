# mezair-worker image

The generic OCI and Cloudflare Sandbox images run the headless Mezair daemon
as a temporary Mesh worker. No account login, provider credential or key for
included inference belongs in either image.

## Build

```sh
cd mezair-app
pnpm build:daemon                 # produces dist-daemon/mezair-daemon.mjs
cd cloud/images/mezair-worker
./prepare.sh                      # stages the bundle into the context
docker build -f Dockerfile -t mezair-worker .
```

Build and test both Linux amd64 and arm64 for generic OCI. Exercise the
Cloudflare variant on the architecture configured for Sandbox. The build
checks the pinned Codex CLI and imports the matching Grok Build SDK package.
Keep the Node runtime at 22.13 or later for the SDK and SQLite.

For Cloudflare, the wrangler `containers[].image` in `cloud/provisioner`
points at `Dockerfile.cloudflare`. Run `./prepare.sh` before
`mezair-cloud mesh provisioner apply`; its `--dry-run` also builds the image.
Both image variants install Python, make, and g++ so npm can compile
`better-sqlite3` and `node-pty` when a matching prebuilt native module is not
available. Their runtime dependencies are declared in `package.json`; generic
OCI also installs Git for repository checkouts, while Cloudflare inherits Git
availability from its base image. Curl and CA certificates support CLI
downloads. See the [deployment runbook](../../../docs/runbooks/hosted-sync/deploy.md)
for hosted and self-hosted branch-testing commands.

Interactive Cloud Agent chats receive a pinned checkout over a separate
encrypted task channel, including on customer-owned workers. Each chat gets
a separate directory. Do not provision Git credentials for this transfer.
See the [operator guide](../../CLOUD_AGENTS.md) for limits and exclusions.

## Agent runtimes

- Codex, OpenAI, Azure and LLM Gateway use the pinned Codex CLI (0.177.1).
  Sign in to Codex in a private worker home. A trusted customer worker can
  also accept an explicitly approved reusable login. Managed workers cannot.
  The optional included route uses the local Responses bridge and a separate
  home, with no access to the operator's OpenAI API key.
- Grok Build uses `@cursor/sdk` 1.0.40 in local mode. Install optional native
  dependencies for the target platform. Keep the SDK connection separate from
  the provider-operated Grok Build Cloud API key. The image includes neither
  the legacy Cursor CLI nor Devin.
- Claude Code is an optional interactive pilot. Only after commercial and
  transport review, supply `--build-arg ENABLE_CLAUDE_TERMINAL=true` to install
  the unmodified CLI. Desktop requires `MEZAIR_CLAUDE_TERMINAL_ENABLED=true`
  and managed workers require the separate `claude-terminal` route. Use the
  CLI for both authentication and approvals. No automated prompts or OAuth
  callback pass through Chat. Check [Anthropic’s network guidance](https://code.claude.com/docs/en/network-config)
  before enabling this image. The managed route requires `api.anthropic.com`,
  `platform.claude.com`, `claude.ai` and `claude.com`. Test every native
  authentication method, including browser-based SSO from the user's device.
  If network restrictions block an authentication method, keep the route off.

## Bootstrap contract

Provisioners deliver a JSON document to the boot script, first channel wins:

1. `argv[2]` — raw JSON (AWS run-hook / generic argv injection)
2. `$MEZAIR_BOOTSTRAP_JSON` — env var (Vercel env, Cloudflare exec env)
3. `$MEZAIR_BOOTSTRAP_FILE` — path to a JSON file
4. `/run/mezair/bootstrap.json` — conventional mount point

```json
{
  "kind": "mezair.mesh-environment",
  "schemaVersion": "0.2",
  "environmentId": "remote-b823cbba-19a4-4cec-9a23-e4d8a8979674",
  "provider": "mezair-managed",
  "cloudAgentRoute": "mezair-included",
  "backendUrl": "https://sync.mezair.dev",
  "enrollmentCode": "mezair-ec-…",
  "ttlSeconds": 1800,
  "networkPolicy": ["sync.mezair.dev", "github.com"]
}
```

`enrollmentCode` is authentication-only and single-use. Account key material
must never travel through bootstrap; task content keys arrive through wrapped
task keys after claim. Prefer env or file channels over argv, which is visible
in process listings.

Before enrolling, boot configures a key-file vault at
`$MEZAIR_VAULT_KEY_FILE` (default `/run/mezair/vault/worker.key`) outside
`$MEZAIR_DATA_DIR` (default `/var/lib/mezair`). The key file is created with
owner-only permissions. If storage is already configured, boot requires the
original vault key to be available and refuses enrollment when storage is
locked, invalid, or unavailable. It does not regenerate a missing key.

The source sends the selected portable workspace definition and handoff
checkpoint through the encrypted task envelope. The worker receives no account-wide
sync key. Repository cloning still requires destination access; private Git
credentials are not automatically transferred.

## Runtime behavior

- Writes `{worker: true, companion: false}` to `$MEZAIR_DATA_DIR/daemon.json` —
  environments never run the companion server.
- Runs `mezair-daemon enroll-environment --api-url <backendUrl> --code <enrollmentCode> --worker`.
- The command is a bootstrap route, not an authorization flag: the backend binds
  the single-use code to an ephemeral environment, and the daemon rejects a
  response unless its enrolled class is `ephemeral`.
- Enrollment saves the temporary session and exits before the worker opens a
  socket or claims a job. The worker publishes its own recipient identity.
  It requires no account key, journal pull or snapshot download.
- Runs `mezair-daemon run` with `MEZAIR_ENVIRONMENT_ID` and
  `MEZAIR_ENVIRONMENT_PROVIDER` set, advertising `ephemeral-env` and reporting
  environment enrollment on connect.
- Stops at `ttlSeconds`: SIGTERM first, then SIGKILL after 60 seconds; expiry
  exits 0.
- Before a managed snapshot, the supervisor stops writers, clears worker
  authentication state, prunes private login directories and checks for unsafe
  links. Any failure stops checkpoint creation. A resume gets a fresh vault
  and enrollment. Codex can require another sign-in to the same account.
  The managed Cloudflare provisioner installs an HTTPS host policy before
  boot. Validate each destination and TLS trust chain on an actual deployment.

## Local acceptance

From `mezair-app` with Node-native dependencies, run `pnpm verify:mesh-devices`.
This exercises `boot.mjs` and the standalone daemon against a disposable
backend. It checks encrypted checkout with Git transport disabled, sealed
replies, idle suspension, resume with a fresh identity and vault, patch
retrieval and slot release. The provisioning binding and provider are local
test doubles. Run `pnpm verify:cloud-inference` from `mezair-app` with the
pinned Codex CLI before updating either image. It exercises a real local
shell command with a synthetic model tool call, checks token isolation and
counts both model requests. Test the built image and network access on the
target platform separately.

## Per-provider notes

- **AWS (`aws-lambda-microvm`)** — bake this image (or its rootfs) into the
  microVM image referenced by `MEZAIR_AWS_AGENT_SANDBOX_IMAGE`; the run hook
  delivers bootstrap JSON as argv.
- **Cloudflare (`cloudflare-sandbox`)** — built by wrangler from
  `Dockerfile.cloudflare`; the provisioner worker `exec`s the entrypoint with
  `MEZAIR_BOOTSTRAP_JSON` in env. Keep the base tag aligned with the
  `@cloudflare/sandbox@next` package line.
- **Vercel (`vercel-sandbox`)** uses a digest pinned in the customer's
  [project provisioner](../../vercel-provisioner/README.md). The customer
  configures egress there. Only the bootstrap is passed into the command.
- **Mezair-managed (`mezair-managed`)** — uses the Cloudflare image through the
  hosted provisioner behind the backend's `MANAGED_PROVISIONER` binding.

See the [operator guide](../../CLOUD_AGENTS.md) for private route configuration
and release gates.
