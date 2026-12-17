import { eq } from "drizzle-orm";
import { patchPackInput } from "@/compliance/lib/framework";
import { getDb } from "@/compliance/db";
import { packs } from "@/compliance/db/schema";
import { apiRoute, readJson } from "@/compliance/lib/api";
import { requireProjectAccess } from "@/compliance/lib/auth";
import { assertWritable } from "@/compliance/lib/entitlements";
import { commitPackPatch } from "@/compliance/lib/mcp-service";

const inputSchema = patchPackInput.partial({ idempotencyKey: true });

export const PATCH = apiRoute(
  async (request: Request, { params }: { params: Promise<{ packId: string }> }) => {
    const input = inputSchema.parse(await readJson(request));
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
        actorId: access.userId,
      },
      { meterMcpWrite: false }
    );
    return Response.json(result);
  },
  { mutating: true }
);
