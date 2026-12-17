import { and, count, eq, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/compliance/db";
import { auditEvents, frameworkTemplates, frameworkVersions } from "@/compliance/db/schema";
import { apiRoute, readJson } from "@/compliance/lib/api";
import { auditRecord } from "@/compliance/lib/audit";
import { assertEntitled } from "@/compliance/lib/entitlements";
import { frameworkDefinitionSchema } from "@/compliance/lib/framework";
import { requireOrganisationRole } from "@/compliance/lib/organisation";

const inputSchema = z.object({
  workspaceId: z.string().uuid(),
  name: z.string().min(2),
  key: z.string().regex(/^[a-z][a-z0-9_]*$/),
  description: z.string().min(10),
  definition: frameworkDefinitionSchema,
});

export const GET = apiRoute(async () => {
  const { organisation } = await requireOrganisationRole("viewer");
  const rows = await getDb()
    .select({ template: frameworkTemplates, version: frameworkVersions })
    .from(frameworkVersions)
    .innerJoin(frameworkTemplates, eq(frameworkVersions.templateId, frameworkTemplates.id))
    .where(
      and(
        eq(frameworkVersions.state, "published"),
        or(isNull(frameworkTemplates.organisationId), eq(frameworkTemplates.organisationId, organisation.id))
      )
    );
  return Response.json(
    rows.map(({ template, version }) => ({
      id: version.id,
      name: template.name,
      description: template.description,
      version: version.version,
      firstParty: template.organisationId === null,
    }))
  );
});

export const POST = apiRoute(
  async (request: Request) => {
    const input = inputSchema.parse(await readJson(request));
    if (input.definition.key !== input.key) throw new Error("FRAMEWORK_KEY_MISMATCH");
    const { organisation, userId } = await requireOrganisationRole("admin");
    if (organisation.id !== input.workspaceId) throw new Error("FORBIDDEN");
    const created = await getDb().transaction(async (tx) => {
      const [usage] = await tx
        .select({ value: count() })
        .from(frameworkTemplates)
        .where(eq(frameworkTemplates.organisationId, organisation.id));
      assertEntitled({
        entitlement: organisation.entitlement,
        trialEndsAt: organisation.trialEndsAt,
        meter: "customFrameworks",
        usage: usage.value,
      });
      const [template] = await tx
        .insert(frameworkTemplates)
        .values({
          organisationId: organisation.id,
          name: input.name,
          key: input.key,
          description: input.description,
        })
        .returning();
      const [version] = await tx
        .insert(frameworkVersions)
        .values({ templateId: template.id, version: 1, definition: input.definition })
        .returning();
      await tx.insert(auditEvents).values(
        auditRecord({
          organisationId: organisation.id,
          actorId: userId,
          action: "framework.draft_created",
          targetType: "framework_version",
          targetId: version.id,
          metadata: { templateId: template.id, version: version.version },
        })
      );
      return { template, version };
    });
    return Response.json(created, { status: 201 });
  },
  { mutating: true }
);
