import { get } from "@vercel/blob";
import { eq } from "drizzle-orm";
import { getDb } from "@/compliance/db";
import { exports as exportRecords } from "@/compliance/db/schema";
import { apiRoute } from "@/compliance/lib/api";
import { requireProjectAccess } from "@/compliance/lib/auth";

export const GET = apiRoute(async (_: Request, { params }: { params: Promise<{ packId: string }> }) => {
  const { packId: exportId } = await params;
  const [record] = await getDb().select().from(exportRecords).where(eq(exportRecords.id, exportId)).limit(1);
  if (!record?.blobUrl) return Response.json({ error: "Export not found" }, { status: 404 });
  await requireProjectAccess(record.projectId, "viewer");
  const blob = await get(record.blobUrl, { access: "private" });
  if (!blob) return Response.json({ error: "Export file not found" }, { status: 404 });
  return new Response(blob.stream, {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="compliance-pack-${exportId}.pdf"`,
      "cache-control": "private, no-store",
    },
  });
});
