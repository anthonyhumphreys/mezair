import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/compliance/db";
import { auditEvents, frameworkTemplates, frameworkVersions } from "@/compliance/db/schema";
import { apiRoute } from "@/compliance/lib/api";
import { auditRecord } from "@/compliance/lib/audit";
import { assertWritable } from "@/compliance/lib/entitlements";
import { requireOrganisationRole } from "@/compliance/lib/organisation";

export const POST = apiRoute(
  async (_: Request, { params }: { params: Promise<{ versionId: string }> }) => {
    const { versionId } = await params;
    const { organisation, userId } = await requireOrganisationRole("admin");
    assertWritable(organisation.entitlement, organisation.trialEndsAt);

    const [source] = await getDb()
      .select({ version: frameworkVersions, template: frameworkTemplates })
      .from(frameworkVersions)
      .innerJoin(frameworkTemplates, eq(frameworkVersions.templateId, frameworkTemplates.id))
      .where(
        and(
          eq(frameworkVersions.id, versionId),
          eq(frameworkVersions.state, "published"),
          eq(frameworkTemplates.organisationId, organisation.id)
        )
      )
      .limit(1);
    if (!source) throw new Error("FRAMEWORK_VERSION_NOT_FOUND");

    const [existingDraft] = await getDb()
      .select()
      .from(frameworkVersions)
      .where(and(eq(frameworkVersions.templateId, source.template.id), eq(frameworkVersions.state, "draft")))
      .orderBy(desc(frameworkVersions.version))
      .limit(1);
    if (existingDraft) return Response.json(existingDraft);

    const [latest] = await getDb()
      .select({ version: frameworkVersions.version })
      .from(frameworkVersions)
      .where(eq(frameworkVersions.templateId, source.template.id))
      .orderBy(desc(frameworkVersions.version))
      .limit(1);

    const created = await getDb().transaction(async (tx) => {
      const [version] = await tx
        .insert(frameworkVersions)
        .values({
          templateId: source.template.id,
          version: (latest?.version ?? source.version.version) + 1,
          state: "draft",
          definition: source.version.definition,
        })
        .returning();
      await tx.insert(auditEvents).values(
        auditRecord({
          organisationId: organisation.id,
          actorId: userId,
          action: "framework.draft_created",
          targetType: "framework_version",
          targetId: version.id,
          metadata: { sourceVersionId: source.version.id, version: version.version },
        })
      );
      return version;
    });

    return Response.json(created, { status: 201 });
  },
  { mutating: true }
);
