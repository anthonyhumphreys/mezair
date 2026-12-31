# Headless daemon (DAEMON-01)

Runs Mezair's host services — sync runtime, mesh worker, companion server — as a plain Node process on an always-on machine. No Electron, no renderer, no IPC.

For a coordinated desktop, daemon, dashboard, and iPhone rehearsal, follow the
[four-device test plan](four-device-test-plan.md).
For the operator-controlled direct host-session rollout, see
[host connections](host-connections.md).

## Install or upgrade

Choose a Desktop release that includes the daemon archive. Use the same version
on both hosts. Install Node.js 22.13 or later and npm. If prebuilt native
modules are unavailable, npm also needs Python and a C++ toolchain. This
example uses the GitHub CLI and a user-owned prefix on macOS or Linux.

```sh
version=0.8.31  # replace with the release you selected
archive="mezair-daemon-$version.tgz"
gh release download "app-v$version" -R anthonyhumphreys/mezair -p "$archive" -p "$archive.sha256"
shasum -a 256 -c "$archive.sha256" || exit 1  # or sha256sum -c on Linux
prefix="$HOME/.local/share/mezair"
npm install --prefix "$prefix" --omit=dev "./$archive"
export PATH="$prefix/node_modules/.bin:$PATH"
mezair-daemon --version
```

The archive includes the Node bundle and runtime assets. npm installs its
platform-specific dependencies. For an upgrade, stop the service first,
keep its profile and vault, repeat the install for the new release and
verify the version before restarting. The daemon has its own profile.
Keep it separate from Desktop and other hosts.

## Build

```sh
# From the repository root
node .github/scripts/prepare-desktop-clis.mjs
cd mezair-app
pnpm install --frozen-lockfile
pnpm run build:daemon
# For the examples below, use the local build in this shell.
alias mezair-daemon='node dist-daemon/mezair-daemon.mjs'
```

Check the built entry point and exercise two disposable devices before a rollout.

```sh
pnpm --dir cloud/backend install --ignore-workspace --frozen-lockfile
pnpm verify:daemon-cli
pnpm pack:daemon
pnpm verify:daemon-device-auth
pnpm verify:daemon-package --mesh
```

The CLI check verifies clean JSON, process exit and preservation of active jobs.
The package check verifies the checksum and runs the CLI after an isolated npm
install outside the checkout. Device authorization uses an in-memory WorkOS
provider. The `--mesh` test runs Desktop services, the installed daemon and a
loopback Worker with separate databases and vaults. It verifies mutual
approval, workspace selection, a sealed job, opt-out and revocation. These
checks use temporary credentials and leave the everyday profile untouched.
For a source-only rehearsal, use `pnpm verify:mesh-devices`.

If this checkout most recently built or ran Electron, run
`pnpm run rebuild:native:node` before starting the daemon. Desktop `pnpm dev`
and `pnpm build` rebuild native modules for Electron again.

The bundle stubs `electron` out entirely. `app.getPath` resolves under the data
directory and UI surfaces are inert. Existing `.daemon-key` installations retain
their legacy encrypted storage; new profiles explicitly configure a vault.

## Credential storage

Run `mezair-daemon vault status` on the host before signing in. If the top-level
state is `ready`, keep the existing storage. On a new macOS or Linux profile
with storage `unavailable` and no configured vault, create a key file once.
Keep it outside the data directory and its backups.

```sh
mkdir -p -m 700 "$HOME/.mezair-keys"
mezair-daemon vault setup --key-file "$HOME/.mezair-keys/daemon.key"
mezair-daemon vault status
```

The key directory must belong to you and prevent other users from writing to it.
If a configured key file becomes unavailable, restore the original key and its
owner-only permissions. Keep the profile and vault configuration intact.

For a passphrase vault (required on new Windows hosts), pipe at least 12
characters from a secret manager to `mezair-daemon vault setup --passphrase-stdin`
once. Each process starts locked. Pipe the same passphrase to
`mezair-daemon sign-in --vault-passphrase-stdin` and
`mezair-daemon run --vault-passphrase-stdin`. Never pass the secret as an argument.

