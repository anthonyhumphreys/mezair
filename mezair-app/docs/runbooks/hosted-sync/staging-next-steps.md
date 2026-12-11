# Stage Sync and Mesh

Use the [decision record](../../plans/sync-mesh/decisions.md) for the trust model
and the [launch checklist](launch-checklist.md) for release evidence.

## 1. Check the candidate

Run these read-only checks from `mezair-app`. Choose the branch that supplied
the deployment. A new commit must have its own matching run.

```sh
pnpm staging:status --ref main
pnpm staging:status --ref develop
```

The backend check requires the latest staging workflow to have succeeded for
the selected SHA. It also checks public discovery, the deployment ID, the
WorkOS issuer and client, secret names and the saved rollout settings.
A passed backend check leaves desktop packaging and physical testing open.

For an open desktop PR, run `pnpm staging:status --pr <number>`. This also
checks the PR head, checks and matching desktop previews. The local checkout
is reported separately. An uncommitted change has no deployed SHA.

For local coverage, install the backend dependencies and follow the
[daemon checks](headless-daemon.md#build). The independent profiles exercise
real encryption and job transport on loopback. Separate networks, live WorkOS
and a paid worker require their own evidence.

## 2. Deploy the backend and obtain a desktop preview

The [staging workflow](https://github.com/anthonyhumphreys/mezair/actions/workflows/sync-backend-staging.yml)
runs on relevant pushes to `develop`. For a reviewed deployment from `main`
or a change outside the path filters, dispatch that workflow on `main` or
`develop`. Confirm the remote commit and the returned run before testing.

```sh
gh workflow run sync-backend-staging.yml --ref main
gh run list --workflow sync-backend-staging.yml --limit 3
gh run watch <run-id> --exit-status
pnpm staging:status --ref main
```

This workflow retains the existing staging Worker, D1 and R2 bindings. Checkout
and Mezair Cloud Agents stay disabled. The saved managed endpoint setting is
preserved. An enabled tunnel pilot also requires a valid domain and dedicated
tunnel secrets. Run a paid signup rehearsal only on a separately reviewed
Stripe test-mode deployment. Account admission alone does not authorize writes.

To request a desktop preview from a PR branch, substitute the actual number.
The workflow verifies that the branch still points to that PR's head.

```sh
pr=123
head_sha="$(gh pr view "$pr" --json headRefOid --jq .headRefOid)"
branch="$(gh pr view "$pr" --json headRefName --jq .headRefName)"
gh workflow run app-candidate-preview.yml --ref "$branch" -f pull_request="$pr" -f head_sha="$head_sha"
pnpm staging:status --pr "$pr"
```

Use the matching isolated macOS and Linux packages and checksum manifests
from the [candidate workflow](https://github.com/anthonyhumphreys/mezair/actions/workflows/app-candidate-preview.yml).
They are unsigned, target staging, use separate data and have updates disabled.
See [candidate previews](../../candidate-previews.md) for platform details.
Confirm the website commit and the staging WorkOS callback on
`staging.mezair.dev` before signing in. Leave production hostnames untouched.

## 3. Physical-device rehearsal

Use one disposable staging account and two physical machines. The candidate
preview provides an isolated desktop profile. Give a daemon its own protected
`MEZAIR_DATA_DIR`; keep your everyday profile and repositories out of this test.
Use a disposable repository for commands that write files.

Follow [staging acceptance](staging-acceptance.md) in order. The required results are:

- [ ] Website and both machines sign in to the same admitted test account.
      Complete Stripe test-mode checkout on the reviewed paid-flow deployment.
      Approval alone must not enable hosted writes; no organisation is required.
- [ ] A new workspace starts Local. Opting it into Sync transfers its portable
      definition and preferences. The other machine links or clones its own
      checkout; repository files, Git history and uncommitted changes are not
      uploaded by workspace Sync. Opt-out leaves local work intact.
- [ ] Onboarding offers one hosted sign-in action and a local-only choice. Save
      recovery, use the default automatic connection (or optionally enable mutual verification),
      and confirm the local-item preview before enabling Sync. Automatic connection
      waits clearly for an online trusted device. A device becomes a Mesh worker
      only after its separate opt-in.
- [ ] On a Linux machine without an OS keyring, create a passphrase vault in the
      onboarding screen. Restart and unlock it there, confirm the same device
      resumes, and test cancelling browser sign-in before continuing locally.
- [ ] A harmless job completes on the second machine. Approval, denial,
      cancellation and the worker's maximum permission mode behave as shown.
- [ ] When the tunnel pilot is enabled, use a trusted `cloudflared` installation on each host to confirm
      managed allocation and first connection. Test host sessions across
      separate WANs, disconnect, sleep/resume and reconnect without duplicate
      commands or silently lost output. A separate private network is not
      required for the managed route. Current desktop and daemon builds enable
      host connections by default; follow [host connections](host-connections.md)
      for prerequisites and diagnostics. Worker execution still needs opt-in.
- [ ] Revoking a device closes its access within the documented maximum
      60-second trust window; a fresh enrollment reconnects.
- [ ] Restore and deletion work on the disposable account. Record any failed or
      unavailable gate as FAIL or BLOCKED, with its cause.

Record the candidate SHA, backend run/version, website URL, artifact checksum and
results. Keep recovery codes, tokens and secret values out of this record. The [four-surface checks](four-device-test-plan.md) cover
browser, mobile and Raycast tests when those clients are included in the pilot.

## 4. Managed endpoint evidence and cleanup

This optional pilot provides host reachability. Check the protected staging
configuration before testing. The [transport evidence](staging-transport-evidence.md)
records a previous synthetic test. It cannot establish current tunnel rollout,
token permissions or application-level connectivity.

The former synthetic transport-smoke helper used admin-issued durable enrollment
codes. It was removed on 7 October when hosted devices became WorkOS-only. Do
not restore an admin enrollment bypass to repeat that test. Repeat transport
checks through a disposable WorkOS account and the physical-device acceptance
steps above. Release active managed endpoints and confirm provider cleanup
before deleting the disposable account; a rate-limited audit is not proof of
deletion.

To disable staging managed allocation, save the rollout flag as `false` and
deploy. Release active hosts first and verify provider cleanup. Check production rollout separately. Client availability does not enable a backend.

## 5. Merge and public rollout

Merge only after current-candidate CI, review dispositions and core staging
acceptance pass. The [launch checklist](launch-checklist.md) separates those
gates from public rollout. Production resources and flags are a later operator
action.

Managed reachability still needs provider capacity, permitted-traffic and billing
evidence. Mobile native WebSocket buffering still needs a bounded transport or
an explicit rollout decision backed by physical-device resource tests. Keep
Mezair Cloud Agents disabled throughout this release.
