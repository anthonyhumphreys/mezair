# Android Companion parity plan

Use Desktop 0.8.16 and iPhone build 23 as the comparison. Android work is on hold. Rebase a dedicated branch on the released commit before starting. Keep the existing Android package and upgrade existing installs in place.

## 1. Establish a baseline

Run the shared mobile tests, build a signed release with Expo prebuild in an isolated checkout, and test a clean install and an upgrade on a physical Android phone. Record Android version, device, app version and host. Compare each item below against the same seeded workspace on iPhone. Mark missing behavior separately from platform restrictions.

- Pair by QR and sign in through WorkOS. Verify enrollment approval, LAN discovery, encrypted Mesh relay, Wi-Fi to cellular failover, offline recovery and revocation. Audit cleartext exceptions in withMezairMeshNetworking before changing networking.
- Compare long-thread paging, incremental replies, inline Markdown links, collapsible tool activity, attachments, model selection, keyboard insets, accessibility, reduced motion and back gestures.
- Verify new and resumed tasks, follow-ups during work, interruptions, approvals with desktop-only review and account or workspace changes. Confirm an interrupted connection never submits twice.

## 2. Build native entry points in independently testable slices

1. Reuse the shared alert feed. Add Android notification channels for requests and results, OS permission handling, private lock-screen text and immutable deep links scoped to the current host. Test baseline suppression, duplicate refreshes, foreground focus, process death and stale taps. Add Firebase delivery only after authenticated token registration, revocation and provider infrastructure exist.
2. Render the shared widget snapshot with Jetpack Glance. Provide small and resizable layouts for counts, resume, new task and approvals. Use an ongoing notification for active work where appropriate. Clear snapshots and links on sign-out and host changes.
3. Publish launcher shortcuts for resume, threads, new task and approvals. Route all entry points through the same authenticated navigation and check Assistant availability on target devices. Avoid exporting command execution through intents.
4. Separate voice routing from the iOS bridge. Reuse scoped recent threads, Conductor, progress, explicit confirmation and exact pending request validation. Test Android speech recognition, audio focus, interruptions, silence, offline availability and text-to-speech on a phone first.
5. Confirm Android Auto category eligibility, templates and distribution rules before committing to in-car UI. Validate supported flows in Desktop Head Unit and a parked car. Track Wear OS separately if desired.

## 3. Release criteria

Require repeatable tests for routing, redaction, enrollment changes, stale data and duplicate sends. Exercise small and large screens, current and minimum supported API levels, battery saver, permission denial and a physical low-connectivity run. Record any platform gaps in a comparison table. Bump versionCode only for an actual release, verify signing identity and smoke-test an internal track upgrade before widening distribution.
