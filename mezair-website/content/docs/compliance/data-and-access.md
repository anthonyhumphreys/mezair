---
title: Compliance access, storage and deletion
navTitle: Access and data
description: Learn who can open a project, what leaves your machine and what happens when a subscription ends.
product: Mezair Compliance
section: Start here
journey: build
order: 20
---

# Compliance access, storage and deletion

## Who can open a project

Use your Mezair sign-in for Desktop and the web workspace. A standalone subscription covers Compliance only. Paid personal hosted Sync & Mesh and funded Team seats also include Compliance. An invitation, a free local installation or a self-hosted Sync backend alone does not unlock hosted projects.

A personal workspace belongs to your account. Team projects are shared with assigned team members. Funded members can edit them. The owner manages frameworks, records section reviews and controls project deletion. Removing a member or unassigning a seat ends that person's access to team projects, including their project tokens.

If you move from standalone Compliance to personal Sync & Mesh, review the plan change in Stripe before confirming. Joining a paid team does not cancel personal subscriptions. Review your subscriptions in [Billing](/account/billing#compliance).

## What leaves the computer

Compliance stores your project name and purpose, pack revisions, evidence and sources, audit findings, reviews, framework versions and activity records on the hosted service. It uses separate storage from end-to-end encrypted Sync data. The server reads submitted content to display it and generate PDFs. Downloaded PDFs and any copies you share are under your control.

Linking a repository in Desktop keeps the association locally. A linked agent session can read requirement labels, review status and running audit IDs for the project. Desktop shows the proposed evidence or finding before submission. Agent providers handle their own sessions under their own terms. External MCP tokens can submit structured facts directly. Keep raw files, credentials and transcripts out of project data.

## End a connection

Desktop and MCP credentials expire after 30 days. Desktop stores its credential in encrypted local storage. The service stores a digest. **Disconnect** removes the local connection and requests revocation. If you disconnect offline, open the project on the web and choose **Revoke Desktop access**. This ends your Desktop sessions for that project on every machine. Use **Revoke token** separately for external MCP clients.

## Expiry and deletion

For 30 days from the end of your paid term, you can read existing projects and export PDFs while your account and workspace membership remain valid. Edits and MCP access stop at expiry. After 30 days, viewing and exports also stop. Renew in Billing to regain access. Expiry alone does not delete your projects.

An owner can delete a project from the web workspace. Deletion revokes project connections and starts a 30-day restoration period. Restore it from **Projects** within that window and reconnect your clients. Daily cleanup purges expired projects and their hosted exports.

Before deleting hosted account data, export the packs you need and cancel personal subscriptions. [Delete hosted data](/account/data) also schedules removal of your personal Compliance workspace through daily cleanup. Team projects belong to the team and remain when a member leaves. Closing the team schedules removal of its workspace. Account and team deletion do not have the project restoration window.
