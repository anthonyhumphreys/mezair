import { del } from "@vercel/blob";
import { and, eq, isNotNull, lte } from "drizzle-orm";
import { getDb } from "@/compliance/db";
import { exports as exportRecords, organisations, projects } from "@/compliance/db/schema";
import { apiRoute } from "@/compliance/lib/api";

export const GET = apiRoute(async (request: Request) => {
  if (
    !process.env.CRON_SECRET ||
    request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`
  )
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  const now = new Date();
  const expiredProjects = await getDb()
    .select()
    .from(projects)
    .where(and(isNotNull(projects.deletedAt), lte(projects.purgeAfter, now)));
  for (const project of expiredProjects) {
    await getDb().transaction(async (tx) => {
      const [expired] = await tx
        .select()
        .from(projects)
        .where(and(eq(projects.id, project.id), isNotNull(projects.deletedAt), lte(projects.purgeAfter, now)))
        .for("update");
      if (!expired) return;
      const blobs = await tx
        .select({ url: exportRecords.blobUrl })
        .from(exportRecords)
        .where(eq(exportRecords.projectId, project.id));
      if (blobs.length) await del(blobs.map((blob) => blob.url));
      await tx.delete(projects).where(eq(projects.id, project.id));
    });
  }

  const expiredOrganisations = await getDb()
    .select()
    .from(organisations)
    .where(and(isNotNull(organisations.deletedAt), lte(organisations.purgeAfter, now)));
  for (const organisation of expiredOrganisations) {
    await getDb().transaction(async (tx) => {
      const [expired] = await tx
        .select()
        .from(organisations)
        .where(
          and(
            eq(organisations.id, organisation.id),
            isNotNull(organisations.deletedAt),
            lte(organisations.purgeAfter, now)
          )
        )
        .for("update");
      if (!expired) return;
      const blobs = await tx
        .select({ url: exportRecords.blobUrl })
        .from(exportRecords)
        .innerJoin(projects, eq(exportRecords.projectId, projects.id))
        .where(eq(projects.organisationId, organisation.id));
      if (blobs.length) await del(blobs.map((blob) => blob.url));
      await tx.delete(organisations).where(eq(organisations.id, organisation.id));
    });
  }
  return Response.json({
    purgedProjects: expiredProjects.length,
    purgedOrganisations: expiredOrganisations.length
  });
});
