---
title: Connect an external agent with AG-UI
navTitle: External agents
description: Chat with an external AG-UI agent in Mezair Desktop, respond to prompts, and understand what the endpoint receives.
product: Mezair Desktop
section: Guides
journey: build
order: 66
---

# Connect an external agent with AG-UI

Use Mezair Desktop as the chat interface for an agent your team already runs. For example, connect an internal support agent and answer its follow-up questions from a Desktop thread. The agent runs at the endpoint you configure and uses the tools and policies set by its operator.

## Start a thread

1. Get the agent's full AG-UI 1.0 HTTP/SSE run URL and, if it requires authentication, its bearer token.
2. In a workspace, open **Chat → External agent**.
3. Pick a saved connection or enter a **Name**, the **AG-UI endpoint**, and the **Bearer token** if required. Use HTTPS for a remote endpoint. Plain HTTP works on `localhost`, `127.0.0.1`, or `[::1]` for local testing. Enter the token in its own field and use a URL without embedded credentials, query parameters, or a fragment.
4. Select **Start chat** and send a text message. Replies stream into the thread. If the agent pauses for approval or input, use the controls in the thread to respond or dismiss the request.

Each external thread uses the connection you chose at creation. **Stop** closes the local stream. The endpoint controls whether the remote work stops too.

## What the endpoint receives

Desktop sends user and assistant text from the thread, the agent's saved AG-UI state, and any responses you submit to approval or input requests. Repository files, attachments, automatic workspace context, and Mezair's local tools stay outside that exchange. Anything you paste into the chat is part of the text sent to the endpoint.

HTTPS protects the connection in transit. The endpoint can read the conversation and is responsible for how it stores and uses it. This connection is outside the [end-to-end encrypted Sync & Mesh relay](/docs/desktop/sync-and-mesh#what-the-backend-can-see). Desktop stores the thread locally and encrypts the saved bearer token in the Desktop profile.

## How this relates to MCP

AG-UI carries messages, streamed replies, and requests for user input between a chat interface and an agent. MCP lets the agent call tools or access data. The external agent can use MCP servers configured by its operator. Mezair Desktop's [session-scoped MCP tools](/docs/desktop/agent-tools) are available to supported local sessions.

## Try a local endpoint

The [Mezair Cloud AG-UI guide](/docs/cloud/ag-ui) shows how to start a local test agent with synthetic replies. Paste the reported `service.agUiUrl` and the published agent token into **External agent**.

```prompt
Help me connect a local AG-UI test agent to Mezair Desktop. Follow https://mezair.dev/docs/cloud/ag-ui to start the fake execution provider, then use https://mezair.dev/docs/desktop/external-agents to show me where to enter the endpoint and publication token. Use a synthetic text prompt and walk me through a streamed reply and any approval request.
```
