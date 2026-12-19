import { del } from "@vercel/blob";
import { hostedCall } from "@/lib/hosted";
import { and, asc, eq, gt, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import { getDb } from "@/compliance/db";
import {
  desktopGrants,
  desktopTokens,
  exports as exportRecords,
  organisations,
  projects,
  projectTokens,
  requestWindows,
} from "@/compliance/db/schema";
import { apiRoute } from "@/compliance/lib/api";

export const GET = apiRoute(async (request: Request) => {
  if (
    !process.env.CRON_SECRET ||
    request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`
  )
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  const now = new Date();
  for (const table of [desktopGrants, desktopTokens, projectTokens, requestWindows]) {
    await getDb().delete(table).where(lte(table.expiresAt, now));
  }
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
      const urls = blobs.flatMap((blob) => (blob.url ? [blob.url] : []));
      if (urls.length) await del(urls);
      await tx.delete(projects).where(eq(projects.id, project.id));
    });
  }

  // The worker is the authority for closed teams and deleted accounts. A
  // missing row, expired subscription or inaccessible worker is never a deletion.
  let cursor: string | undefined;
  for (;;) {
    const batch: { id: string; key: string }[] = await getDb()
      .select({ id: organisations.id, key: organisations.workspaceKey })
      .from(organisations)
      .where(and(isNull(organisations.deletedAt), cursor ? gt(organisations.id, cursor) : undefined))
      .orderBy(asc(organisations.id))
      .limit(80);
    if (!batch.length) break;
    const keys = batch.map((org) => org.key);
    const { purge } = await hostedCall<{ purge: string[] }>("/internal/hosted/compliance-retention", {
      keys,
    });
    if (!Array.isArray(purge) || !purge.every((key) => keys.includes(key)))
      throw new Error("INVALID_RETENTION_RESPONSE");
    if (purge.length)
      await getDb()
        .update(organisations)
        .set({ deletedAt: now, purgeAfter: now })
        .where(inArray(organisations.workspaceKey, purge));
    cursor = batch[batch.length - 1].id;
    if (batch.length < 80) break;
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
      const urls = blobs.flatMap((blob) => (blob.url ? [blob.url] : []));
      if (urls.length) await del(urls);
      await tx.delete(organisations).where(eq(organisations.id, organisation.id));
    });
  }
  return Response.json({
    purgedProjects: expiredProjects.length,
    purgedOrganisations: expiredOrganisations.length,
  });
});
