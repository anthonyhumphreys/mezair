---
title: Companion surfaces
navTitle: Companion surfaces
description: Pair mobile, watch, widget, menu bar, Raycast, CarPlay, and Siri controls with the desktop app.
product: Mezair Desktop
section: Guides
journey: build
order: 180
---

# Companion surfaces

Use Mezair's phone, watch, menu bar or Raycast controls to check on work while the desktop app is in the background. Depending on the companion, you can approve or decline a step, reply, interrupt, launch a workflow or reopen the work on your Mac.

They are not a replacement for the desktop workspace. Full diffs, terminal work, browser checks, and handover review still belong on the desktop.

## Supported surfaces

| Surface | Use it for |
| --- | --- |
| Mezair for iOS and Android | Pair by QR code or enroll against your account, switch hosts and workspaces, dial enrolled devices directly, inspect the work queue and workspace health, resolve approvals, browse threads and work items, send chat input, and launch quick actions. |
| Raycast extension | Check workspace state, resolve approvals, send active-session input, launch predefined workflows, and focus the desktop app. Has an account-connected mode for reaching enrolled devices. |
| macOS menu bar | See pending approvals, focus Mezair, launch companion workflows, and stop active sessions. |
| Home Screen widgets | Pin live workflow health, approval counts, running sessions, repo counts, and one-tap command launches. |
| Apple Watch | Resolve small approval decisions, send quick replies, continue, stop, summarize, or interrupt. |
| CarPlay | In enabled iPhone builds, ask for workspace status and dictate a note with explicit confirmation. |
| Siri | Captures a workspace note or invokes a supported short companion action through the mobile app. |

## Updating Mezair on your phone

In **Settings → Mezair account**, look for the installed build number. If **Check for updates** is available, Mezair can download compatible app code and assets in the background. When an update is ready, fully close and reopen Mezair to apply it. The short update ID identifies the running download. **Built-in version** means the app is running the bundle included with the native build.

Native changes, including new permissions, watch features and widgets, require a new app build. Install the new build through the same channel you used to install Mezair on your phone.

## CarPlay pilot

On iOS 26.4 or later, connect a CarPlay-enabled build to a Mac running Mezair 0.8.6 or later. While parked, enable **Settings → CarPlay Drive Mode**. Status covers all workspaces on the active Mac. Choose a destination only if you want to save notes. Switching workspaces on your phone leaves that destination unchanged. Allow the microphone and on-device English speech recognition. Enabling this feature permits use of your pairing or account session while the phone is locked after its first unlock. Anyone in the car can hear the answers.

Select **Talk to Mezair** and ask “What needs my attention?” after the cue. If you enabled note capture, say “Take a note”, listen to the read-back and say “save it” or “cancel”. Anyone nearby could confirm a draft. “Stop” ends the conversation. Review approvals and interrupt work on your Mac.

## Pairing and hosts

Desktop starts a local companion server only after you enable it. A pairing ticket is short-lived and contains the server address and one-time ticket in a QR code. The companion can store more than one host and prefers reachable LAN or Tailscale addresses over loopback.

Settings lists paired devices with their client type and last-seen state. Revoke a device when it is lost, replaced, or no longer needs access. Raycast uses a separately issued companion token.

## Account-connected mode

Sign in with WorkOS on your phone using the same account as Desktop. Keep Mezair open on your Mac. The companion looks for reachable Macs automatically. On first connection, open **Settings → Devices → Account device access** on the Mac and choose the access level for your phone. **View** is enough for status. Saving a voice note requires **Control**. Tap **Refresh devices** on the phone if you’re still waiting. If you already use QR pairing, select **Connect** beside the account host to switch to Mesh.

The Raycast extension also supports account connections.

In account mode, the native mobile app uses [LAN-first Mesh routes](/docs/sync/lan-first-routes), in beta. It tries the host's LAN address first and moves a live session to a better route only after the replacement has authenticated and caught up, without resending commands. The QR-paired companion connection described above keeps its own address preference.

Enrollment produces the same device-scoped, revocable credential as desktop enrollment; enrolled companions appear in the account device roster alongside desktops. The enrollment mechanics are in [Devices](/docs/sync/devices); the account side is configured in [Sync and Mesh](/docs/desktop/sync-and-mesh) settings.

## Start a chat on your phone

Open **New task**, choose the workspace and tap **Agent**. Mezair lists
the providers enabled on the connected computer. After installing a CLI or
signing in, tap **Refresh agents and models**. Account connections need
**Control** to start a chat or answer questions.

With Desktop 0.8.29 and an updated mobile app, you can also use these agents
under **Settings → AI connections & models → Additional providers** on the computer.

- [Muse Code](/docs/desktop/muse-code) uses your active Muse subscription.
  Choose one repository. Select **Use CLI default** or a model and its
  supported reasoning level.
- **Antigravity** uses the model chosen by its CLI. Sign in on the computer
  with `agy acp --login`. The connection check detects the installed CLI.
  The CLI verifies sign-in when it starts a chat.

Both use **Build** and ask for individual tool permissions. They run on
the connected Desktop. Keep it open. You can reopen the thread, queue a
follow-up or stop a run from the phone. Choose a different agent for Plan,
read-only work or an unattended job.

When prompted, check the computer and checkout before you tap **Trust and
continue**. Muse Code can load project rules, hooks, skills and tool servers.
A writable Codex chat can save project trust, including for the main
repository of a linked worktree. Only trust code you know. Cancelling leaves
the chat unstarted. Tool approvals are separate.

## Approval limits

Open **Inbox** to answer an agent question or review a request. A phone
can approve an eligible Muse Code or Antigravity command once. If the agent
requests permission to ask a question in Mezair, approving that request lets
it show the question. You choose the answer separately. Private questions,
unclear requests and high-risk commands need review on Desktop.

Companion approval requests show the command or file change, repository, workspace, reason, and risk metadata that Desktop supplied. Some requests require desktop review and should not offer a remote approval shortcut.

Destructive or unclear actions belong on Desktop, where the full thread, diff, and terminal context are visible. A small screen is good at answering "continue this known check." It is bad at reviewing a shell command that can delete half a monorepo.

## Access and approvals

Companion access is local, authenticated, and revocable. Treat tokens and pairing tickets as workflow credentials, not decoration. Network reachability still depends on the selected advertised address and the host machine's firewall.

Use companions for short commands. Open Desktop when you need to inspect a repository, read terminal output or review the consequences of an action before approving it.
