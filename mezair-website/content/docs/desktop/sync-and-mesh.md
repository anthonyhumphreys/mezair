---
title: Sync and Mesh
navTitle: Sync and Mesh
description: Connect your machines, choose what syncs, run remote jobs and move sessions in Settings → Sync & Mesh.
product: Mezair Desktop
section: Guides
journey: build
order: 200
---

# Sync and Mesh

Open **Settings → Sync & Mesh** to connect your machines, choose which
workspace settings sync, run remote jobs and move sessions between devices.
Synced content is encrypted before it leaves your device. A computer can
sync without accepting remote jobs. You choose which devices can run them.

Everything here is optional. New workspaces default to Local. Sync & Mesh,
including LAN-first Mesh routing, is in beta.

![Sync and Mesh status for this device: connected to a self-hosted Cloudflare backend, Sync on with the live connection up, and this device allowed to run Mesh jobs.](/screens/mesh-status.webp "Settings → Sync & Mesh on a connected device.")

## Connect two computers

1. On the first computer, choose your backend and sign in. Save the **Sync
   recovery code** somewhere safe. This code restores encrypted account
   access if you lose your trusted devices. The local vault passphrase
   unlocks secrets on just one computer.
2. Keep that computer online. On the second, sign in to the same backend
   and account. For manual verification, compare the codes on both screens
   before approving. If no trusted computer is available, enter your saved
   recovery code in the app.
3. Choose **Review local items** when prompted and decide what to connect.
   Leave workspaces that belong on one computer set to **Local**.
4. To run a task on the second computer, enable **Allow this device to run
   Mesh jobs** there. Check its provider login, repository mapping and access
   limit. Keep the computer awake. In a new chat on the first computer,
   choose it under **Run on**. The destination can restrict the requested
   permissions further.

For a task on Codex Cloud, Devin Cloud, Claude Code on the web or Grok Build
Cloud, use [Provider cloud sessions](/docs/desktop/provider-cloud-sessions).
Those services have their own account permissions and billing.

## Account backend modes

The panel offers four account backend modes:

| Mode | Behavior |
| --- | --- |
| Local only | No account backend is connected. A remembered backend is paused, not forgotten. |
| Mezair-hosted | We run the backend for you. The closed beta requires waitlist approval to sign up and an active subscription to use hosted Sync & Mesh. Checkout and production hosting are not available yet. |
| Your Cloudflare | A backend you deploy to your own Cloudflare account with `mezair-cloud mesh`. |
| Compatible backend | Any URL implementing the Sync v2 and Mesh v2 profiles. |

Pinning a backend stores the association only. No data uploads until you
sign in and choose Sync for a workspace. See [Self-deploy](/docs/sync/self-deploy)
for the deploy path, [Conformance](/docs/sync/conformance) for proving a
third-party backend, and [Hosted](/docs/sync/hosted) for the state of the
operated service. Hosted writes require paid or beta access. Running your own
backend carries no Mezair subscription charge. See [pricing](/pricing).
Authentication, account security and deployment limits still apply.

### Workspace scope

Choose Local or Sync for each workspace; Sync never turns on just because a
backend is configured or a remote job is prepared. Sync carries workspace
definitions, workflow templates, custom agents, and selected settings.
It excludes repository files, provider credentials, machine paths and chat
transcripts. Sending a remote job separately shares a task with the worker.
The worker needs access to the checkout and provider. Review the destination
and any credential grant before sending.

### Live host routes

The app selects a route automatically. Supported upgraded clients send live
commands and receive live output through an authenticated, encrypted session
with the enrolled host when a route is enabled and reachable. If a host route
is unavailable, the supported account path continues to coordinate durable job
decisions; it does not make a sleeping host available.

Routing is LAN first. Desktop, the headless daemon and the native mobile app
try the host's LAN-address candidates first, then other private routes,
explicit HTTPS and managed ingress. A managed route needs a provisioned,
enabled endpoint and passes through the provider's proxy, so it is not
peer-to-peer; availability depends on the deployment. When a better route
appears, the live session switches only after the replacement has
authenticated and caught up. Requests already sent stay on their original
connection, and commands are never resent. Connection details label a
LAN-hinted route `Direct`: that is the host's address hint, not proof of a
physical LAN path. Your backend still admits and authorises every session, so
this is not offline operation. Details:
[LAN-first Mesh routes](/docs/sync/lan-first-routes).

## Signing in and enrollment

Choose an available backend in the panel. Desktop builds with hosted access
include the hosted endpoint. For your own build you can set
`MEZAIR_HOSTED_BACKEND_URL`. Hosted website sign-in uses a WorkOS session;
desktop sign-in uses the backend's advertised OIDC/PKCE flow with the public
desktop client id and callback `http://127.0.0.1:<ephemeral-port>/callback`.
These are separate credentials and channels. New hosted accounts use
automatic connection by default; choose code verification in Sync & Mesh
settings for a manual check. The result is a device-scoped credential, not
your account password, and you can revoke it per device. Enrollment mechanics:
[Devices and sign-in](/docs/sync/devices).

