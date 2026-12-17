import { z } from "zod";
import { apiRoute } from "@/compliance/lib/api";
import { authorizeToken } from "@/compliance/lib/tokens";
import { enforceRateLimit } from "@/compliance/lib/rate-limit";
import { getPackStatus, getProjectContext, recordEvidence } from "@/compliance/lib/mcp-service";

const evidence = z
  .object({
    projectId: z.string().uuid(),
    idempotencyKey: z.string().uuid(),
    sourceLabel: z.string().trim().min(1).max(300),
    fact: z.string().trim().min(3).max(2000)
  })
  .strict();

const desktop = apiRoute(
  async (request) => {
    const token = request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
    const { project, organisation, userId } = await authorizeToken(token);
    await enforceRateLimit([`desktop:${userId}`]);
    if (request.method === "POST") {
      const input = evidence.parse(await request.json());
      if (input.projectId !== project.id) throw new Error("FORBIDDEN");
      return Response.json(
        await recordEvidence({
          projectId: project.id,
          organisationId: organisation.id,
          actorId: userId,
          clientId: "mezair-desktop",
          category: "decision",
          facts: { decision: input.fact },
          sourceLabel: input.sourceLabel,
          idempotencyKey: input.idempotencyKey,
          sourceTimestamp: new Date().toISOString()
        })
      );
    }
    const context = await getProjectContext(project.id);
    const status = await getPackStatus(project.id);
    return Response.json({
      ...context.project,
      workspace: organisation.name,
      packs: context.frameworks.map((pack) => ({
        ...pack,
        ...status.find((item) => item.packId === pack.packId)
      }))
    });
  },
  { mutating: true }
);
export { desktop as GET, desktop as POST };
