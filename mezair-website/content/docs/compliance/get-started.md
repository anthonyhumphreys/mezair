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

Sign in with your Mezair account and check [Billing](/account/billing#compliance).
Mezair Compliance is in beta. A paid hosted Sync & Mesh subscription or funded team seat includes it.
Standalone Compliance works without device enrolment. Stripe shows the price before you subscribe where checkout is available.
Self-hosted Sync does not include hosted Compliance. Desktop's local document generator remains available separately.

## Create your first pack

1. Open [Compliance](/compliance). Personal projects are private. To collaborate, select your funded team in Settings before creating the project. Team members with funded seats can edit shared projects.
2. Select **New project**, describe the work and choose one or more frameworks. Each pack starts with a pinned version.
3. Open **Agent connection** and create a project token. Copy it once and store it like a password. It allows reads and writes to this project for 30 days. Replacing or revoking it disconnects every client using it.
4. In Desktop, open **Library → Compliance** or search for **Open Mezair Compliance** in the command palette. Paste the token and connect. Expand a pack to see missing fields.
5. Choose **Record evidence**, enter a source and a decision, then select **Append evidence**. Open **Review project** to link evidence to a revision and review sections.

Compliance stores submitted project data on the server separately from encrypted Sync data. Keep secrets, raw code and transcripts out of submissions. Disconnecting locally removes the saved token from this workspace. Revoke it on the project page to stop other clients using it.

## Connect an agent

Use the project's Streamable HTTP MCP URL and configure its token as a bearer credential in your client's secret settings. Keep credentials out of prompts and committed files. Try this prompt once connected.

```prompt
Read the project context and pack status. List missing requirements by section. Identify which can be supported by the supplied decision records. Show me the proposed facts and sources before writing anything.
```

For an audit, review the agent's cited findings in **Audit mode** and select the findings to add to the evidence record. Export a PDF from the project when the current revision is ready. The pack records your team's assessment and does not confer certification.
