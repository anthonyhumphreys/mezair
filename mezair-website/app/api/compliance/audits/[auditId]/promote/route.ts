import { z } from "zod";
import { apiRoute, readJson } from "@/compliance/lib/api";
import { promoteFindings } from "@/compliance/lib/audit-review";

const inputSchema = z.object({
  projectId: z.string().uuid(),
  findingIds: z.array(z.string().uuid()).min(1).max(100),
});

export const POST = apiRoute(
  async (request: Request, { params }: { params: Promise<{ auditId: string }> }) => {
    const input = inputSchema.parse(await readJson(request));
    const { auditId } = await params;
    return promoteFindings(auditId, input);
  },
  { mutating: true }
);
