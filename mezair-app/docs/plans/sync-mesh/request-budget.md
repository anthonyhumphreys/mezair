# Mesh request budget

Managed Mesh stays available while the host is idle. The service must still
renew leases, validate sessions, enforce device limits and discover changes
after a missed event. A screen with more history should cost the same to keep
open as one with a single item.

## What to count

Count Durable Object invocations separately from Worker requests, bytes,
WebSocket messages, storage operations and local IPC. One HTTPS call can
invoke several objects. Use the [Cloudflare pricing rules](https://developers.cloudflare.com/durable-objects/platform/pricing/)
and check the plan before extrapolating to a bill. The following are workload
estimates for a steady, healthy connection. They exclude start-up, other
clients, alarms, retries, edits, active jobs and other account services.

* A leased worker renewing once per minute makes 1,440 calls per day.
  A companion advertising every ten minutes adds 144. Each reaches the
  session and account coordinators. Checking device count inside live bearer
  validation saves one session call on each eligible hosted renewal.
  Managed presence adds 144 calls at four invocations each. This part falls
  from 5,328 to 3,744 object invocations per day, including for compatible
  older clients.
* In a simulated day with stable push, a worker and an acknowledged
  journal, Desktop rotated 102 times. Each rotation made one refresh,
  socket upgrade, session description, device list, security read, job
  catch-up, Sync pull and dashboard request check. That models 14 object
  invocations, including nested epoch and account metadata lookups.
  A configured recovery key needs another live security read. No local
  recovery key means no second read. Twenty snapshot probes add 40
  invocations. With the renewals above, that models 5,212 invocations
  without a recovery key or 5,314 with one. The simulation observed no
  idle uploads or host discovery after startup.
* Each sync still reads the live device roster and security state before
  using trust information. A durable provider sign-in needs account trust
  before it can bind a device identity. Skip the challenge for an explicitly
  pending, temporary or code-enrolled device, sharing that cycle's unmodified
  roster with revocation checks. Check eligibility again on the next sync.
  Older rosters without a proof method retain the original challenge path.
* Allow 16 object calls per routine rotation including snapshot probes
  and some variance. At 103 rotations per day that puts a fully enabled
  idle host at about 5,392 invocations. A visible idle history panel with
  a populated page adds about 576 over 24 hours, bringing the estimate to
  5,968. Aim for fewer than 6,000 per idle host. Measure actual traffic
  before sizing a fleet.
* The old expanded panel refreshed five endpoints every 15 seconds. At
  eight invocations per refresh this cost up to 1,920 per hour before
  handoffs. Each past handoff added up to 480 per hour. With live hints,
  four visible roster checks per hour include security and worker
  availability. Two consistency checks per hour refresh terminal jobs and
  one page of up to 50 handoffs by scoped local cursor. With an eligible
  peer, budget 20 invocations per hour with no rows and 24 with either
  one or 100 rows. Opening another page or manually refreshing costs a new
  snapshot. On older coordinators, share unchanged terminal summaries
  across polls so moving handoffs alone need frequent reads.
* Discovery checks up to 50 host enrollments per live session read.
  A roster with ten distinct advertised hosts uses one trust read instead
  of ten, in addition to the caller, presence and allocation lookups.
  An older coordinator falls back to individual checks. Host renewals
  request only their own presence entry. The account still checks for
  duplicate machine IDs across every advertisement. In a local Worker
  with one client and ten advertised hosts, discovery took five object
  calls instead of 14. The internal presence reply on release fell from
  5,684 to 671 bytes. Release retained all four checks.
* A pre-fix connector attempting cleanup every 15 seconds while it owns
  nothing can produce 5,760 releases or 23,040 invocations per day. Update
  those installations. Keep real teardown and generation checks intact.
  A new backend cannot stop an old installation's timer.

## Daily quota interruptions

The Free allowance is shared across all Durable Objects on the account.
Use the dashboard's limit alerts and the actual rejection reason to check
exhaustion. [Adaptive analytics](https://developers.cloudflare.com/analytics/graphql-api/sampling/)
can undercount traffic. During the December incident the service was blocked
while the aggregate estimate was still below 90,000. Exclude blocked time
from healthy run rates. A flat usage graph during an outage does not measure
savings.

When the platform specifically reports the Free request limit, return a
retryable 503 and a delay until midnight UTC, capped at 15 minutes to allow
an earlier recovery. Desktop staggers refreshes, retains the session and
never submits expired credentials. Lost replies without an explicit delay
keep their own short retry inside the rotation grace period, even after
a series of explicit delays. Local delegation stays available without
looking up a fleet or cloud destination. Account
changes and vault transitions still discard old discovery results.

## Recovery and responsiveness

Use the bare attempt ID for both live subscriptions and durable pulls.
Desktop through 0.8.34 sent `attempt:<id>` when subscribing. Rejecting
that key caused the client to close the account socket and repeat its
startup reads on every reconnect. Accept that spelling for attempts only,
check the account and store the canonical ID. A subscription refusal
must not tear down other subscriptions. After repeated short connections,
keep the existing jittered backoff until the socket stays live for 30 seconds.
A token rotation during backoff leaves the scheduled dial in place. It uses
the latest token.

Wake and credential unlock share the replacement channel's catch-up.
If the channel stays silent for 400 ms, begin offline recovery. During a
brief replacement, a late hello with the same Mesh revision can reuse
that work. Check the Sync cursor with one snapshot metadata request
because a Mesh revision does not cover synced records. A changed cursor
or failed check still runs the normal cycle. After two seconds from the
start of the replacement wait, a scope change or a different revision,
run full catch-up. Ordinary rotations add no probe.

Before greeting a viewer the server publishes any queued view changes to
existing viewers. This makes the new revision cover jobs committed during
the batching window. If the worker could not check the queue offline, a
matching hello retries that check without rereading unrelated views.
A server delay on a queue read or claim defers the retry until it is due.
A new session, storage lock or worker opt-out cancels that attempt. The
hello also carries a pending disconnect hint so the joining viewer can
check worker availability after the lease expires. Only a later reported
lease deadline can extend the check. The deadline orders display hints
and has no bearing on worker authority. The coordinator stores the deadline
with the revision so hibernation preserves outstanding rechecks. A delayed
queue read checks the session and storage again before claiming work and
before recording or running the returned attempt.

A sealed preparation or start can receive a retry delay before the caller
knows its job ID. Keep that deadline with the saved turn and request ID.
A reconnect or early cancellation must use the same submission and honor
the server delay. Once the ID arrives, a pending cancellation goes directly
to that job. A new turn inherits no delay. Retry a failed Stop automatically
at most three times for that job. After that, show the unconfirmed outcome
and let the user retry when the service delay expires. A missed result after
an acknowledged Stop only retries the result read.

The server includes the journal cursor on individual status frames. Only
consecutive positions advance the observer's cursor. A complete, gap-free
attempt page can also advance over job-only rows in its snapshot. Keep the
existing replay path when a position is missing or the server omits the
cursor. Against a local Worker with three new statuses per minute over
ten one-minute renewals, Desktop 0.8.31 and 0.8.34 each received 195
status frames. The updated client received 30. Encoded size fell from
60,597 to 9,336 bytes, excluding WebSocket overhead. A client that missed
one frame received 32 frames and showed all 30 updates once, without
an additional history pull. All four clients made the same ten renewals.

Limit the full encoded live frame to 16 KiB. Flush large batches early and
report an explicit gap if an individual encoded frame still exceeds the limit.
Recover the text from the durable journal. When many gaps arrive during
one pull, share that read and check again from the updated cursor. In the
50-gap fixture this takes two pulls instead of 51. The journal retention
and per-job limits still apply. Ignore positions already delivered for that
stream. A completed history read has no subscription to renew. A transient
failure gets up to three retries at 2, 8 and 32 seconds, respecting a longer
server delay. Detaching the last listener cancels them. Empty archive pages
can advance the cursor when they cover another attempt. Stop before the
first unread archive segment even when newer hot rows are available.
Consecutive stdout or stderr chunks share one frame with text offsets.
The receiver can drop individual chunks it has already displayed.

The existing hibernating socket negotiates `mesh.views-changed/1`. Its
durable stream and revision cover device, job and handoff changes. A gap
triggers fresh visible snapshots. A successful routine session replacement
at the same revision leaves unchanged views alone. Old servers, disconnection
and failed refreshes retain fallback reads. Respect server retry delays.
Clear display state on lock, identity change or revocation. Only an explicit
expiry of the same session can preserve a pending recovery panel. Finish a
delayed issuance only for the exact envelope the server accepted. A generic
refresh denial from an older server can also mean revocation, which
invalidates the code. Dispatch, approvals, trust, ownership and lease
fencing always use live checks.

Opening the destination picker or switching back to a stale view rechecks
the data. A closed picker in local chat needs no recurring remote roster
reads. Hidden views do no periodic network work. A failed activation parks
only when the active failed turn, relinquished generation, scoped source and
target all match. A user retry runs on the target. Unknown outcomes require
checking the destination before repeating any work. Missing cards, cancelled
activations and uncertain completions still get recovery reads. An unchanged
pass backs off from 25–35 seconds to at most 15 minutes. A change hint or
local retry brings the next check forward. Repeated hints never postpone a
pending check. Local preparation and sign-in events wake the move prompt
even when the server has no hint support.

Startup and timer recovery use the same enrollment check for old journals.
A missing create can retire an empty reservation without changing ownership.
If the transfer reply is lost, read the handoff once. While the result is
unknown the source continues to reject turns. Only a confirmed pre-transfer
cancellation or failure for the same session, enrollment and generation
allows it to resume. The normal transfer path makes no extra requests.
A completed transfer with a lost activation reply stays eligible for
recovery until its chat appears or its ownership generation is superseded.
A definitive source or payload mismatch
parks that exact request and preserves the journal for diagnosis.

Use the current credential on every handoff request after verifying the
original session. Save the process group or child ID in the same transaction
that closes the local message gate. A move joins any stop in progress.
A zero records an observed absence.
Record the kernel’s boot ID locally with the stop target when available.
Probe a detached process locally before another recovery read. A reboot
can explain a reused ID only if the boot ID changed and no provider is
registered. A clock change proves nothing. Schema 134 leaves older boot IDs
empty. If the process might still be running, record the first observation
and wait for exit or a subsequent verified reboot. Without a reliable boot ID
the provider must exit. No boot IDs leave the machine.
Never send a termination signal to a saved ID. Persist rollback intent
with the checkpoint and clear it only on a valid acknowledgement. If
disconnected, retry the failed transition from the last verified state. A competing
ownership change stops cleanup. If the server reports a conflicting move
after its empty reservation was retired, verify that exact ID, scope, source
and generation before clearing it and retrying the new creation once. Sign-out
fences in-flight recovery and stops the timer before remote revocation.

After an actual worker disconnect, schedule one shared roster check when
the lease can have expired. A replacement socket within two seconds of a
routine rotation skips this check. A failed rotation still triggers it.
Active approvals retain their short fallback and expire on screen.
Display a confirmed decision immediately and let the next job notice
refresh the view. A delayed snapshot cannot reopen an acknowledged action
in the expanded view. Check once after 400 ms if a live notice never arrives. Clients
without live notices refresh immediately. In a Chromium fixture with a
local Worker, 30 approvals in expanded Settings required 60 job lists and
60 detail reads after loading, down from 90 of each. Each decision still
requires its own write and a live verification by the worker. On wake
the worker verifies the exact pending request and live job, attempt, owner,
incarnation, fence and both lease deadlines. For a grant on older servers,
read the job and the worker in parallel. Neither read renews a lease.

## Release checks and rollback

1. Run the Mesh view, refresh, worker, handoff and two-profile tests in
   Desktop, the hosted backend suite and `pnpm verify:mesh-devices`.
   Exercise an old socket, a changed cursor during rotation, multiple
   windows, lock during a read and an interrupted token response.
2. In staging, compare a closed picker, expanded terminal job, hidden
   window, 0, 1 and 100 handoffs, retry on target and a live approval.
   Measure from mutation to visible change on two physical networks.
   Target p95 below one second on a healthy connection. Local renderer
   timing excludes transit and the coordinator's 150 ms batch window.
3. Compare two full UTC days at similar active worker-hours, client versions,
   foreground time and jobs. Target under 50,000 per day for the incident
   footprint. Compare aggregate service counts with sampled `feature.usage`
   operation, request size, latency and read path. Keep identifiers, request
   contents and credentials out of telemetry. Sampling can miss rare paths.
4. Hold rollout for a missed decision, stale permission, wrong owner or
   incorrect lease. Set `MEZAIR_MESH_VIEW_HINTS=false` to return newly
   connected clients to fallback reads. Set `MEZAIR_MESH_INLINE_RENEWALS=false`
   to restore separate device checks. Verify the next hello and sampled
   renewal path. These switches are independent of managed endpoint enablement.
   Revert the Worker version if required. No change to the billing plan is required.
5. Let deferred preparations, starts and Stops settle on the current build
   before rolling back a profile. Older builds can replay a saved request
   before its server deadline or lose an unconfirmed Stop.
6. Before opening a profile in a previous signed Desktop build, reconcile all
   pending source transfers on the current build. Check that the original
   provider and its process group have exited and that source ownership agrees
   with the server. A remote cancellation alone cannot prove exit. If a source
   remains relinquished or in `cancel-pending` with an unconfirmed stop, leave
   the profile on the current build until recovery completes. Older builds may
   reopen that source while its provider is still running.
