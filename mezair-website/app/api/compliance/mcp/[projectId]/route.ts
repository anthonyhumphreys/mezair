import type { AuthInfo, ServerContext } from "@modelcontextprotocol/server";
import { authorizeToken } from "@/compliance/lib/tokens";
import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { z } from "zod";
import { apiRoute } from "@/compliance/lib/api";

import {
  commitPackPatch,
  completeAudit,
  getPackStatus,
  getProjectContext,
  getProjectSnapshot,
  recordAuditFinding,
  recordEvidence,
  startAudit,
} from "@/compliance/lib/mcp-service";
import { enforceRateLimit } from "@/compliance/lib/rate-limit";

const text = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
});

function identityFromContext(context: ServerContext) {
  const authInfo = context.http?.authInfo;
  return {
    projectId: String(authInfo?.extra?.projectId),
    actorId: String(authInfo?.extra?.userId),
    orgId: String(authInfo?.extra?.orgId),
    clientId: authInfo?.clientId ?? "unknown",
  };
}

async function authorise(context: ServerContext, role: "viewer" | "editor" = "viewer") {
  const identity = identityFromContext(context);
  // The stateless HTTP handler verifies the bearer for each request.
  const extra = context.http?.authInfo?.extra;
  if (!extra || typeof extra.organisationId !== "string") throw new Error("UNAUTHENTICATED");
  if (role === "editor" && extra.canEdit !== true) throw new Error("FORBIDDEN");
  return { ...identity, organisationId: extra.organisationId };
}

