---
title: Provider cloud sessions
navTitle: Provider cloud sessions
description: Start or resume work with Codex, Devin, Claude or Grok Build, then bring an answer back to your chat.
product: Mezair Desktop
section: Guides
journey: build
order: 52
---

# Provider cloud sessions

In Desktop 0.8.3, open a regular chat and select the setup control below the
composer. Choose **Chat setup → Provider cloud sessions**. You can ask a
second agent to review an approach while keeping your original chat and
working tree in place. Opening the panel sends no task.

## Choose where the work runs

| Goal | Where to go | Who controls access |
| --- | --- | --- |
| Work in the checkout on this computer | **Run on → This device** | Your local tools, provider login and chat permissions |
| Work on another trusted computer | **Run on** and choose the [Mesh device](/docs/desktop/sync-and-mesh) | The destination must allow jobs and can further restrict access |
| Use a temporary Mezair worker | **Run on** and choose Mezair Cloud Agents where enabled | Requires hosted access, capacity and an approved credential. Hosted compute is off in the public beta. |
| Use a provider account or continue a session there | **Provider cloud sessions** | The provider controls its environment, repository access, approvals and billing |

A local agent can still send data to its model provider. Provider cloud
sessions use the provider directly, outside Mezair's encrypted device-to-device
channel. Local read-only settings do not follow the task. Check the account,
repository permissions and spending limits there before sending anything.
You can use these sessions without connecting Sync or enabling a Mesh worker.

## Connect a provider

| Provider | What you need | What you can do in Desktop |
| --- | --- | --- |
| **Codex Cloud** | A Codex CLI with `exec --cloud` and ChatGPT sign-in | Start in the default environment or enter a saved environment ID. Resume with the cloud thread UUID, read an answer or request a stop. |
| **Devin Cloud** | A signed-in Devin CLI with `acp --cloud` and available usage | Start a session, load recent sessions when supported, resume by ID, read an answer or request a stop. An account can sign in successfully and still be out of quota. |
| **Claude Code on the web** | A signed-in Claude CLI with `-p --cloud` and an existing web session ID | Queue a message. Create the session, review approvals and follow its progress on the web. |
| **Grok Build Cloud** | A key with permission to run agents. See [Grok Build setup](/docs/desktop/grok-build-cloud). | Load agents, watch output, steer a live run where available, send follow-ups or stop. Launch requires a connected GitHub repository. |

## Get a second opinion

1. Pick a provider. For Codex or Devin choose a new session, or select
   **Existing cloud session** to continue work on the provider.
2. Write the task. **Copy chat draft text** copies the words in the composer.
   **Add last exchange** adds the last visible question and answer when
   available. Review the text for private details. Attachments, local tools
   and earlier messages stay behind.
3. For Codex, Devin or Claude, choose **Review task**, check the destination
   and text, then send. Grok Build has its own [launch and follow-up controls](/docs/desktop/grok-build-cloud).
4. When an answer is available, choose **Append reply to chat draft**.
   Read the quoted reply alongside your existing text before sending it
   back to your original agent. The draft remains unsent.

For example, ask the second agent to challenge a plan without including source code.

```text
Review this rollout plan for gaps. Name the first failure a user would notice,
suggest one check that would catch it, and give me a rollback condition.
[Paste the part of the plan you want reviewed.]
```

## If you close the panel or lose the connection

Reopen the panel in the same window and workspace to see recent CLI tasks.
Save any session ID you need before closing the window. **Queued** means the
provider accepted a message. **Outcome unknown** means the connection ended
without a confirmed result. Check the provider before resending or assuming
that a stop request succeeded. Stopping a run cannot undo earlier changes.

## Ask your coding agent to help

```prompt
Help me choose where to run my task using
https://mezair.dev/docs/desktop/provider-cloud-sessions.
Ask which provider I use, whether it needs my checkout and whether it must
stay read-only. Check installed CLI capabilities without reading credentials
or submitting work. Give me the shortest setup path and explain what text
would leave this device. Stop before any sign-in, launch or billable test.
```