## Devices

The Devices section lists every enrollment on the account: name, enrollment
id, age, and status. Rename a device (submitting an empty name clears it) or
revoke one. Revocation is account-scoped, ends that device's session
immediately, and is idempotent. The current device cannot be revoked from its
own UI. Revoke it from another enrolled device to avoid stranding the
session.

Where you revoke matters. A revoke initiated in the app rotates the account
data key, so the revoked device cannot read anything written after rotation.
A revoke from the web account area severs the session only. Key rotation:
[Encryption](/docs/sync/encryption); roster mechanics:
[Devices](/docs/sync/devices).

![Enrolled devices: Dana's MacBook Pro marked This device, studio-mac trusted by pairing, build-box trusted by manual approval, and old-imac revoked, each with Rename, Compare and verify, and Revoke.](/screens/mesh-devices.webp "The device roster shows how each device became trusted. Revoked devices stay listed for audit.")

## Remote executions

The Remote executions section lists jobs this account dispatched to enrolled
devices: source and target devices, placement explanation, and state. States
are labelled honestly: `Stopping…` while cancellation propagates, and
`Lost contact` when the outcome is genuinely unknown. Lost contact is never
presented as cancelled.

Expanding a job shows its attempts, each with a lease and worker incarnation.
On a live attempt, **Watch** streams activity: durable replay fills history,
live frames append, and gaps in the stream are marked rather than hidden.
Pending approvals show the action digest and expiry, and Approve/Deny only
appears where this device is actually permitted to decide. Job lifecycle and
placement rules: [Mesh jobs](/docs/sync/mesh-jobs).

![Mesh jobs: a start-session job running on studio-mac with its attempt stream open, including a marked gap; other jobs read Needs approval, Completed, Lost contact, outcome unknown, and Stopping.](/screens/mesh-jobs.webp "Remote executions with a watched attempt. Lost contact is never shown as cancelled.")

## Running jobs on this device

The mesh worker is opt-in and device-local. The flag never syncs, so there is
no account-level "run jobs everywhere" switch. Enabled, this machine claims
account jobs it is capable of running; each attempt executes in an isolated
per-attempt worktree at the pinned commit and returns results as artifacts.
A headless daemon host mode exists for always-on mesh workers. Job execution
and sealed artifact storage: [Mesh jobs](/docs/sync/mesh-jobs) and
[Artifacts and shares](/docs/sync/artifacts-and-shares).

## Moving a session between devices

Session handoff starts in the run view, not in Settings. The ownership strip
under the agent map shows which device owns the session; **Move** lists
eligible devices and starts a handoff. Mezair checks readiness first. A dirty
tree or unpushed commits block with concrete remediation rather than failing
mid-transfer. Then the source quiesces, captures an exact-commit checkpoint,
and ownership transfers at a fenced generation. No live process migrates; the
target resumes from the checkpoint. The protocol:
[Session handoff](/docs/sync/session-handoff).

![Two session ownership strips: Session on this device with Move session open listing studio-mac and build-box, and Session on moving to studio-mac, source quiescing.](/screens/mesh-session.webp "The ownership strip under a run, idle and mid-handoff. The state shown is the real handoff state.")

## Your data

The Your data section exports every synced entity to a portable JSON document
and imports through a staged preview: creates, unchanged, conflicts, and
invalid entities are counted and listed before anything applies. Account
deletion is a durable operation with a visible status: it purges server-side
state and signs every enrolled device out. Formats and lifecycle:
[Data portability](/docs/sync/data-portability).

## What the backend can see

Workspace Sync stores encrypted content. The backend can see operational
metadata such as entity IDs, types, revisions, sizes, timestamps, job status
and the device roster. The worker and the provider you choose can read what
they need to execute your task. See [Encryption](/docs/sync/encryption).

**Update both ends before running private jobs.** Desktop 0.8.3 requires a
worker that supports encrypted-only results. Older workers could send a
plain-text copy of a reply or error in the job report alongside the encrypted
result. Upgrade the worker or daemon as well as the sending Desktop. If you
run your own backend, update it too. Upgrading leaves historical records
unchanged.

If Desktop cannot open a completed reply, inspect the remote checkout
before repeating the task. It may already have changed files.

[External agent chats](/docs/desktop/external-agents#what-the-endpoint-receives)
send conversation text directly to the configured AG-UI endpoint over a
separate connection.

For the architecture, contract, and threat model behind the panel, start with
the [Sync & Mesh overview](/docs/sync/overview). Current rollout state:
[Status and limits](/docs/sync/status-and-limits).
