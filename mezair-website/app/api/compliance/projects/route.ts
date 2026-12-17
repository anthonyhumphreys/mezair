import { and, count, eq, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/compliance/db";
import {
  auditEvents,
  frameworkTemplates,
  frameworkVersions,
  packRevisions,
  packs,
  projects
} from "@/compliance/db/schema";
import { apiRoute } from "@/compliance/lib/api";
import { auditRecord } from "@/compliance/lib/audit";
import { assertEntitled } from "@/compliance/lib/entitlements";
import { requireOrganisationRole } from "@/compliance/lib/organisation";

const inputSchema = z.object({
  workspaceId: z.string().uuid(),
  name: z.string().min(2).max(120),
  purpose: z.string().min(10).max(2000),
  frameworkVersionIds: z.array(z.string().uuid()).min(1).max(5)
});

export const POST = apiRoute(
  async (request: Request) => {
    const input = inputSchema.parse(await request.json());
    const { organisation, userId } = await requireOrganisationRole("editor");
    if (organisation.id !== input.workspaceId) throw new Error("FORBIDDEN");
    const result = await getDb().transaction(async (tx) => {
      const [usage] = await tx
        .select({ value: count() })
        .from(projects)
        .where(and(eq(projects.organisationId, organisation.id), isNull(projects.deletedAt)));
      assertEntitled({
        entitlement: organisation.entitlement,
        trialEndsAt: organisation.trialEndsAt,
        meter: "projects",
        usage: usage.value
      });
      const versions = await tx
        .select({ id: frameworkVersions.id })
        .from(frameworkVersions)
        .innerJoin(frameworkTemplates, eq(frameworkVersions.templateId, frameworkTemplates.id))
        .where(
          and(
            eq(frameworkVersions.state, "published"),
            or(
              isNull(frameworkTemplates.organisationId),
              eq(frameworkTemplates.organisationId, organisation.id)
            )
          )
        );
      const allowed = new Set(versions.map((version) => version.id));
      if (input.frameworkVersionIds.some((id) => !allowed.has(id)))
        throw new Error("FRAMEWORK_VERSION_NOT_PUBLISHED");
      const [project] = await tx
        .insert(projects)
        .values({ organisationId: organisation.id, name: input.name, purpose: input.purpose })
        .returning();
      for (const versionId of input.frameworkVersionIds) {
        const [pack] = await tx
          .insert(packs)
          .values({ projectId: project.id, frameworkVersionId: versionId })
          .returning();
        await tx
          .insert(packRevisions)
          .values({
            packId: pack.id,
            revision: 0,
            snapshot: { values: {}, evidenceIds: [] },
            rationale: "Pack created",
            actorId: "system"
          });
      }
      await tx.insert(auditEvents).values(
        auditRecord({
          organisationId: organisation.id,
          projectId: project.id,
          actorId: userId,
          action: "project.created",
          targetType: "project",
          targetId: project.id,
          metadata: { frameworkVersionIds: input.frameworkVersionIds }
        })
      );
      return project;
    });
    return Response.json(result, { status: 201 });
  },
  { mutating: true }
);
