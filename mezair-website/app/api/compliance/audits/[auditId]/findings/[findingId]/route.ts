import { z } from "zod";
import { apiRoute, readJson } from "@/compliance/lib/api";
import { reviewFinding } from "@/compliance/lib/audit-review";

const inputSchema = z.object({ status: z.enum(["open", "accepted", "dismissed"]) });

export const PATCH = apiRoute(
  async (request: Request, { params }: { params: Promise<{ auditId: string; findingId: string }> }) => {
    const input = inputSchema.parse(await readJson(request));
    const { auditId, findingId } = await params;
    return reviewFinding(auditId, findingId, input.status);
  },
  { mutating: true }
);
