import { assertWritable } from "@/compliance/lib/entitlements";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/compliance/db";
import { auditEvents, auditFindings, audits, evidenceEvents } from "@/compliance/db/schema";
import { apiRoute } from "@/compliance/lib/api";
import { auditRecord } from "@/compliance/lib/audit";
import { requireProjectAccess } from "@/compliance/lib/auth";

const inputSchema = z.object({
  projectId: z.string().uuid(),
  findingIds: z.array(z.string().uuid()).min(1).max(100)
});

export const POST = apiRoute(
  async (request: Request, { params }: { params: Promise<{ auditId: string }> }) => {
    const input = inputSchema.parse(await request.json());
    const { auditId } = await params;
    const access = await requireProjectAccess(input.projectId, "editor");
    assertWritable(access.organisation.entitlement, access.organisation.trialEndsAt);
    const [audit] = await getDb()
      .select({ id: audits.id, projectId: audits.projectId })
      .from(audits)
      .where(and(eq(audits.id, auditId), eq(audits.organisationId, access.organisation.id)))
      .limit(1);
    if (!audit) throw new Error("AUDIT_NOT_FOUND");
    if (audit.projectId && audit.projectId !== input.projectId) throw new Error("AUDIT_PROJECT_REQUIRED");
    const findings = await getDb()
      .select()
      .from(auditFindings)
      .where(
        and(
          eq(auditFindings.auditId, auditId),
          inArray(auditFindings.id, input.findingIds),
          eq(auditFindings.status, "accepted")
        )
      );
    if (!findings.length) throw new Error("AUDIT_FINDING_NOT_FOUND");
    await getDb().transaction(async (tx) => {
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
              recommendation: finding.recommendation
            },
            sourceLabel: `Mezair Compliance audit · ${finding.sourceLabel}`,
            sourceUri: finding.sourceLocator,
            sourceTimestamp: new Date(),
            contentHash: null,
            actorId: access.userId,
            clientId: "mezair-compliance-audit-mode"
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
          metadata: { findingIds: findings.map((finding) => finding.id) }
        })
      );
    });
    return Response.json({ promoted: findings.length, projectId: input.projectId });
  },
  { mutating: true }
);
