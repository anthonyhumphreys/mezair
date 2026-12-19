import { createHash, randomBytes, randomUUID } from "node:crypto";
import { activeProject, visibleAudit } from "./project-visibility";
import { and, eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";

const identity = vi.hoisted(() => ({
  workosClientId: "client_test",
  workosUserId: "user_" + crypto.randomUUID(),
}));
const billing = vi.hoisted(() => ({
  billingAccountId: crypto.randomUUID(),
  complianceArchiveUntil: null as number | null,
  complianceAccess: "standalone" as string | null,
  lifecycle: "active",
}));
const retention = vi.hoisted(() => vi.fn());
vi.mock("@/lib/hosted", () => ({ getBilling: async () => billing, hostedCall: retention }));
vi.mock("@/lib/auth", () => ({ hostedIdentity: async () => identity }));
vi.mock("next/headers", () => ({ cookies: async () => new Map() }));

import { GET as purge } from "@/app/api/compliance/cron/purge/route";
import { POST as approve } from "@/app/api/compliance/desktop/authorize/route";
import { POST as exchange } from "@/app/api/compliance/desktop/exchange/route";
import { POST as exportPdf } from "@/app/api/compliance/exports/[packId]/route";
import { DELETE as revokeDesktop } from "@/app/api/compliance/projects/[projectId]/desktop/route";
import { enforceRateLimit } from "./rate-limit";
import { requireOrganisation } from "./organisation";
import { getDb } from "../db";
import { audits, evidenceEvents, organisations, projects } from "../db/schema";
import { GET as frameworks } from "@/app/api/compliance/frameworks/route";
import { POST as create } from "@/app/api/compliance/projects/route";
import { POST as issue, DELETE as revoke } from "@/app/api/compliance/projects/[projectId]/token/route";
import { GET, POST } from "@/app/api/compliance/desktop/route";
import { POST as mcp } from "@/app/api/compliance/mcp/[projectId]/route";

// Run only against a separately migrated and seeded test database.
it.skipIf(!process.env.COMPLIANCE_TEST_DATABASE_URL)(
  "connects a project and rechecks access for every client",
  async () => {
    vi.stubEnv("MEZAIR_STAGING_COMPLIANCE_DATABASE_URL", process.env.COMPLIANCE_TEST_DATABASE_URL!);
    vi.stubEnv("MEZAIR_DEPLOYMENT_ENV", "staging");
    vi.stubEnv("MEZAIR_STAGING_WORKOS_CLIENT_ID", identity.workosClientId);
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    const url = "https://example.test/api/compliance";
    try {
      const bucket = randomUUID();
      const burst = await Promise.allSettled(Array.from({ length: 5 }, () => enforceRateLimit([bucket], 3)));
      expect(burst.filter((item) => item.status === "fulfilled")).toHaveLength(3);
      billing.complianceAccess = null;
      await expect(requireOrganisation()).rejects.toThrow("FORBIDDEN");
      billing.complianceAccess = "standalone";
      const catalog = await (await frameworks(new Request(url), undefined)).json();
      expect(catalog.length).toBeGreaterThanOrEqual(2);
      const response = await create(
        new Request(url, {
          method: "POST",
          body: JSON.stringify({
            workspaceId: (await requireOrganisation()).organisation.id,
            name: "Example",
            purpose: "Test a compliance pack",
            frameworkVersionIds: [catalog.find((item: { name: string }) => item.name.includes("DPIA")).id],
          }),
        }),
        undefined
      );
      expect(response.status).toBe(201);
      const projectId = (await response.json()).id;
      const context = { params: Promise.resolve({ projectId }) };
      const token = (await (await issue(new Request(url, { method: "POST" }), context)).json()).token;
      const headers = {
        authorization: "Bearer " + token,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      };
      const read = () => GET(new Request(url + "/desktop", { headers }), undefined);
      expect(await (await read()).json()).toMatchObject({ id: projectId, packs: [{ revision: 0 }] });
      const call = (id: string) =>
        mcp(
          new Request(url + "/mcp/" + id, {
            method: "POST",
            headers,
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: { name: "get_project_context", arguments: {} },
            }),
          }),
          undefined
        );
      expect((await call(randomUUID())).status).toBe(401);
      expect(await (await call(projectId)).text()).toContain(projectId);
      const input = { projectId, fact: "Test decision", sourceLabel: "ADR", idempotencyKey: randomUUID() };
      const write = (id: string) =>
        POST(
          new Request(url + "/desktop", {
            method: "POST",
            headers,
            body: JSON.stringify({ ...input, projectId: id }),
          }),
          undefined
        );
      expect((await write(randomUUID())).status).toBe(403);
      expect(await (await write(projectId)).json()).toMatchObject({ deduplicated: false });
      expect(await (await write(projectId)).json()).toMatchObject({ deduplicated: true });
      const verifier = randomBytes(32).toString("base64url");
      const state = randomBytes(32).toString("base64url");
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      const grant = (port: string, origin = "https://example.test") =>
        approve(
          new Request(url + "/desktop/authorize", {
            method: "POST",
            headers: { origin },
            body: new URLSearchParams({ projectId, port, state, challenge }),
          }),
          undefined
        );
      expect((await grant("1234/path")).status).toBe(400);
      expect((await grant("7221", "https://other.test")).status).toBe(403);
      const approved = await grant("7221");
      expect(approved.status).toBe(303);
      const redirect = new URL(approved.headers.get("location")!);
      expect(redirect.origin + redirect.pathname).toBe("http://127.0.0.1:7221/compliance/callback");
      expect(redirect.searchParams.get("state")).toBe(state);
      const code = redirect.searchParams.get("code");
      const redeem = (key: string) =>
        exchange(
          new Request(url + "/desktop/exchange", {
            method: "POST",
            body: JSON.stringify({ code, verifier: key }),
          }),
          undefined
        );
      expect((await redeem(state)).status).toBe(401);
      const concurrent = await Promise.all([redeem(verifier), redeem(verifier)]);
      expect(concurrent.map((item) => item.status).sort()).toEqual([200, 401]);
      const credential = (await concurrent.find((item) => item.ok)!.json()).token;
      const native = (action?: Record<string, unknown>) => {
        const request = new Request(url + "/desktop", {
          headers: { authorization: "Bearer " + credential },
          method: action ? "POST" : "GET",
          body: action && JSON.stringify({ projectId, ...action }),
        });
        return (action ? POST : GET)(request, undefined);
      };
      const details = await (await native()).json();
      expect(details).toMatchObject({ readOnly: false, canReview: true, packs: [{ revision: 0 }] });
      const { packId } = details.packs[0];
      const patch = {
        action: "patch",
        packId,
        idempotencyKey: randomUUID(),
        baseRevision: 0,
        patches: [{ field: "processing_summary", value: "Customer support tickets" }],
        evidenceIds: [details.evidence[0].id],
        rationale: "Document support ticket handling",
      };
      expect((await native({ ...patch, projectId: randomUUID() })).status).toBe(403);
      expect((await native({ ...patch, packId: randomUUID() })).status).toBe(404);
      expect((await native({ ...patch, evidenceIds: [randomUUID()] })).status).toBe(422);
      expect((await native(patch)).status).toBe(200);
      expect((await native({ ...patch, idempotencyKey: randomUUID() })).status).toBe(409);
      const review = { action: "review", packId, sectionKey: "screening", revision: 1 };
      expect((await native({ ...review, revision: 0 })).status).toBe(409);
      expect((await native(review)).status).toBe(200);
      const { auditId } = await (
        await native({
          action: "startAudit",
          idempotencyKey: randomUUID(),
          name: "Ticket review",
          sourceLabel: "ADR 7",
        })
      ).json();
      const observation = {
        action: "finding",
        auditId,
        idempotencyKey: randomUUID(),
        category: "Retention",
        severity: "medium",
        title: "Retention period",
        summary: "No expiry recorded.",
        evidenceExcerpt: "Decision pending.",
        sourceLabel: "ADR 7",
        recommendation: "Set an expiry period.",
      };
      const { findingId } = await (await native(observation)).json();
      expect(findingId).toBeTruthy();
      expect((await native({ action: "completeAudit", auditId })).status).toBe(200);
      expect((await native({ ...observation, idempotencyKey: randomUUID() })).status).toBe(409);
      const promote = { action: "promote", auditId, findingIds: [findingId] };
      expect((await native(promote)).status).toBe(404);
      expect((await native({ action: "reviewFinding", auditId, findingId, status: "accepted" })).status).toBe(
        200
      );
      expect((await native(promote)).status).toBe(200);
      expect(await (await native()).json()).toMatchObject({
        packs: [{ revision: 1, values: { processing_summary: "Customer support tickets" } }],
        audits: [{ status: "completed", findings: [{ status: "accepted" }] }],
      });
      const orgId = (await requireOrganisation()).organisation.id;
      const visible = async () => {
        const auditRows = await getDb()
          .select({ id: audits.id })
          .from(audits)
          .leftJoin(projects, eq(audits.projectId, projects.id))
          .where(and(eq(audits.id, auditId), visibleAudit(orgId)));
        const evidence = await getDb()
          .select({ id: evidenceEvents.id })
          .from(evidenceEvents)
          .innerJoin(projects, eq(projects.id, evidenceEvents.projectId))
          .where(and(eq(projects.id, projectId), activeProject(orgId)));
        return [auditRows.length, evidence.length];
      };
      const before = await visible();
      expect(before.every((count) => count > 0)).toBe(true);
      await getDb().update(projects).set({ deletedAt: new Date() }).where(eq(projects.id, projectId));
      expect(await visible()).toEqual([0, 0]);
      await getDb().update(projects).set({ deletedAt: null }).where(eq(projects.id, projectId));
      expect(await visible()).toEqual(before);
      billing.complianceAccess = null;
      billing.complianceArchiveUntil = Date.now() + 86400000;
      expect((await requireOrganisation()).membership.role).toBe("viewer");
      expect((await issue(new Request(url, { method: "POST" }), context)).status).toBe(403);
      expect(await (await native()).json()).toMatchObject({ readOnly: true, canReview: false });
      expect((await native(review)).status).toBe(403);
      const pdf = await native({ action: "export", packId, revision: 1 });
      expect(pdf.headers.get("content-type")).toBe("application/pdf");
      expect(
        Buffer.from(await pdf.arrayBuffer())
          .subarray(0, 5)
          .toString()
      ).toBe("%PDF-");
      const browserPdf = await exportPdf(new Request(url, { method: "POST" }), {
        params: Promise.resolve({ packId }),
      });
      expect(browserPdf.headers.get("content-type")).toBe("application/pdf");
      billing.complianceArchiveUntil = Date.now();
      await expect(requireOrganisation()).rejects.toThrow("FORBIDDEN");
      expect([401, 403]).toContain((await native()).status);
      expect([401, 403]).toContain((await native({ action: "export", packId, revision: 1 })).status);
      expect(
        (
          await exportPdf(new Request(url, { method: "POST" }), {
            params: Promise.resolve({ packId }),
          })
        ).status
      ).toBe(403);
      billing.complianceArchiveUntil = Date.now() + 86400000;
      expect((await revokeDesktop(new Request(url, { method: "DELETE" }), context)).status).toBe(200);
      expect((await native()).status).toBe(401);
      expect((await read()).status).toBe(403);
      expect((await call(projectId)).status).toBe(401);
      billing.complianceAccess = "sync";
      expect((await read()).status).toBe(200);
      await revoke(new Request(url, { method: "DELETE" }), context);
      expect((await read()).status).toBe(401);
      vi.stubEnv("CRON_SECRET", "test-purge");
      const runCleanup = () =>
        purge(
          new Request(url + "/cron/purge", { headers: { authorization: "Bearer test-purge" } }),
          undefined
        );
      retention.mockResolvedValue({ purge: [] });
      expect((await runCleanup()).status).toBe(200);
      expect((await requireOrganisation()).organisation.name).toBe("Personal");
      retention.mockResolvedValue({ purge: ["personal:" + billing.billingAccountId] });
      expect((await (await runCleanup()).json()).purgedOrganisations).toBe(1);
      billing.complianceAccess = null;
      await expect(requireOrganisation()).rejects.toThrow("FORBIDDEN");
    } finally {
      await getDb()
        .delete(organisations)
        .where(eq(organisations.workspaceKey, "personal:" + billing.billingAccountId));
      vi.unstubAllEnvs();
    }
  }
);
