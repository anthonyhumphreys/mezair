---
title: Publish a Mezair agent over AG-UI
navTitle: Publish an AG-UI agent
description: Serve a read-only Mezair Cloud agent over AG-UI, connect a client, and handle approval pauses.
product: Mezair Cloud
section: Guides
journey: build
order: 135
---

# Publish a Mezair agent over AG-UI

Publish one read-only agent from a Mezair Cloud execution service you run. For example, an internal engineering portal can stream answers from an agent scoped to a specific repository commit. The AG-UI 1.0 HTTP/SSE endpoint handles the client conversation. The [execution control plane](/docs/cloud/agent-sandboxes#execution-control-plane) still manages the sandbox, execution policy, and approvals.

## 1. Configure the publication

Use a Cloud CLI build that includes `executions serve --ag-ui-config`. In a Cell with a mounted [agent](/docs/cloud/agents) whose filesystem capability is `read` or `none`, build the manifest:

```bash
mezair cloud build --json
```

Set `AG_UI_AGENT` to the mounted name in `.mezair/dist/manifest.json`, `AG_UI_REPOSITORY` to your repository's HTTPS Git URL, and `AG_UI_COMMIT` to the full SHA of the commit to publish. The example selects committed source and sets a two-minute lease. The publication file fixes the agent, source, and policy for everyone who uses the alias.

```bash
export AG_UI_AGENT=repo-help
export AG_UI_REPOSITORY=https://github.com/example/repository.git
export AG_UI_COMMIT="$(git rev-parse HEAD)"

node --input-type=module <<'NODE' > .mezair/ag-ui-publication.json
import { readFileSync } from "node:fs";

const manifest = JSON.parse(readFileSync(".mezair/dist/manifest.json", "utf8"));
const agent = manifest.agents?.[process.env.AG_UI_AGENT];
if (!agent || !["read", "none"].includes(agent.capabilities.filesystem)) {
  throw new Error("Choose a mounted agent with filesystem set to read or none.");
}

console.log(JSON.stringify({
  alias: "repo-help",
  tokenEnv: "MEZAIR_AG_UI_AGENT_TOKEN",
  request: {
    schemaVersion: "0.1",
    workspace: "ag-ui-pilot",
    cell: manifest.cell.name,
    environment: "local",
    agent,
    task: "Answer questions about the pinned repository.",
    source: {
      kind: "git",
      repository: process.env.AG_UI_REPOSITORY,
      commit: process.env.AG_UI_COMMIT,
      selection: {
        includesWorkingTreePatch: false,
        excluded: ["git-metadata", "ignored-files", "secret-files", "unrelated-untracked-files"],
      },
    },
    providerPreference: { kind: "auto" },
    policy: {
      mode: "read-only",
      ttlSeconds: 120,
      network: agent.capabilities.network,
      requireApprovalForExternalActions: true,
    },
    modelAuth: { kind: "control-plane", credential: "MODEL_API_KEY" },
  },
}, null, 2));
NODE
```

`MODEL_API_KEY` is a credential name. With the fake provider below, it can remain a placeholder. To exercise an approval pause with the fake provider, declare an action in the agent's `approvals.requiredFor` before building.

## 2. Serve it locally

Generate distinct credentials for the operator API and the published alias. The publication token lets a client start runs and answer interrupts for that alias.

```bash
export MEZAIR_EXECUTION_CONTROL_TOKEN="$(openssl rand -hex 32)"
export MEZAIR_AG_UI_AGENT_TOKEN="$(openssl rand -hex 32)"
mezair cloud executions serve --provider fake \
  --ag-ui-config .mezair/ag-ui-publication.json --json
```

The service listens on loopback by default and prints `service.agUiUrl`. The fake provider returns synthetic output, so you can test the connection and approval flow without a model API key or cloud resources. Leave the process running while you try the client. Press **Ctrl+C** when you're done.

## 3. Start a run and respond to interrupts

In [Mezair Desktop](/docs/desktop/external-agents), open **Chat → External agent** and enter the reported URL and publication token. Or set `AG_UI_URL` and `MEZAIR_AG_UI_AGENT_TOKEN` in a separate shell and send a request with curl:

```bash
AG_UI_RUN_ID="$(node -e 'console.log(crypto.randomUUID())')"
curl --no-buffer --fail-with-body "$AG_UI_URL" \
  --header "Authorization: Bearer $MEZAIR_AG_UI_AGENT_TOKEN" \
  --header 'Content-Type: application/json' \
  --header 'Accept: text/event-stream' \
  --data @- <<JSON
{
  "protocolVersion": "1.0",
  "threadId": "repo-help-demo",
  "runId": "$AG_UI_RUN_ID",
  "messages": [
    {"id": "message-1", "role": "user", "content": "What does this repository do?"}
  ]
}
JSON
```

Look for `RUN_STARTED`, streamed assistant text, and `RUN_FINISHED`. For another ordinary turn, send the conversation's user and assistant messages with a fresh run ID. Each ordinary turn starts a fresh execution.

If `RUN_FINISHED.outcome.type` is `interrupt`, post to the same endpoint with the same thread ID and a fresh run ID to continue the paused execution. Include one `resume` entry per interrupt, using its ID as `interruptId`. For an approval, send `status: "resolved"` with `payload: { "approved": true }` or `{ "approved": false }`. For a request for input, send the object requested by the supplied response schema. Use `status: "cancelled"` to dismiss the pause. Interrupts expire with the execution lease.

## Remote clients and data

For remote use, serve the alias through an HTTPS reverse proxy that streams SSE and pass the advertised base URL with `--public-url`. The proxy handles TLS. A browser app can call through its own backend to keep the publication token on the server. Use a compatible configured [execution provider](/docs/cloud/agent-sandboxes#execution-control-plane) for real work.

The client and execution service can read the conversation. Cloud includes the supplied text in its execution records, stored under `.mezair/cloud/executions` by default. HTTPS protects the connection in transit. Manage the publication token and execution records as part of the service you operate.

## Set it up with your agent

```prompt
Help me publish a read-only Mezair agent over AG-UI using https://mezair.dev/docs/cloud/ag-ui. Use a mounted agent from my Cell and pin its repository URL and commit. Start the fake provider on loopback with separate operator and publication tokens. Show me the endpoint and verify a streamed run and approval resume. Keep the tokens out of committed files and explain how to stop the service.
```