const handler = createMcpHandler(
  (server) => {
    server.registerTool(
      "start_audit",
      {
        description:
          "Start an agent-led audit session for this project. Explore the site or documentation with your own tools, then submit only structured findings.",
        inputSchema: z.object({
          idempotencyKey: z.string().min(8).max(200),
          name: z.string().min(2).max(120),
          sourceLabel: z.string().min(1).max(300),
          sourceUri: z.string().url().max(2000).optional(),
        }),
      },
      async (input, context) => {
        const identity = await authorise(context, "editor");
        await enforceRateLimit([
          `user:${identity.actorId}`,
          `client:${identity.clientId}`,
          `project:${identity.projectId}`,
        ]);
        return text(await startAudit({ ...input, ...identity }));
      }
    );

    server.registerTool(
      "record_finding",
      {
        description:
          "Submit one structured, source-cited audit finding discovered by the agent. Never submit raw page dumps, code, or transcripts.",
        inputSchema: z.object({
          auditId: z.string().uuid(),
          idempotencyKey: z.string().min(8).max(200),
          category: z.string().min(1).max(120),
          severity: z.enum(["low", "medium", "high", "critical"]),
          title: z.string().min(3).max(240),
          summary: z.string().min(3).max(2000),
          evidenceExcerpt: z.string().min(3).max(2000),
          sourceLabel: z.string().min(1).max(300),
          sourceLocator: z.string().max(2000).optional(),
          recommendation: z.string().min(3).max(2000),
        }),
      },
      async (input, context) => {
        const identity = await authorise(context, "editor");
        await enforceRateLimit([
          `user:${identity.actorId}`,
          `client:${identity.clientId}`,
          `project:${identity.projectId}`,
        ]);
        return text(await recordAuditFinding({ ...input, ...identity }));
      }
    );

    server.registerTool(
      "complete_audit",
      {
        description: "Mark an agent-led audit complete after all findings have been submitted.",
        inputSchema: z.object({ auditId: z.string().uuid() }),
      },
      async (input, context) => {
        const identity = await authorise(context, "editor");
        await enforceRateLimit([
          `user:${identity.actorId}`,
          `client:${identity.clientId}`,
          `project:${identity.projectId}`,
        ]);
        return text(await completeAudit({ ...input, ...identity }));
      }
    );

    server.registerTool(
      "get_project_context",
      {
        description:
          "Get the purpose, active frameworks, current revisions and evidence-writing policy for this project.",
      },
      async (context) => {
        const identity = await authorise(context);
        return text(await getProjectContext(identity.projectId));
      }
    );

    server.registerTool(
      "record_event",
      {
        description:
          "Append one structured material compliance event. Raw code and transcripts are rejected.",
        inputSchema: z.object({
          idempotencyKey: z.string().min(8).max(200),
          category: z.enum(["decision", "data_flow", "vendor", "control", "risk", "workflow_change"]),
          facts: z.record(z.string(), z.unknown()),
          sourceLabel: z.string().min(1).max(300),
          sourceUri: z.string().url().max(2000).optional(),
          sourceTimestamp: z.string().datetime(),
          contentHash: z.string().max(300).optional(),
        }),
      },
      async (input, context) => {
        const identity = await authorise(context, "editor");
        await enforceRateLimit([
          `user:${identity.actorId}`,
          `client:${identity.clientId}`,
          `project:${identity.projectId}`,
        ]);
        return text(await recordEvidence({ ...input, ...identity }));
      }
    );

    server.registerTool(
      "patch_pack",
      {
        description: "Atomically apply typed field patches to a pack revision.",
        inputSchema: z.object({
          packId: z.string().uuid(),
          baseRevision: z.number().int().nonnegative(),
          idempotencyKey: z.string().min(8).max(200),
          patches: z
            .array(z.object({ field: z.string(), value: z.unknown() }))
            .min(1)
            .max(100),
          evidenceIds: z.array(z.string().uuid()).max(100).default([]),
          rationale: z.string().min(3).max(2000),
        }),
      },
      async (input, context) => {
        const identity = await authorise(context, "editor");
        await enforceRateLimit([
          `user:${identity.actorId}`,
          `client:${identity.clientId}`,
          `project:${identity.projectId}`,
        ]);
        try {
          return text(await commitPackPatch({ ...input, ...identity }));
        } catch (error) {
          if (error instanceof Error && error.message === "REVISION_CONFLICT") {
            return {
              isError: true,
              content: [
                {
                  type: "text" as const,
                  text: JSON.stringify({
                    code: "REVISION_CONFLICT",
                    currentRevision: (error as Error & { currentRevision?: number }).currentRevision,
                  }),
                },
              ],
            };
          }
          throw error;
        }
      }
    );

    server.registerTool(
      "checkpoint",
      {
        description:
          "Return missing requirements, stale sections, unsupported claims, unresolved risks and current revisions.",
      },
      async (context) => {
        const identity = await authorise(context);
        return text({
          packs: await getPackStatus(identity.projectId),
          instruction: "Escalate unmitigated high residual risks to a human before processing proceeds.",
        });
      }
    );

    server.registerTool(
      "get_pack_status",
      { description: "Get a lightweight completeness and review summary for planning." },
      async (context) => {
        const identity = await authorise(context);
        return text(await getPackStatus(identity.projectId));
      }
    );

    server.registerResource(
      "project-instructions",
      "compliance://project/instructions",
      { description: "Project instructions and evidence policy", mimeType: "application/json" },
      async (_, context) => {
        const identity = await authorise(context);
        return {
          contents: [
            {
              uri: "compliance://project/instructions",
              text: JSON.stringify(await getProjectContext(identity.projectId)),
            },
          ],
        };
      }
    );

    server.registerResource(
      "project-snapshot",
      "compliance://project/snapshot",
      {
        description: "Active framework definitions and current pack snapshots",
        mimeType: "application/json",
      },
      async (_, context) => {
        const identity = await authorise(context);
        return {
          contents: [
            {
              uri: "compliance://project/snapshot",
              text: JSON.stringify(await getProjectSnapshot(identity.projectId)),
            },
          ],
        };
      }
    );

    server.registerResource(
      "pack-status",
      "compliance://project/pack-status",
      { description: "Current pack state", mimeType: "application/json" },
      async (_, context) => {
        const identity = await authorise(context);
        return {
          contents: [
            {
              uri: "compliance://project/pack-status",
              text: JSON.stringify(await getPackStatus(identity.projectId)),
            },
          ],
        };
      }
    );

    server.registerPrompt(
      "compliance-checkpoint",
      { description: "Review material workflow changes against the current compliance pack." },
      async () => ({
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: "Review this workflow's material decisions, data flows, vendors, controls and risks. Record structured evidence, patch supported fields against the current revision, then run checkpoint. Never send raw code or chat transcripts.",
            },
          },
        ],
      })
    );
  },
  {
    serverInfo: { name: "mezair-compliance", version: "0.0.1" },
  }
);

const secured = withMcpAuth(
  handler,
  async (request, token): Promise<AuthInfo | undefined> => {
    if (!token) return;
    try {
      const projectId = new URL(request.url).pathname.split("/").filter(Boolean).at(-1);
      const { userId, orgId, organisation, membership } = await authorizeToken(token, projectId);
      return {
        token,
        scopes: ["project"],
        clientId: "mezair-compliance",
        extra: {
          projectId,
          userId,
          orgId,
          organisationId: organisation.id,
          canEdit: membership.role !== "viewer",
        },
      };
    } catch {
      return undefined;
    }
  },
  { required: true }
);

const route = apiRoute(async (request: Request) => secured(request), { mutating: true });

export { route as GET, route as POST, route as DELETE };
