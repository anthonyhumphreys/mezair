import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { expect, it, vi } from "vitest";

const identity = vi.hoisted(() => ({
  workosClientId: "client_test",
  workosUserId: "user_" + crypto.randomUUID()
}));
const billing = vi.hoisted(() => ({
  billingAccountId: crypto.randomUUID(),
  complianceAccess: "standalone" as string | null,
  lifecycle: "active"
}));
vi.mock("@/lib/hosted", () => ({ getBilling: async () => billing }));
vi.mock("@/lib/auth", () => ({ hostedIdentity: async () => identity }));
vi.mock("next/headers", () => ({ cookies: async () => new Map() }));
vi.mock("./rate-limit", () => ({ enforceRateLimit: vi.fn() }));

import { requireOrganisation } from "./organisation";
import { getDb } from "../db";
import { organisations } from "../db/schema";
import { GET as frameworks } from "@/app/api/compliance/frameworks/route";
import { POST as create } from "@/app/api/compliance/projects/route";
import { POST as issue, DELETE as revoke } from "@/app/api/compliance/projects/[projectId]/token/route";
import { GET, POST } from "@/app/api/compliance/desktop/route";
import { POST as mcp } from "@/app/api/compliance/mcp/[projectId]/route";

// Run only against a separately migrated and seeded test database.
it.skipIf(!process.env.COMPLIANCE_TEST_DATABASE_URL)(
  "connects a project and rechecks access for every client",
  async () => {
    vi.stubEnv("COMPLIANCE_DATABASE_URL", process.env.COMPLIANCE_TEST_DATABASE_URL!);
    vi.stubEnv("MEZAIR_DEPLOYMENT_ENV", "staging");
    vi.stubEnv("MEZAIR_STAGING_WORKOS_CLIENT_ID", identity.workosClientId);
    const url = "https://example.test/api/compliance";
    try {
      const catalog = await (await frameworks(new Request(url), undefined)).json();
      expect(catalog.length).toBeGreaterThanOrEqual(2);
      const response = await create(
        new Request(url, {
          method: "POST",
          body: JSON.stringify({
            workspaceId: (await requireOrganisation()).organisation.id,
            name: "Example",
            purpose: "Test a compliance pack",
            frameworkVersionIds: [catalog[0].id]
          })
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
        accept: "application/json, text/event-stream"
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
              params: { name: "get_project_context", arguments: {} }
            })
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
            body: JSON.stringify({ ...input, projectId: id })
          }),
          undefined
        );
      expect((await write(randomUUID())).status).toBe(403);
      expect(await (await write(projectId)).json()).toMatchObject({ deduplicated: false });
      expect(await (await write(projectId)).json()).toMatchObject({ deduplicated: true });
      billing.complianceAccess = null;
      expect((await read()).status).toBe(403);
      expect((await call(projectId)).status).toBe(401);
      billing.complianceAccess = "sync";
      expect((await read()).status).toBe(200);
      await revoke(new Request(url, { method: "DELETE" }), context);
      expect((await read()).status).toBe(401);
    } finally {
      await getDb()
        .delete(organisations)
        .where(eq(organisations.workspaceKey, "personal:" + billing.billingAccountId));
      vi.unstubAllEnvs();
    }
  }
);
