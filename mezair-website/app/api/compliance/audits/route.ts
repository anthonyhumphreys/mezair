import { assertWritable } from "@/compliance/lib/entitlements";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { getDb } from "@/compliance/db";
import { auditEvents, audits } from "@/compliance/db/schema";
import { apiRoute, readJson } from "@/compliance/lib/api";
import { auditRecord } from "@/compliance/lib/audit";
import { requireProjectAccess } from "@/compliance/lib/auth";

const inputSchema = z.object({
  projectId: z.string().uuid(),
  name: z.string().trim().min(2).max(120),
  sourceLabel: z.string().trim().min(1).max(300),
  sourceUri: z.string().trim().url().max(2000).optional(),
});

export const POST = apiRoute(
  async (request: Request) => {
    const input = inputSchema.parse(await readJson(request));
    const access = await requireProjectAccess(input.projectId, "editor");
    assertWritable(access.organisation.entitlement, access.organisation.trialEndsAt);
    const audit = await getDb().transaction(async (tx) => {
      const [created] = await tx
        .insert(audits)
        .values({
          organisationId: access.organisation.id,
          projectId: input.projectId,
          createdBy: access.userId,
          name: input.name,
          sourceType: "agent",
          sourceLabel: input.sourceLabel,
          targetUrl: input.sourceUri ?? null,
          idempotencyKey: `dashboard:${randomUUID()}`,
          status: "running",
          sourceCount: 1,
        })
        .returning();
      await tx.insert(auditEvents).values(
        auditRecord({
          organisationId: access.organisation.id,
          projectId: input.projectId,
          actorId: access.userId,
          action: "audit.started",
          targetType: "audit",
          targetId: created.id,
          metadata: { sourceLabel: input.sourceLabel, sourceUri: input.sourceUri },
        })
      );
      return created;
    });
    return Response.json(
      {
        ...audit,
        mcpEndpoint: `${process.env.NEXT_PUBLIC_APP_URL ?? new URL(request.url).origin}/api/compliance/mcp/${input.projectId}`,
      },
      { status: 201 }
    );
  },
  { mutating: true }
);
