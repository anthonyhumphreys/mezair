import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/compliance/db";
import { desktopGrants, desktopTokens, projects } from "@/compliance/db/schema";
import { deploymentVariable } from "@/lib/deployment-env.js";
import { authorizeWorkspace } from "./organisation";
import { projectForWorkspace, requireProjectAccess } from "./auth";
import { enforceRateLimit } from "./rate-limit";

const opaque = z.string().regex(/^[a-zA-Z0-9_-]{43}$/);
export const desktopRequest = z.object({
  challenge: opaque,
  state: opaque,
  port: z.coerce.number().int().min(1024).max(65535),
});
const digest = (value: string) => createHash("sha256").update(value).digest("base64url");
const nonce = () => randomBytes(32).toString("base64url");

export async function approveDesktop(form: FormData) {
  const { projectId, challenge, port, state } = desktopRequest
    .extend({ projectId: z.string().uuid() })
    .parse(Object.fromEntries(form));
  const access = await requireProjectAccess(projectId);
  await enforceRateLimit(["desktop-grant:" + access.userId], 12);
  const code = nonce();
  await getDb()
    .insert(desktopGrants)
    .values({
      digest: digest(code),
      challenge,
      projectId,
      workosUserId: access.userId,
      workspaceKey: access.orgId,
      expiresAt: new Date(Date.now() + 120_000),
    });
  // A loopback port is the only caller-controlled part of the redirect destination.
  const url = new URL("http://127.0.0.1:" + port + "/compliance/callback");
  url.search = new URLSearchParams({ code, state }).toString();
  return url;
}

async function scope(record: { workosUserId: string; workspaceKey: string; projectId: string }) {
  const workosClientId = deploymentVariable("WORKOS_CLIENT_ID", "WORKOS_CLIENT_ID");
  if (!workosClientId) throw new Error("UNAUTHENTICATED");
  const access = await authorizeWorkspace(
    { workosClientId, workosUserId: record.workosUserId },
    record.workspaceKey
  );
  return projectForWorkspace(record.projectId, access);
}

export async function exchangeDesktop(input: unknown) {
  const { code, verifier } = z.object({ code: opaque, verifier: opaque }).strict().parse(input);
  const where = and(
    eq(desktopGrants.digest, digest(code)),
    eq(desktopGrants.challenge, digest(verifier)),
    gt(desktopGrants.expiresAt, new Date())
  );
  const [grant] = await getDb().select().from(desktopGrants).where(where);
  if (!grant) throw new Error("UNAUTHENTICATED");
  await scope(grant);
  const token = "md_" + nonce();
  const expiresAt = new Date(Date.now() + 30 * 86_400_000);
  await getDb().transaction(async (tx) => {
    const [project] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, grant.projectId), isNull(projects.deletedAt)))
      .for("update");
    if (!project) throw new Error("FORBIDDEN");
    const [consumed] = await tx
      .delete(desktopGrants)
      .where(and(where, gt(desktopGrants.expiresAt, new Date())))
      .returning();
    if (!consumed) throw new Error("UNAUTHENTICATED");
    await tx.insert(desktopTokens).values({
      digest: digest(token),
      projectId: consumed.projectId,
      workosUserId: consumed.workosUserId,
      workspaceKey: consumed.workspaceKey,
      expiresAt,
    });
  });
  return { token, expiresAt };
}

export async function authorizeDesktop(token?: string) {
  if (!token || !/^md_[\w-]{43}$/.test(token)) throw new Error("UNAUTHENTICATED");
  const [record] = await getDb()
    .select()
    .from(desktopTokens)
    .where(and(eq(desktopTokens.digest, digest(token)), gt(desktopTokens.expiresAt, new Date())));
  if (!record) throw new Error("UNAUTHENTICATED");
  return scope(record);
}

export async function disconnectDesktop(token?: string) {
  if (!token || !/^md_[\w-]{43}$/.test(token)) throw new Error("UNAUTHENTICATED");
  await getDb()
    .delete(desktopTokens)
    .where(eq(desktopTokens.digest, digest(token)));
}

export async function revokeDesktop(projectId: string) {
  const { userId } = await requireProjectAccess(projectId);
  await getDb().transaction(async (tx) => {
    await tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).for("update");
    for (const table of [desktopGrants, desktopTokens]) {
      await tx.delete(table).where(and(eq(table.projectId, projectId), eq(table.workosUserId, userId)));
    }
  });
}
