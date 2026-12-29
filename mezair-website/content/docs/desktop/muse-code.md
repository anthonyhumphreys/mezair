---
title: Use Muse Code in Mezair
navTitle: Muse Code
description: Connect a Meta Muse Code subscription to Desktop chat, choose a model and review tool requests in a local repository.
product: Mezair Desktop
section: Guides
journey: build
order: 67
---

# Use Muse Code in Mezair

With Mezair Desktop 0.8.29 or later, you can choose **Muse Code** for a chat
and keep your existing primary provider. The local Muse Code CLI handles sign-in.
Meta processes your prompts, the context you share and tool results.

## Connect your subscription

1. [Install Muse Code](https://dev.meta.ai/docs/muse-code#install) on the
   computer running Mezair. Use CLI 1.5.5 or later with sandbox support.
2. If you already use Muse Code, check your plan with `muse usage`. Otherwise
   run `muse login` in a terminal and complete the browser sign-in with the
   account that holds your **Muse Code subscription**.
3. Open **Settings → AI connections & models → Additional providers** and
   enable **Muse Code**. Look for **Subscription active**. The connection
   check lists local models and checks your plan without sending a model prompt.

Mezair requires an active [Muse Code subscription](https://dev.meta.ai/docs/muse-code/subscriptions).
It ignores the shell's `META_API_KEY` and stops if the CLI selects an API key
or cannot confirm the subscription. A stored key can take precedence over the
browser login. Follow [Meta's sign-in guide](https://dev.meta.ai/docs/muse-code/auth)
to switch the CLI to the right account, then choose **Check again**.

## Start a chat

1. Open **Chat**, choose **This device**, select one local repository and
   choose a persona that can edit files, such as **Coder**.
2. In the model picker, open **Advanced → Muse Code**. **Auto** follows
   the CLI's default. Choose a listed model to see its reasoning options.
3. Use **Build** with **Ask for access**. Send your message and check the
   repository path in the trust prompt. Trust only repositories you know.
   Muse Code can load project rules, skills, hooks and MCP servers. Hooks can
   execute code. You can remember the checkout until Mezair quits.
4. Review any requests in the transcript. Expand **Full request parameters**
   to check the action and its arguments. **Allow once** applies to that
   request only. You can reject the request or stop the turn.

Mezair supplies your persona as the developer prompt and connects its
[agent tools](/docs/desktop/agent-tools) to the local CLI for this session.
The CLI runs with its sandbox and a human reviewer. It may perform actions
within that sandbox without asking. Attachments are passed as local paths
and remain subject to the CLI's file access rules.

## Start from Companion

Connect an updated [Companion](/docs/desktop/companion-surfaces) to the same
computer. In **New task**, open **Agent**, select **Muse Code** and choose
one repository. Review the checkout on the phone before starting. If the
agent asks a question or requests a tool, open **Inbox**. An eligible
command can be approved once. Open Desktop for requests that need full
review. Your subscription and sign-in stay on the computer.

## Usage and continuity

Use **Refresh usage** in Settings to see the latest usage windows and reset
times Meta reports. Missing usage data means the CLI has no reading yet.
Mezair turns contributor mode off for its runs. This can reduce the available
allowance compared with running Muse Code with contributor mode on.

Reopen the chat on the same computer with the same CLI home and checkout to
resume it. If the session is busy, close the other client first. Start a new
chat if the CLI has lost the session or the original checkout is unavailable.
If Mezair cannot connect its tools, check for a conflicting MCP server named
`mezair` in your Muse configuration.

Muse Code runs on Desktop, including when you control it from Companion.
Choose another provider for Plan, strict read-only work, temporary chats,
multiple repositories, browser sessions, remote workers and unattended jobs.

## Ask your coding agent to help

```prompt
Help me connect my Muse Code subscription to Mezair Desktop using
https://mezair.dev/docs/desktop/muse-code. Check that the local muse CLI
is available and help me verify the subscription without printing account
details or credentials. Keep my primary provider unchanged. Show me where
to select Muse Code, Build and Ask for access for one local repository.
Leave the chat ready for me to review the trust prompt and send a message.
```
