import { afterEach, describe, expect, it, vi } from "vitest";

const { transaction, select } = vi.hoisted(() => ({ transaction: vi.fn(), select: vi.fn() }));
vi.mock("@/compliance/db", () => ({ getDb: () => ({ transaction }) }));
import { completeAudit, startAudit, recordAuditFinding, commitPackPatch } from "./mcp-service";

const identity = { organisationId: "org", projectId: "project", actorId: "user" };
function rows(value: unknown[]) {
  const query = { from: () => query, where: () => query, limit: async () => value, for: async () => value };
  select.mockReturnValueOnce(query);
}
function setup() {
  const tx = { select };
  transaction.mockImplementation((callback) => callback(tx));
  rows([{ id: "org", entitlement: "canceled", trialEndsAt: new Date(0), deletedAt: null }]);
}
afterEach(() => vi.resetAllMocks());

describe("audit write boundaries", () => {
  it("blocks creation for a read-only organisation", async () => {
    setup();
    rows([]);
    await expect(
      startAudit({ ...identity, idempotencyKey: "audit-key", name: "Audit", sourceLabel: "Site" })
    ).rejects.toThrow("ORGANISATION_READ_ONLY");
  });
  it("does not return another project's audit for a reused key", async () => {
    setup();
    rows([{ id: "other-audit", projectId: "other-project" }]);
    await expect(
      startAudit({ ...identity, idempotencyKey: "audit-key", name: "Audit", sourceLabel: "Site" })
    ).rejects.toThrow("IDEMPOTENCY_KEY_CONFLICT");
  });
  it("blocks completion for a read-only organisation", async () => {
    setup();
    rows([{ id: "audit", status: "running" }]);
    await expect(completeAudit({ ...identity, auditId: "audit" })).rejects.toThrow("ORGANISATION_READ_ONLY");
  });
  it("returns a replayed finding even after audit completion", async () => {
    setup();
    rows([{ id: "audit", status: "completed" }]);
    rows([{ id: "finding" }]);
    await expect(
      recordAuditFinding({
        ...identity,
        auditId: "audit",
        idempotencyKey: "finding-key",
        category: "security",
        severity: "low",
        title: "Finding",
        summary: "Summary",
        evidenceExcerpt: "Evidence",
        sourceLabel: "Site",
        recommendation: "Review",
      })
    ).resolves.toEqual({ findingId: "finding", deduplicated: true });
  });
  it("checks project ownership before returning a pack replay", async () => {
    setup();
    rows([]);
    await expect(
      commitPackPatch({
        ...identity,
        packId: "pack",
        baseRevision: 0,
        idempotencyKey: "patch-key",
        patches: [{ field: "name", value: "test" }],
        evidenceIds: [],
        rationale: "Update",
      })
    ).rejects.toThrow("PACK_NOT_FOUND");
  });
});
