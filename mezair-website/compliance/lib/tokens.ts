import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import { deploymentVariable } from "@/lib/deployment-env.js";
import { getDb } from "@/compliance/db";
import { projectTokens } from "@/compliance/db/schema";
import { projectForWorkspace } from "./auth";
import { authorizeWorkspace } from "./organisation";

const digest = (token: string) => createHash("sha256").update(token).digest("hex");

export async function issueToken(projectId: string, workosUserId: string, workspaceKey: string) {
  const token = "mc_" + randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + 30 * 86400000);
  const values = { projectId, workosUserId, workspaceKey, digest: digest(token), expiresAt };
  await getDb()
    .insert(projectTokens)
    .values(values)
    .onConflictDoUpdate({
      target: [projectTokens.projectId, projectTokens.workosUserId],
      set: values,
    });
  return token;
}

export async function authorizeToken(token?: string, projectId?: string) {
  const workosClientId = deploymentVariable("WORKOS_CLIENT_ID", "WORKOS_CLIENT_ID");
  if (!workosClientId || !token || !/^mc_[\w-]{43}$/.test(token)) throw new Error("UNAUTHENTICATED");
  const [record] = await getDb()
    .select()
    .from(projectTokens)
    .where(and(eq(projectTokens.digest, digest(token)), gt(projectTokens.expiresAt, new Date())))
    .limit(1);
  if (!record || (projectId !== undefined && record.projectId !== projectId))
    throw new Error("UNAUTHENTICATED");
  const context = await authorizeWorkspace(
    { workosClientId, workosUserId: record.workosUserId },
    record.workspaceKey
  );
  if (context.readOnly) throw new Error("FORBIDDEN");
  return projectForWorkspace(record.projectId, context);
}
