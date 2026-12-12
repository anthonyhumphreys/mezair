---
title: Grok Build Cloud preview
navTitle: Grok Build Cloud
description: Use Mezair Desktop to watch or start a run on Grok Build, then send follow-ups or stop it.
product: Mezair Desktop
section: Guides
journey: build
order: 55
---

# Grok Build Cloud preview

Use this preview to open a Grok Build cloud agent from Mezair Desktop, or start a run on a connected GitHub repository without starting a Mezair worker. Grok Build manages the agent. Its tools can run in Grok Build’s cloud or on a customer machine or pool, depending on the provider configuration. Mezair does not select or display the execution target. This is separate from [running the Grok Build CLI in Desktop](/docs/desktop/chat-canvas-and-agent-runs) and from [Mezair Cloud agent sandboxes](/docs/cloud/agent-sandboxes).

These steps apply only to Desktop builds that include the **Grok Build Cloud** panel. If it isn't there, use the Grok Build dashboard for existing runs.

## Connect

1. In a regular Desktop chat, open **Chat setup → Provider cloud sessions → Grok Build Cloud**. Earlier builds put **Grok Build Cloud** beside **Run on**. Your draft and chat history stay in the thread. You can also open **Settings → Sync & Mesh → Cloud agents → Grok Build Cloud**.
2. If you already connected **Cursor SDK** in Desktop, try **Load Grok Build agents**. If that connection lacks permission, create a personal Grok Build API key with **Run agents** access and save it in **Grok Build Cloud key (Run agents)**. A separate Cloud key doesn't replace the legacy worker credential.
3. Select **Load Grok Build agents**, then choose an agent and check its latest run. To start a new one, follow the launch steps below.

Use the settings field for the key, not Chat, a workflow or a repository file. Mezair saves the key encrypted on this device. **Remove saved Cloud key** removes the separate key from Mezair; revoke it in Grok Build if you also want to invalidate it there. Removing the key does not stop existing runs.

## Start a GitHub run

1. Open **Start a new GitHub run**. Enter the HTTPS URL for a GitHub repository connected to your Grok Build account and the prompt. Use a disposable repository when trying this for the first time.
2. Choose **Review launch…** and check the repository and prompt. Separately, confirm in the Grok Build dashboard which account owns the key selected by Mezair and will be billed. Desktop does not verify or display that account. Check the execution settings there too. If you need a specific machine or pool, launch it in Grok Build instead. The run can use the account’s allowance and edit files.
3. Choose **Confirm Grok Build launch** only when you are ready. Mezair requests a separate branch and leaves automatic pull requests off. Grok Build still controls what the agent can do.

Try this first prompt:

```prompt
Summarise the README in three bullets. Do not edit files, commit, push, or open a pull request.
```

The prompt is not a sandbox. Review the cloud agent's repository and permissions in Grok Build before sending anything.

## Watch or control a run

| Action | What to expect |
| --- | --- |
| **Watch run output** | Stream supported output from the selected agent's latest run. **Stop watching (keep run going)** ends the stream, not the run. |
| **Refresh runs** | Check the provider's current run status. Use this before retrying an interrupted watch or if a message outcome is unclear. |
| **Send follow-up** | Start another turn on the same cloud agent. The agent may edit its repository and use the account's Grok Build allowance. |
| **Steer run (may queue)** | Add a message to an active turn when the account supports steering. If Grok Build queues it, it will run as a follow-up instead. |
| **Stop this run…** | Confirm a stop request for the selected active run. This does not undo changes the agent already made. |

If the connection drops while sending, refresh in Mezair or check the Grok Build dashboard before resending. A request can reach the provider even if Desktop doesn't get a response.

## Current limits

- Launch from Desktop currently requires a connected GitHub repository. Use Grok Build to start runs on other supported source hosts.
- This is not an ordinary Mezair chat thread or a Companion, Mesh, or team-approval surface. Review approval prompts, repository access and usage in Grok Build.
- Access and steering depend on your Grok Build account.
- The Grok Build key only authorizes Grok Build. For Codex, Claude or Devin, use the [other provider connections](/docs/desktop/provider-cloud-sessions).

## Related reading

- [Grok Build API key permissions](https://docs.grok.com/build/agents-window/security/api-keys)
- [Grok Build Cloud Agents API](https://docs.grok.com/build/agents-window/cloud-agent/api/endpoints)
