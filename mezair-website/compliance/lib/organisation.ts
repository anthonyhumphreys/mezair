import { and, eq, isNull } from "drizzle-orm";
import { cache } from "react";
import { cookies } from "next/headers";
import { hostedIdentity } from "@/lib/auth";
import { getBilling, listOrganizations } from "@/lib/hosted";
import type { HostedIdentity, HostedBillingOverview } from "@/lib/hosted/types";
import { getDb } from "@/compliance/db";
import { memberships, organisations } from "@/compliance/db/schema";
import { archiveKey, resolveWorkspace } from "./workspace";

export const workspaceCookie = "mezair-compliance-workspace";

// Browser sessions and project credentials both check current hosted access.
// The local rows supply foreign keys, never permission to enter a workspace.
export async function authorizeWorkspace(identity: HostedIdentity, key?: string) {
  const billing = await getBilling(identity);
  const team =
    key?.startsWith("team:") && billing.lifecycle === "active"
      ? (await listOrganizations(identity)).organizations.find((org) => key === "team:" + org.id)
      : undefined;
  const workspace = resolveWorkspace(billing, key, team);
  const userId = identity.workosUserId;
  if (!workspace) {
    const orgId = archiveKey(billing, key, team);
    if (!orgId) throw new Error("FORBIDDEN");
    // Only successful paid visits create active workspace and membership rows.
    const [archive] = await getDb()
      .select({ organisation: organisations, membership: memberships })
      .from(organisations)
      .innerJoin(memberships, eq(organisations.id, memberships.organisationId))
      .where(
        and(
          eq(organisations.workspaceKey, orgId),
          eq(organisations.entitlement, "active"),
          eq(memberships.workosUserId, userId),
          isNull(organisations.deletedAt),
          isNull(memberships.revokedAt)
        )
      )
      .limit(1);
    if (!archive) throw new Error("FORBIDDEN");
    return {
      organisation: { ...archive.organisation, entitlement: "unpaid" as const },
      membership: { ...archive.membership, role: "viewer" as const },
      userId,
      orgId,
      billing,
      readOnly: true,
    };
  }
  const db = getDb();
  const [organisation] = await db
    .insert(organisations)
    .values({
      workspaceKey: workspace.key,
      name: workspace.name,
      entitlement: "active",
    })
    .onConflictDoUpdate({
      target: organisations.workspaceKey,
      set: { name: workspace.name, entitlement: "active" },
    })
    .returning();
  if (organisation.deletedAt) throw new Error("ORGANISATION_NOT_FOUND");
  const [membership] = await db
    .insert(memberships)
    .values({
      organisationId: organisation.id,
      workosUserId: userId,
      role: workspace.role,
    })
    .onConflictDoUpdate({
      target: [memberships.organisationId, memberships.workosUserId],
      set: { role: workspace.role },
    })
    .returning();
  if (membership.revokedAt) throw new Error("FORBIDDEN");
  return { organisation, membership, userId, orgId: workspace.key, billing, readOnly: false };
}

export async function archiveWorkspaces(identity: HostedIdentity, billing: HostedBillingOverview) {
  if (billing.lifecycle !== "active" || billing.complianceAccess === undefined) return [];
  const rows = await getDb()
    .select({ key: organisations.workspaceKey, name: organisations.name })
    .from(organisations)
    .innerJoin(memberships, eq(organisations.id, memberships.organisationId))
    .where(
      and(
        eq(memberships.workosUserId, identity.workosUserId),
        eq(organisations.entitlement, "active"),
        isNull(memberships.revokedAt),
        isNull(organisations.deletedAt)
      )
    );
  const teams = rows.some((row) => row.key.startsWith("team:"))
    ? (await listOrganizations(identity)).organizations
    : [];
  return rows.filter((row) =>
    archiveKey(
      billing,
      row.key,
      teams.find((team) => row.key === "team:" + team.id)
    )
  );
}

export const requireOrganisation = cache(async () => {
  const identity = await hostedIdentity();
  if (!identity) throw new Error("UNAUTHENTICATED");
  return authorizeWorkspace(identity, (await cookies()).get(workspaceCookie)?.value);
});

const weights = { viewer: 0, editor: 1, admin: 2, owner: 3 };
export async function requireOrganisationRole(minimum: keyof typeof weights) {
  const context = await requireOrganisation();
  if (weights[context.membership.role] < weights[minimum]) throw new Error("FORBIDDEN");
  return context;
}
