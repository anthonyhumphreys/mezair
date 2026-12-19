import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/compliance/db";
import { auditEvents, frameworkTemplates, frameworkVersions } from "@/compliance/db/schema";
import { apiRoute, readJson } from "@/compliance/lib/api";
import { auditRecord } from "@/compliance/lib/audit";
import { assertWritable } from "@/compliance/lib/entitlements";
import { frameworkDefinitionSchema } from "@/compliance/lib/framework";
import { requireOrganisationRole } from "@/compliance/lib/organisation";

const inputSchema = z.object({
  name: z.string().min(2).max(160),
  description: z.string().min(10).max(2000),
  definition: frameworkDefinitionSchema,
});

export const PUT = apiRoute(
  async (request: Request, { params }: { params: Promise<{ versionId: string }> }) => {
    const input = inputSchema.parse(await readJson(request));
    const { versionId } = await params;
    const { organisation, userId } = await requireOrganisationRole("admin");
    assertWritable(organisation.entitlement, organisation.trialEndsAt);

    const [existing] = await getDb()
      .select({ version: frameworkVersions, template: frameworkTemplates })
      .from(frameworkVersions)
      .innerJoin(frameworkTemplates, eq(frameworkVersions.templateId, frameworkTemplates.id))
      .where(
        and(
          eq(frameworkVersions.id, versionId),
          eq(frameworkVersions.state, "draft"),
          eq(frameworkTemplates.organisationId, organisation.id)
        )
      )
      .limit(1);
    if (!existing) throw new Error("FRAMEWORK_DRAFT_NOT_FOUND");
    if (input.definition.key !== existing.template.key) throw new Error("FRAMEWORK_KEY_MISMATCH");

    const updated = await getDb().transaction(async (tx) => {
      await tx
        .update(frameworkTemplates)
        .set({ name: input.name, description: input.description })
        .where(eq(frameworkTemplates.id, existing.template.id));
      const [version] = await tx
        .update(frameworkVersions)
        .set({ definition: input.definition })
        .where(and(eq(frameworkVersions.id, versionId), eq(frameworkVersions.state, "draft")))
        .returning();
      if (!version) throw new Error("REVISION_CONFLICT");
      await tx.insert(auditEvents).values(
        auditRecord({
          organisationId: organisation.id,
          actorId: userId,
          action: "framework.draft_updated",
          targetType: "framework_version",
          targetId: version.id,
          metadata: { version: version.version },
        })
      );
      return version;
    });

    return Response.json(updated);
  },
  { mutating: true }
);
