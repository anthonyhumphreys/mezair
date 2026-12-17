import { assertWritable } from "@/compliance/lib/entitlements";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/compliance/db";
import { auditFindings, audits } from "@/compliance/db/schema";
import { apiRoute } from "@/compliance/lib/api";
import { requireProjectAccess } from "@/compliance/lib/auth";
import { requireOrganisationRole } from "@/compliance/lib/organisation";

const inputSchema = z.object({ status: z.enum(["open", "accepted", "dismissed"]) });

export const PATCH = apiRoute(
  async (request: Request, { params }: { params: Promise<{ auditId: string; findingId: string }> }) => {
    const input = inputSchema.parse(await request.json());
    const { auditId, findingId } = await params;
    const { organisation, userId } = await requireOrganisationRole("editor");
    assertWritable(organisation.entitlement, organisation.trialEndsAt);
    const [audit] = await getDb()
      .select({ id: audits.id, projectId: audits.projectId })
      .from(audits)
      .where(and(eq(audits.id, auditId), eq(audits.organisationId, organisation.id)))
      .limit(1);
    if (!audit) throw new Error("AUDIT_NOT_FOUND");
    if (audit.projectId) await requireProjectAccess(audit.projectId, "editor");
    const [finding] = await getDb()
      .update(auditFindings)
      .set({ status: input.status, reviewedBy: userId, reviewedAt: new Date() })
      .where(and(eq(auditFindings.id, findingId), eq(auditFindings.auditId, auditId)))
      .returning();
    if (!finding) throw new Error("AUDIT_FINDING_NOT_FOUND");
    return Response.json(finding);
  },
  { mutating: true }
);
