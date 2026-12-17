import { and, eq } from "drizzle-orm";
import { getDb } from "@/compliance/db";
import { projectTokens } from "@/compliance/db/schema";
import { apiRoute } from "@/compliance/lib/api";
import { requireProjectAccess } from "@/compliance/lib/auth";
import { issueToken } from "@/compliance/lib/tokens";

const changeToken = apiRoute(
  async (request, { params }: { params: Promise<{ projectId: string }> }) => {
    const { projectId } = await params;
    const { userId, orgId } = await requireProjectAccess(projectId, "editor");
    if (request.method === "DELETE") {
      await getDb()
        .delete(projectTokens)
        .where(and(eq(projectTokens.projectId, projectId), eq(projectTokens.workosUserId, userId)));
      return Response.json({ revoked: true });
    }
    return Response.json({ token: await issueToken(projectId, userId, orgId) });
  },
  { mutating: true }
);

export { changeToken as POST, changeToken as DELETE };
