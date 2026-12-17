import { apiRoute } from "@/compliance/lib/api";
import { revokeDesktop } from "@/compliance/lib/desktop-auth";

export const DELETE = apiRoute(
  async (_: Request, { params }: { params: Promise<{ projectId: string }> }) => {
    await revokeDesktop((await params).projectId);
    return Response.json({ revoked: true });
  },
  { mutating: true }
);
