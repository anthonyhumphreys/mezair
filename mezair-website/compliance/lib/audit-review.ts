import { assertWritable } from "@/compliance/lib/entitlements";
import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/compliance/db";
import { auditEvents, auditFindings, audits, evidenceEvents } from "@/compliance/db/schema";
import { auditRecord } from "@/compliance/lib/audit";
import { requireProjectAccess } from "@/compliance/lib/auth";

import { requireOrganisationRole } from "./organisation";
import type { projectForWorkspace } from "./auth";
type DesktopAccess = Awaited<ReturnType<typeof projectForWorkspace>>;

export async function promoteFindings(
  auditId: string,
  input: { projectId: string; findingIds: string[] },
  desktop?: DesktopAccess
) {
  const access = desktop ?? (await requireProjectAccess(input.projectId, "editor"));
  if (access.project.id !== input.projectId) throw new Error("FORBIDDEN");
  assertWritable(access.organisation.entitlement, access.organisation.trialEndsAt);
  const [audit] = await getDb()
    .select({ id: audits.id, projectId: audits.projectId })
    .from(audits)
    .where(and(eq(audits.id, auditId), eq(audits.organisationId, access.organisation.id)))
    .limit(1);
  if (!audit) throw new Error("AUDIT_NOT_FOUND");
  if ((desktop || audit.projectId) && audit.projectId !== input.projectId)
    throw new Error("AUDIT_PROJECT_REQUIRED");
  return getDb().transaction(async (tx) => {
    const findings = await tx
      .select()
      .from(auditFindings)
      .where(
        and(
          eq(auditFindings.auditId, auditId),
          inArray(auditFindings.id, input.findingIds),
          eq(auditFindings.status, "accepted")
        )
      )
      .for("update");
    if (!findings.length || findings.length !== new Set(input.findingIds).size)
      throw new Error("AUDIT_FINDING_NOT_FOUND");
    for (const finding of findings) {
      await tx
        .insert(evidenceEvents)
        .values({
          projectId: input.projectId,
          idempotencyKey: `audit:${auditId}:finding:${finding.id}`,
          category: `audit.${finding.category.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`,
          facts: {
            auditId,
            findingId: finding.id,
            title: finding.title,
            summary: finding.summary,
            severity: finding.severity,
            evidenceExcerpt: finding.evidenceExcerpt,
            recommendation: finding.recommendation,
          },
          sourceLabel: `Mezair Compliance audit · ${finding.sourceLabel}`,
          sourceUri: finding.sourceLocator,
          sourceTimestamp: new Date(),
          contentHash: null,
          actorId: access.userId,
          clientId: "mezair-compliance-audit-mode",
        })
        .onConflictDoNothing({ target: [evidenceEvents.projectId, evidenceEvents.idempotencyKey] });
    }
    await tx.insert(auditEvents).values(
      auditRecord({
        organisationId: access.organisation.id,
        projectId: input.projectId,
        actorId: access.userId,
        action: "audit.findings_promoted",
        targetType: "audit",
        targetId: auditId,
        metadata: { findingIds: findings.map((finding) => finding.id) },
      })
    );
    return Response.json({ promoted: findings.length, projectId: input.projectId });
  });
}
export async function reviewFinding(
  auditId: string,
  findingId: string,
  status: "accepted" | "dismissed" | "open",
  desktop?: DesktopAccess
) {
  const { organisation, userId } = desktop ?? (await requireOrganisationRole("editor"));
  assertWritable(organisation.entitlement, organisation.trialEndsAt);
  const [audit] = await getDb()
    .select({ id: audits.id, projectId: audits.projectId })
    .from(audits)
    .where(and(eq(audits.id, auditId), eq(audits.organisationId, organisation.id)))
    .limit(1);
  if (!audit) throw new Error("AUDIT_NOT_FOUND");
  if (desktop && audit.projectId !== desktop.project.id) throw new Error("FORBIDDEN");
  if (!desktop && audit.projectId) await requireProjectAccess(audit.projectId, "editor");
  const [finding] = await getDb()
    .update(auditFindings)
    .set({ status, reviewedBy: userId, reviewedAt: new Date() })
    .where(and(eq(auditFindings.id, findingId), eq(auditFindings.auditId, auditId)))
    .returning();
  if (!finding) throw new Error("AUDIT_FINDING_NOT_FOUND");
  return Response.json(finding);
}
