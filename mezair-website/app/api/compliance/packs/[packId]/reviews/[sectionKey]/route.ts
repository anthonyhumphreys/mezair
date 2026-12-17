import { z } from "zod";
import { apiRoute, readJson } from "@/compliance/lib/api";
import { reviewSection } from "@/compliance/lib/review-section";

export const POST = apiRoute(
  async (request: Request, { params }: { params: Promise<{ packId: string; sectionKey: string }> }) => {
    const { packId, sectionKey } = await params;
    const { revision } = z
      .object({ revision: z.number().int().nonnegative() })
      .parse(await readJson(request));
    return reviewSection(packId, sectionKey, revision);
  },
  { mutating: true }
);
