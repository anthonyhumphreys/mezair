import { desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/compliance/db";
import { auditFindings, audits, evidenceEvents } from "@/compliance/db/schema";
import type { projectForWorkspace } from "./auth";
import { promoteFindings, reviewFinding } from "./audit-review";
import { exportPack } from "./export-pack";
import { patchPackInput } from "./framework";
import {
  commitPackPatch,
  completeAudit,
  getPackStatus,
  getProjectContext,
  recordAuditFinding,
  recordEvidence,
  startAudit,
} from "./mcp-service";
import { reviewSection } from "./review-section";
import { assertSafeAgentPayload } from "./security";

type Access = Awaited<ReturnType<typeof projectForWorkspace>>;
const id = z.string().uuid();
const label = z.string().trim().min(1).max(300);
const description = z.string().trim().min(3).max(2000);
const pack = { packId: id, revision: z.number().int().nonnegative() };
const command = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("evidence"),
      projectId: id,
      idempotencyKey: id,
      sourceLabel: label,
      fact: description,
    })
    .strict(),
  patchPackInput.extend({ action: z.literal("patch"), projectId: id, packId: id }).strict(),
  z.object({ action: z.literal("review"), projectId: id, ...pack, sectionKey: label }).strict(),
  z.object({ action: z.literal("export"), projectId: id, ...pack }).strict(),
  z
    .object({
      action: z.literal("startAudit"),
      projectId: id,
      idempotencyKey: id,
      name: label,
      sourceLabel: label,
    })
    .strict(),
  z
    .object({
      action: z.literal("finding"),
      projectId: id,
      auditId: id,
      idempotencyKey: id,
      category: label,
      severity: z.enum(["low", "medium", "high", "critical"]),
      title: label,
      summary: description,
      evidenceExcerpt: description,
      sourceLabel: label,
      sourceLocator: label.optional(),
      recommendation: description,
    })
    .strict(),
  z.object({ action: z.literal("completeAudit"), projectId: id, auditId: id }).strict(),
  z
    .object({
      action: z.literal("reviewFinding"),
      projectId: id,
      auditId: id,
      findingId: id,
      status: z.enum(["open", "accepted", "dismissed"]),
    })
    .strict(),
  z
    .object({
      action: z.literal("promote"),
      projectId: id,
      auditId: id,
      findingIds: z.array(id).min(1).max(100),
    })
    .strict(),
]);

export async function desktopAction(access: Access, body: unknown, legacy: boolean) {
  assertSafeAgentPayload(body);
  const input = command.parse(
    legacy && body && typeof body === "object" ? { action: "evidence", ...body } : body
  );
  if (access.project.id !== input.projectId || (legacy && input.action !== "evidence"))
    throw new Error("FORBIDDEN");
  if (input.action === "export") return exportPack(input.packId, { access, revision: input.revision });
  if (access.readOnly || access.membership.role === "viewer") throw new Error("ORGANISATION_READ_ONLY");
  const common = {
    organisationId: access.organisation.id,
    actorId: access.userId,
    projectId: access.project.id,
  };
  switch (input.action) {
    case "evidence":
      return Response.json(
        await recordEvidence({
          ...common,
          clientId: "mezair-desktop",
          category: "decision",
          facts: { decision: input.fact },
          sourceLabel: input.sourceLabel,
          idempotencyKey: input.idempotencyKey,
          sourceTimestamp: new Date().toISOString(),
        })
      );
    case "patch":
      return Response.json(
        await commitPackPatch({ ...input, ...common }, { meterMcpWrite: false, desktop: true })
      );
    case "review":
      return reviewSection(input.packId, input.sectionKey, input.revision, access);
    case "startAudit":
      return Response.json(await startAudit({ ...input, ...common }));
    case "finding":
      return Response.json(await recordAuditFinding({ ...input, ...common }));
    case "completeAudit":
      return Response.json(await completeAudit({ ...input, ...common }));
    case "reviewFinding":
      return reviewFinding(input.auditId, input.findingId, input.status, access);
    case "promote":
      return promoteFindings(input.auditId, input, access);
  }
}

export async function desktopProject(access: Access, legacy: boolean) {
  const projectId = access.project.id;
  const [context, status, evidence, recent] = await Promise.all([
    getProjectContext(projectId),
    getPackStatus(projectId, !legacy),
    legacy
      ? []
      : getDb()
          .select({
            id: evidenceEvents.id,
            sourceLabel: evidenceEvents.sourceLabel,
            category: evidenceEvents.category,
            sourceTimestamp: evidenceEvents.sourceTimestamp,
          })
          .from(evidenceEvents)
          .where(eq(evidenceEvents.projectId, projectId))
          .orderBy(desc(evidenceEvents.createdAt))
          .limit(100),
    legacy
      ? []
      : getDb()
          .select({
            id: audits.id,
            name: audits.name,
            status: audits.status,
            findingCount: audits.findingCount,
          })
          .from(audits)
          .where(eq(audits.projectId, projectId))
          .orderBy(desc(audits.createdAt))
          .limit(20),
  ]);
  const findings = recent.length
    ? await getDb()
        .select({
          id: auditFindings.id,
          auditId: auditFindings.auditId,
          category: auditFindings.category,
          title: auditFindings.title,
          severity: auditFindings.severity,
          status: auditFindings.status,
          summary: auditFindings.summary,
          evidenceExcerpt: auditFindings.evidenceExcerpt,
          sourceLabel: auditFindings.sourceLabel,
          sourceLocator: auditFindings.sourceLocator,
          recommendation: auditFindings.recommendation,
        })
        .from(auditFindings)
        .where(
          inArray(
            auditFindings.auditId,
            recent.map((row) => row.id)
          )
        )
        .orderBy(desc(auditFindings.createdAt))
        .limit(100)
    : [];
  return {
    ...context.project,
    workspace: access.organisation.name,
    readOnly: access.readOnly,
    canReview: !legacy && ["admin", "owner"].includes(access.membership.role),
    legacy,
    packs: context.frameworks.map((pack) => ({
      ...pack,
      ...status.find((item) => item.packId === pack.packId),
    })),
    evidence,
    audits: recent.map((audit) => ({
      ...audit,
      findings: findings.filter((finding) => finding.auditId === audit.id),
    })),
  };
}
