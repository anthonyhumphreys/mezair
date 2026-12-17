import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/compliance/db";
import { packs } from "@/compliance/db/schema";
import { apiRoute } from "@/compliance/lib/api";
import { requireProjectAccess } from "@/compliance/lib/auth";
import { assertWritable } from "@/compliance/lib/entitlements";
import { commitPackPatch } from "@/compliance/lib/mcp-service";

const inputSchema = z.object({
  baseRevision: z.number().int().nonnegative(),
  idempotencyKey: z.string().min(8).max(200).optional(),
  patches: z
    .array(z.object({ field: z.string(), value: z.unknown() }))
    .min(1)
    .max(100),
  evidenceIds: z.array(z.string().uuid()).max(100).default([]),
  rationale: z.string().min(3).max(2000)
});

export const PATCH = apiRoute(
  async (request: Request, { params }: { params: Promise<{ packId: string }> }) => {
    const input = inputSchema.parse(await request.json());
    const { packId } = await params;
    const [pack] = await getDb().select().from(packs).where(eq(packs.id, packId)).limit(1);
    if (!pack) throw new Error("PACK_NOT_FOUND");

    const access = await requireProjectAccess(pack.projectId, "editor");
    assertWritable(access.organisation.entitlement, access.organisation.trialEndsAt);

    const result = await commitPackPatch(
      {
        ...input,
        idempotencyKey: input.idempotencyKey ?? crypto.randomUUID(),
        organisationId: access.organisation.id,
        projectId: pack.projectId,
        packId,
        actorId: access.userId
      },
      { meterMcpWrite: false }
    );
    return Response.json(result);
  },
  { mutating: true }
);
