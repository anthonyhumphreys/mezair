---
title: Connect a compliance project
navTitle: Connect a project
description: Connect Desktop or an MCP client and record your first piece of evidence.
product: Mezair Compliance
section: Start here
journey: build
order: 10
---

# Connect a compliance project

Mezair Compliance is in Beta. [Billing](/account/billing#compliance) shows whether you can start a standalone subscription or already have access through paid hosted Sync & Mesh. A standalone subscription costs £5.99 monthly or £59.90 annually. You can use the web workspace without enrolling a Sync device.

## Create a pack

1. Open **Governance → Compliance** in Desktop and choose **Connect project**. Sign in to Mezair in the browser on the same computer.
2. Check the account and workspace. Personal projects are private. To work with a team, choose the team in [workspace settings](/compliance/settings), then refresh the connection page.
3. Select an existing project or expand **Create a project**. Describe its purpose and choose the frameworks to use. Each pack starts with a pinned framework version.
4. Select the project and choose **Allow Desktop access**. Return to Desktop. Each local workspace connects to one hosted project at a time.
5. In **Repositories**, link the repositories you want to use with this project. You can edit a pack without linking a repository.

You can also create projects directly in [Compliance](/compliance). The **Local documents** button opens the existing generator in Library, which works independently of hosted Compliance.

## Record a decision

Open **Evidence** and enter a source and a decision. If you have linked a repository, you can start with a local suggestion from a saved ADR, code review, security audit or matching work item. Edit the statement before selecting **Append evidence**. Keep secrets, transcripts and source code out of submissions.

In **Packs**, answer the questions and select the supporting evidence. Enter a reason and **Save revision**. If another editor changed the pack, copy your draft before refreshing. Compare it with the new revision and reapply the changes you still need.

Owners can mark a section reviewed. Changes to a pack mark earlier reviews as changed. **Export PDF** downloads the saved revision. A pack records your assessment and does not confer certification.

## Run an audit with your agent

Open **Audits**, choose a linked repository and start an audit. **Review in chat** opens a draft prompt. Check the repository scope and send it in a session with Compliance tools. The agent can read missing requirements. Desktop asks before submitting a decision or finding to the project. Refresh **Compliance** to see new findings, then accept or dismiss each one. Add accepted findings to the evidence record and select **Finish audit** to stop new submissions.

```prompt
Check the linked repository using compliance_status and the guide at https://mezair.dev/docs/compliance/get-started. For the running audit, identify one unanswered requirement supported by an ADR. Propose a short finding with a file reference and wait for approval. Do not send source code, transcripts or secrets. Leave the audit open for my review.
```

## Use an external MCP client

Open the web project, copy its Streamable HTTP MCP URL and create a project token. Store it as a bearer credential in the client's secret settings. A token can read and write this project without the Desktop confirmation dialog. Replacing or revoking it disconnects all clients that use it. Desktop connections have separate credentials.

Read [access, storage and deletion](/docs/compliance/data-and-access) before inviting others or connecting an agent.
