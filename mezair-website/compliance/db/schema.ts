import { sql } from "drizzle-orm";
import {
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const role = pgEnum("role", ["owner", "admin", "editor", "viewer"]);
export const entitlementStatus = pgEnum("entitlement_status", [
  "trialing",
  "active",
  "past_due",
  "unpaid",
  "canceled",
]);
export const reviewStatus = pgEnum("review_status", [
  "reviewed",
  "changed_since_review",
  "never_reviewed",
  "overdue",
]);
export const frameworkState = pgEnum("framework_state", ["draft", "published", "archived"]);
export const auditSourceType = pgEnum("audit_source_type", [
  "website",
  "website_basic_auth",
  "document_pack",
  "agent",
]);
export const auditStatus = pgEnum("audit_status", ["queued", "running", "completed", "failed"]);
export const auditFindingSeverity = pgEnum("audit_finding_severity", ["low", "medium", "high", "critical"]);
export const auditFindingStatus = pgEnum("audit_finding_status", ["open", "accepted", "dismissed"]);

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

export const organisations = pgTable("organisations", {
  id: uuid("id").primaryKey().defaultRandom(),
  workspaceKey: text("workspace_key").notNull().unique(),
  name: text("name").notNull(),
  entitlement: entitlementStatus("entitlement").notNull().default("unpaid"),
  trialEndsAt: timestamp("trial_ends_at", { withTimezone: true })
    .notNull()
    .default(sql`now() + interval '7 days'`),
  mcpWriteCount: integer("mcp_write_count").notNull().default(0),
  exportCount: integer("export_count").notNull().default(0),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  purgeAfter: timestamp("purge_after", { withTimezone: true }),
  ...timestamps,
});

export const memberships = pgTable(
  "memberships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organisationId: uuid("organisation_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    workosUserId: text("workos_user_id").notNull(),
    role: role("role").notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [uniqueIndex("membership_org_user").on(table.organisationId, table.workosUserId)]
);

export const frameworkTemplates = pgTable(
  "framework_templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organisationId: uuid("organisation_id").references(() => organisations.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    ...timestamps,
  },
  (table) => [uniqueIndex("framework_template_scope_key").on(table.organisationId, table.key)]
);

export const frameworkVersions = pgTable(
  "framework_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    templateId: uuid("template_id")
      .notNull()
      .references(() => frameworkTemplates.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    state: frameworkState("state").notNull().default("draft"),
    definition: jsonb("definition").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [uniqueIndex("framework_version_number").on(table.templateId, table.version)]
);

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organisationId: uuid("organisation_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    purpose: text("purpose").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    purgeAfter: timestamp("purge_after", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [index("projects_org_idx").on(table.organisationId)]
);

export const packs = pgTable(
  "packs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    frameworkVersionId: uuid("framework_version_id")
      .notNull()
      .references(() => frameworkVersions.id),
    currentRevision: integer("current_revision").notNull().default(0),
    ...timestamps,
  },
  (table) => [uniqueIndex("pack_project_framework").on(table.projectId, table.frameworkVersionId)]
);

export const packRevisions = pgTable(
  "pack_revisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    packId: uuid("pack_id")
      .notNull()
      .references(() => packs.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(),
    snapshot: jsonb("snapshot").notNull(),
    rationale: text("rationale").notNull(),
    actorId: text("actor_id").notNull(),
    sourceRevisionId: uuid("source_revision_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("pack_revision_number").on(table.packId, table.revision)]
);

export const packPatchRequests = pgTable(
  "pack_patch_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    packId: uuid("pack_id")
      .notNull()
      .references(() => packs.id, { onDelete: "cascade" }),
    idempotencyKey: text("idempotency_key").notNull(),
    result: jsonb("result").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("pack_patch_idempotency").on(table.packId, table.idempotencyKey)]
);

export const sectionReviews = pgTable(
  "section_reviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    packId: uuid("pack_id")
      .notNull()
      .references(() => packs.id, { onDelete: "cascade" }),
    sectionKey: text("section_key").notNull(),
    reviewedRevision: integer("reviewed_revision").notNull(),
    status: reviewStatus("status").notNull(),
    reviewedBy: text("reviewed_by").notNull(),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }).notNull().defaultNow(),
    dueAt: timestamp("due_at", { withTimezone: true }),
  },
  (table) => [uniqueIndex("section_review_pack_key").on(table.packId, table.sectionKey)]
);