See [credential storage](../../plans/sync-mesh/credential-storage-fallback.md)
for migration, locking and backup/restore instructions.

## Sign in

From 0.8.31, `mezair-daemon sign-in` uses the Mezair-hosted API by default.
Run `mezair-daemon sign-in --help` to see the URL for your build. To use a
different WorkOS backend, run `mezair-daemon sign-in --api-url https://sync.example.com`.
The daemon uses WorkOS Device Authorization. Open the verification URL it
prints on any device with a browser.

Before using this flow, the backend descriptor must advertise
`workos-device`, and its WorkOS AuthKit application must be a public client.
The descriptor's `auth.publicClientId` is the WorkOS public client ID. Do not
configure a client secret or WorkOS API key on the daemon. Device Authorization
must be enabled for the client; it does not need a redirect URI. See the
[WorkOS CLI Auth flow](https://workos.com/docs/authkit/cli-auth) for the
provider-side setup and polling contract.

```sh
export MEZAIR_DATA_DIR=~/.mezair-daemon   # optional; this is the default
mezair-daemon sign-in
```

The command checks credential storage, discovers and pins the backend, prints
the verification URI and public **WorkOS sign-in code**, and waits for approval
until the code expires. Enter that code only on the WorkOS page to sign this
daemon into your account. Device verification uses a separate code. The
daemon never prints the private device code, access token, or refresh token.
Press Ctrl-C to cancel; the command exits with status `130` and never clears
saved session state. A daemon with an existing session must be signed out
before starting a new sign-in.

Browser approval can succeed even if the account has no free device slots.
Check the device list for the same account and backend you selected. For
Mezair production, open [Account → Devices](https://mezair.dev/account/devices).
For staging or a custom backend, open Settings → Sync & Mesh → Enrolled devices
on a computer connected to that service.

- At the device limit, revoke only a device you no longer use.
- If the session could not be saved, check `mezair-daemon vault status` and
  profile write permissions. The backend has already enrolled this host.
  Revoke only that new entry if you can identify it.

Older versions may report a generic sign-in failure in either case. Keep a
working vault intact. Repeat the original command with the same flags,
including any `--api-url`, and enter the new code.

Pass `--worker` only when this host should opt into Mesh execution:

```sh
mezair-daemon sign-in --worker
```

The worker choice is device-local and independent of authentication. Without
the flag or a saved `worker on` choice, sign-in does not grant worker
permission. The sign-in result reports whether the account's encrypted key is
ready and gives the next step for that account's device policy. Start the
long-running services with `run`.

The WorkOS sign-in code is separate from the nine-digit **device-verification
code** (SAS). The SAS confirms the two device identities; only use it after
both signed-in devices show the same value. For manual approval, run
`mezair-daemon security devices` on each device and use its numbered list to
select the other device. You can also pass an enrollment ID for scripting.
The one-shot sign-in publishes the daemon identity before it returns.

```sh
# New daemon: show the code for the existing trusted device.
mezair-daemon security devices
mezair-daemon security verify <existing-device-number>

# Existing daemon: show the same code for the new daemon.
mezair-daemon security devices
mezair-daemon security verify <new-device-number>

# New daemon: accept the encrypted key from the existing daemon.
mezair-daemon security approve <existing-device-number> --verification-code <NNN-NNN-NNN>

# Existing daemon: trust the new daemon and send its encrypted key.
mezair-daemon security approve <new-device-number> --verification-code <NNN-NNN-NNN>
```

Both devices must approve the same code. In the desktop app, open **Settings →
Sync & Mesh → Devices**, select the daemon, and compare and confirm the code
shown by the daemon. A second daemon uses its own device number for the new
daemon in `security approve`. Approval on the existing device sends an
authenticated encrypted key wrap; approval on the new daemon accepts that
wrap locally.

With automatic connection enabled, a future WorkOS-authenticated device is
trusted automatically and receives its encrypted key from a trusted device
when that device is online. An offline trusted device cannot send a key; the
new daemon waits until one is available. The saved recovery code can unlock it
without another device being online:

```sh
mezair-daemon security unlock --stdin
```

Recovery is an offline fallback, not the automatic connection policy. On a
WorkOS backend, `mezair-daemon security setup` configures recovery with
automatic connection for future WorkOS-authenticated devices. They can receive
their encrypted key when an existing trusted device is online. To choose
manual approval during initial setup, pass `--policy require-approval`. Other
backends keep their current default policy unless a policy is selected
explicitly. Both modes configure a recovery code, which is printed once and
should be stored securely. Setup only applies before recovery has been
configured; use `security policy` to change an existing account's future-device
policy.

## Enrollment-code bootstrap

The CLI code path is for compatible self-hosted backends that advertise
`enrollment-code` and do not require WorkOS Device Authorization. Hosted
WorkOS backends use the `sign-in` flow above; `enroll --code` and `enroll
--pair` reject those backends and direct operators to WorkOS sign-in.

```sh
export MEZAIR_DATA_DIR=~/.mezair-daemon   # optional; this is the default
mezair-daemon enroll --api-url https://<self-hosted-backend> --code <CODE>
```

This discovers `<base>/.well-known/mezair-backend`, pins the backend, redeems the
code, enables sync, and stores the device session. Add `--worker` to also opt
the host in as a mesh worker. `--pair` accepts a user-device pairing payload on
compatible self-hosted backends. Internal ephemeral environment enrollment
uses `mezair-daemon enroll-environment --api-url <backend> --code <code> --worker`
from the worker image. The command is not an authorization flag: the runtime
accepts it only when the backend confirms the redeemed code created an
ephemeral enrollment. This is not a human device sign-in flow.

## Run

```sh
mezair-daemon run
```

Only `run` starts the live Sync socket, worker leases, companion server
(port 47631 by default) and endpoint advertisement. A second host using the
same profile exits before startup recovery. Stop the service with its service
manager, or use Ctrl-C for a foreground host, before changing worker settings,
companion settings, the default permission tier, sign-in or vault settings.
Also stop it before using `security` commands other than `security status`.
Device verification can pull Sync data and needs exclusive access to the
profile. Restart the service afterwards. Per-device companion policy changes,
`status`, `security status` and `worker mode` inspection remain available live.

If Desktop or another service already uses port 47631 on this machine, choose
a free port for the daemon before starting it. For example, run
`mezair-daemon companion on --port 47632`. This choice persists across restarts
and applies to the shared direct Mesh listener even with `companion off`.

For unattended use, copy the launchd or systemd user template from
`$prefix/node_modules/mezair-daemon/daemon/` (or `mezair-app/daemon/` in a
checkout). Replace `__MEZAIR_APP_DIR__` with the absolute package directory
containing `dist-daemon/` and `__HOME__` with your home directory. Ensure
the service PATH includes Node and any required provider CLIs. These
templates assume the vault can unlock without interactive input.

## Direct host sessions

The direct Mesh host endpoint is available by default once the daemon has an
active signed-in Sync scope. Run the daemon normally; no endpoint flag is
required in the process or its launchd/systemd service environment. This is
independent of `mezair-daemon worker on|off` and the companion preference. It
does not opt the daemon into Mesh job execution.

Managed connectors are also available by default. They start only when the
backend has managed provisioning enabled and its provider configuration is
complete. Explicit runtime `MEZAIR_MESH_MACHINE_ENDPOINTS=false` or
`MEZAIR_MESH_MANAGED_ENDPOINTS=false` can disable the respective client path.
The host needs a trusted, executable `cloudflared` supplied by the
operator or packaged with the application; the daemon does not install or
update it. The runtime checks execute permission but does not check the
binary's owner or parent-directory permissions. Use a path writable only by
the intended administrator. See [host connections](host-connections.md) for
the broker, tunnel and acceptance details.

## Operate

`status` reads the saved profile and worker lease. The JSON connection state
belongs to the short-lived command. Check the service manager and host logs
for the live socket. Database diagnostics go to stderr so a script can parse
stdout directly.

```sh
mezair-daemon status                              # readable runtime + worker status
mezair-daemon status --json                       # machine-readable runtime status
mezair-daemon security status                     # readable trust, key, and recovery status
mezair-daemon security status --json              # machine-readable security status
mezair-daemon security devices                    # numbered device list
mezair-daemon security devices --json             # include enrollment IDs for scripts
mezair-daemon security verify <device-number>     # show the 9-digit device-verification code
mezair-daemon security approve <device-number> --verification-code <NNN-NNN-NNN>
mezair-daemon security setup                      # WorkOS default: automatic connection; prints recovery once
mezair-daemon security setup --policy require-approval
mezair-daemon security unlock --stdin             # read the saved recovery code from stdin
mezair-daemon security unlock --file <path>       # read an owner-only (0600) code file
mezair-daemon security policy require-approval    # change future-device trust policy
mezair-daemon security recovery-replace           # rotate recovery; prints the new code once
mezair-daemon policy list                         # per-enrollment tiers seen by this host
mezair-daemon policy set <enrollmentId> observe   # grant a tier (device must have contacted first)
mezair-daemon policy forget <enrollmentId>        # next contact re-pends
mezair-daemon policy default-tier observe         # auto-grant tier for first-seen enrollments
mezair-daemon worker on|off
mezair-daemon companion on|off [--port <port>]
mezair-daemon sign-out
```

On a WorkOS backend, `security setup` defaults to automatic connection for
future WorkOS-authenticated devices. They can receive an encrypted key wrap
from an existing trusted device when that device is online. The setting does
not retroactively change enrollments that were already pending. Under automatic
connection, account sign-in is sufficient to join a new device, so protect the
account login. To select manual approval during initial setup, use
`security setup --policy require-approval`; compare the same device-verification
code on both devices before approving. Existing configured accounts keep their
current policy until an operator runs `security policy` explicitly.

A recovery code is accepted only through stdin or a regular owner-only file;
do not put it in a command argument or environment variable. Setup and
replacement print the new code once on stdout; save it before the command
exits. `security status` reports whether this device has an encrypted account
key and whether recovery is available locally.

Device trust does not enable the mesh worker or grant companion observe,
approve, or steer permissions. Self-hosted enrollment saves an enabled
Sync profile. WorkOS `sign-in` saves authentication. Both return to the shell.
Use `run` to start serving. The host accepts jobs only after explicit opt-in
with `--worker` or `worker on`.

The destructive encrypted-account reset is deliberately not a daemon command.
Use the desktop/account security flow with its exact confirmation and account
identity guard; it preserves hosted billing continuity while discarding the
encrypted data generation. Full account deletion follows the separate
[account-deletion runbook](account-deletion.md).

## Security notes

- Protect the profile (`~/.mezair-daemon`) and keep the vault key separate from backups. Legacy installations may still contain a `.daemon-key` alongside their encrypted session. Revoke the enrollment if a device or its secrets are lost.
- `default-tier` is a real grant, not a convenience: `observe` exposes workspace/session reads to every enrollment on the account. `steer` should essentially never be a default.
- Job kinds needing provider CLIs (codex etc.) only work if installed on the host — capability reporting reflects what exists.
- Revocation propagates on the same paths as desktop: session kill at the backend, attestation cache expiry (≤60s) on direct companion connections.
- Replacing recovery replaces the current envelope and advances the account
  security revision. New-device recovery must use the newly printed code and
  current envelope; an old cached bundle, if retained with its old code, can
  only open the historical key versions it contains.

## Job permission modes

A worker's maximum is local to that machine and defaults to `on-request`.
Inspect or change it before choosing unattended execution:

```bash
mezair-daemon worker mode
mezair-daemon worker mode full-access
mezair-daemon worker mode workspace-auto
mezair-daemon worker mode on-request
mezair-daemon worker mode read-only
```

The requested job mode is capped by this maximum. Full access must be selected
by both the submitting job and target to run without restrictions. Approval
mode accepts decisions from another trusted device through Mesh, so the target
needs no desktop window. Workspace automation and read-only commands use the
installed Codex app-server sandbox without a model turn; there is no unsandboxed
fallback if the CLI or sandbox is unavailable. Workspace automation disables
network access. Stop the service before changing its maximum. A downgrade
requests cancellation of any outstanding attempts.
