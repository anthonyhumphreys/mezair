import { and, eq } from "drizzle-orm";
import { getDb } from "@/compliance/db";
import { auditEvents, frameworkTemplates, frameworkVersions } from "@/compliance/db/schema";
import { apiRoute } from "@/compliance/lib/api";
import { auditRecord } from "@/compliance/lib/audit";
import { assertWritable } from "@/compliance/lib/entitlements";
import { frameworkDefinitionSchema } from "@/compliance/lib/framework";
import { requireOrganisationRole } from "@/compliance/lib/organisation";

export const POST = apiRoute(
  async (_: Request, { params }: { params: Promise<{ versionId: string }> }) => {
    const { versionId } = await params;
    const { organisation, userId } = await requireOrganisationRole("admin");
    assertWritable(organisation.entitlement, organisation.trialEndsAt);
    const [row] = await getDb()
      .select({ version: frameworkVersions })
      .from(frameworkVersions)
      .innerJoin(frameworkTemplates, eq(frameworkVersions.templateId, frameworkTemplates.id))
      .where(
        and(
          eq(frameworkVersions.id, versionId),
          eq(frameworkTemplates.organisationId, organisation.id),
          eq(frameworkVersions.state, "draft")
        )
      )
      .limit(1);
    if (!row) return Response.json({ error: "Draft not found" }, { status: 404 });
    frameworkDefinitionSchema.parse(row.version.definition);
    const published = await getDb().transaction(async (tx) => {
      const [updated] = await tx
        .update(frameworkVersions)
        .set({ state: "published", publishedAt: new Date() })
        .where(and(eq(frameworkVersions.id, versionId), eq(frameworkVersions.state, "draft")))
        .returning();
      if (!updated) throw new Error("REVISION_CONFLICT");
      await tx.insert(auditEvents).values(
        auditRecord({
          organisationId: organisation.id,
          actorId: userId,
          action: "framework.published",
          targetType: "framework_version",
          targetId: updated.id,
          metadata: { version: updated.version },
        })
      );
      return updated;
    });
    return Response.json(published);
  },
  { mutating: true }
);