export const evidenceEvents = pgTable(
  "evidence_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    idempotencyKey: text("idempotency_key").notNull(),
    category: text("category").notNull(),
    facts: jsonb("facts").notNull(),
    sourceLabel: text("source_label").notNull(),
    sourceUri: text("source_uri"),
    sourceTimestamp: timestamp("source_timestamp", { withTimezone: true }).notNull(),
    contentHash: text("content_hash"),
    actorId: text("actor_id").notNull(),
    clientId: text("client_id").notNull(),
    supersededById: uuid("superseded_by_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("evidence_project_idempotency").on(table.projectId, table.idempotencyKey)]
);

export const audits = pgTable(
  "audits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organisationId: uuid("organisation_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    createdBy: text("created_by").notNull(),
    name: text("name").notNull(),
    sourceType: auditSourceType("source_type").notNull(),
    sourceLabel: text("source_label"),
    targetUrl: text("target_url"),
    idempotencyKey: text("idempotency_key"),
    status: auditStatus("status").notNull().default("queued"),
    sourceCount: integer("source_count").notNull().default(0),
    findingCount: integer("finding_count").notNull().default(0),
    error: text("error"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    index("audits_org_created_idx").on(table.organisationId, table.createdAt),
    uniqueIndex("audits_org_idempotency_idx").on(table.organisationId, table.idempotencyKey),
  ]
);

export const auditFindings = pgTable(
  "audit_findings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    auditId: uuid("audit_id")
      .notNull()
      .references(() => audits.id, { onDelete: "cascade" }),
    idempotencyKey: text("idempotency_key"),
    category: text("category").notNull(),
    severity: auditFindingSeverity("severity").notNull(),
    status: auditFindingStatus("status").notNull().default("open"),
    title: text("title").notNull(),
    summary: text("summary").notNull(),
    evidenceExcerpt: text("evidence_excerpt").notNull(),
    sourceLabel: text("source_label").notNull(),
    sourceLocator: text("source_locator"),
    recommendation: text("recommendation").notNull(),
    reviewedBy: text("reviewed_by"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("audit_findings_audit_idx").on(table.auditId),
    uniqueIndex("audit_findings_idempotency_idx").on(table.auditId, table.idempotencyKey),
  ]
);

export const auditEvents = pgTable(
  "audit_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organisationId: uuid("organisation_id")
      .notNull()
      .references(() => organisations.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    actorId: text("actor_id").notNull(),
    action: text("action").notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id").notNull(),
    metadata: jsonb("metadata").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("audit_org_created_idx").on(table.organisationId, table.createdAt)]
);

export const providerWebhookEvents = pgTable("provider_webhook_events", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
});

export const exports = pgTable("exports", {
  id: uuid("id").primaryKey().defaultRandom(),
  projectId: uuid("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  packRevisionId: uuid("pack_revision_id")
    .notNull()
    .references(() => packRevisions.id),
  blobUrl: text("blob_url"),
  sha256: text("sha256").notNull(),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// Only the digest leaves the process issuing the single-use authorisation code.
export const desktopGrants = pgTable(
  "desktop_grants",
  {
    digest: text("digest").primaryKey(),
    challenge: text("challenge").notNull(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    workosUserId: text("workos_user_id").notNull(),
    workspaceKey: text("workspace_key").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("desktop_grants_expiry").on(table.expiresAt)]
);

export const desktopTokens = pgTable(
  "desktop_tokens",
  {
    digest: text("digest").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    workosUserId: text("workos_user_id").notNull(),
    workspaceKey: text("workspace_key").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("desktop_tokens_owner").on(table.projectId, table.workosUserId)]
);

export const requestWindows = pgTable(
  "request_windows",
  {
    key: text("key").primaryKey(),
    count: integer("count").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("request_windows_expiry").on(table.expiresAt)]
);

// One independently revocable MCP credential per user and project.
export const projectTokens = pgTable(
  "project_tokens",
  {
    digest: text("digest").primaryKey(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    workosUserId: text("workos_user_id").notNull(),
    workspaceKey: text("workspace_key").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [uniqueIndex("project_token_user").on(table.projectId, table.workosUserId)]
);
