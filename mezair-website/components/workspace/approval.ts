import type { WorkspaceApproval } from "./types";

export interface RawApproval {
  sessionId: string;
  requestKey: string;
  requestId?: string | number;
  kind?: string;
  reason?: string;
  command?: string;
  repoName?: string;
  workspaceName?: string;
  policy?: string;
  requestedAction?: string;
  risk?: string;
  reviewInDesktop?: string;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function parseApproval(value: unknown): RawApproval | null {
  const item = record(value);
  const sessionId = stringValue(item?.sessionId);
  const requestKey = stringValue(item?.requestKey);
  if (!sessionId || !requestKey) return null;
  const policy = record(item?.policy);
  return {
    sessionId,
    requestKey,
    requestId: typeof item?.requestId === "string" || typeof item?.requestId === "number" ? item.requestId : undefined,
    kind: stringValue(item?.kind),
    reason: stringValue(item?.reason),
    command: stringValue(item?.command),
    repoName: stringValue(item?.repoName),
    workspaceName: stringValue(item?.workspaceName),
    policy: stringValue(policy?.summary) ?? stringValue(item?.policy),
    requestedAction: stringValue(policy?.requestedAction),
    risk: stringValue(policy?.risk),
    reviewInDesktop: stringValue(policy?.blockedReason) ??
      (policy?.requiresFullReview === true ? "Review this request in Desktop." : undefined),
  };
}

// Request keys are scoped to an agent session. Keep both parts through dispatch.
export function approvalIdFor(request: RawApproval) {
  return JSON.stringify([request.sessionId, request.requestKey]);
}

export function approvalView(request: RawApproval, threadTitle?: string): WorkspaceApproval {
  const missingAction = request.kind === "command"
    ? !request.command?.trim()
    : !request.requestedAction?.trim() && !request.command?.trim();
  return {
    id: approvalIdFor(request),
    title: request.kind === "command" ? "Run command" : request.kind === "file_change" ? "Change files" : "Grant permission",
    origin: [request.workspaceName, request.repoName, threadTitle ?? `Session ${request.sessionId}`].filter(Boolean).join(" · "),
    command: request.command,
    detail: request.reason ?? request.policy ?? "",
    scope: request.requestedAction ?? (request.reason ? request.policy : undefined),
    risk: request.risk,
    reviewInDesktop: request.reviewInDesktop ?? (missingAction ? "Open Desktop to inspect the full request." : undefined),
    state: "pending",
  };
}
