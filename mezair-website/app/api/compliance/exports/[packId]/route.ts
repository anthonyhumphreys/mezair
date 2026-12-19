import { apiRoute } from "@/compliance/lib/api";
import { exportPack } from "@/compliance/lib/export-pack";

export const POST = apiRoute(
  async (_: Request, { params }: { params: Promise<{ packId: string }> }) =>
    exportPack((await params).packId),
  { mutating: true }
);
