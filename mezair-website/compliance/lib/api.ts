import { ZodError } from "zod";
import { validateOrigin } from "@/compliance/lib/security";

const statusByCode: Record<string, number> = {
  UNAUTHENTICATED: 401,
  ORGANISATION_REQUIRED: 401,
  FORBIDDEN: 403,
  INVALID_ORIGIN: 403,
  INVALID_JSON: 400,
  ORGANISATION_MEMBERSHIP_REVOKED: 403,
  ORGANISATION_READ_ONLY: 403,
  ORGANISATION_READ_ONLY_OR_EXPORT_LIMIT: 403,
  ORGANISATION_READ_ONLY_OR_MCP_LIMIT: 403,
  TRIAL_PROJECTS_LIMIT: 403,
  TRIAL_MEMBERS_LIMIT: 403,
  TRIAL_CUSTOMFRAMEWORKS_LIMIT: 403,
  TRIAL_MCPWRITES_LIMIT: 403,
  TRIAL_EXPORTS_LIMIT: 403,
  PROJECT_NOT_FOUND: 404,
  PACK_NOT_FOUND: 404,
  REVISION_NOT_FOUND: 404,
  ORGANISATION_NOT_FOUND: 404,
  FRAMEWORK_DRAFT_NOT_FOUND: 404,
  FRAMEWORK_VERSION_NOT_FOUND: 404,
  SECTION_NOT_FOUND: 404,
  EMPTY_REVISION: 400,
  REVISION_CONFLICT: 409,
  ROLLBACK_FRAMEWORK_MISMATCH: 409,
  FRAMEWORK_KEY_MISMATCH: 409,
  FRAMEWORK_VERSION_NOT_PUBLISHED: 409,
  INVALID_FRAMEWORK_UPGRADE: 409,
  BILLING_ALREADY_ACTIVE: 409,
  BILLING_MANAGE_EXISTING: 409,
  BILLING_ACCOUNT_NOT_FOUND: 409,
  INVALID_SOURCE_TIMESTAMP: 400,
  UNKNOWN_FIELD: 400,
  CROSS_PROJECT_EVIDENCE: 422,
  IDEMPOTENCY_KEY_CONFLICT: 409,
  RATE_LIMITED: 429,
  RATE_LIMIT_NOT_CONFIGURED: 503,
  BILLING_NOT_CONFIGURED: 503,
  BILLING_CHECKOUT_UNAVAILABLE: 503,
  PAYLOAD_TOO_LARGE: 413,
  RAW_CONTEXT_REJECTED: 422,
  AUDIT_NOT_FOUND: 404,
  AUDIT_FINDING_NOT_FOUND: 404,
  AUDIT_PROJECT_REQUIRED: 400,
  AUDIT_COMPLETED: 409,
};

export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error("INVALID_JSON");
    throw error;
  }
}

export function errorCode(error: unknown) {
  if (error instanceof ZodError) return "VALIDATION_ERROR";
  if (error instanceof Error && /^[A-Z][A-Z0-9_]+$/.test(error.message)) return error.message;
  return "INTERNAL_ERROR";
}

function errorResponse(error: unknown, requestId: string) {
  const code = errorCode(error);
  const status = error instanceof ZodError ? 400 : (statusByCode[code] ?? 500);
  const details =
    error instanceof ZodError
      ? error.issues.map((issue) => ({ code: issue.code, path: issue.path, message: issue.message }))
      : undefined;
  const currentRevision =
    error instanceof Error && "currentRevision" in error
      ? (error as Error & { currentRevision?: number }).currentRevision
      : undefined;

  if (status >= 500) {
    console.error(JSON.stringify({ level: "error", requestId, code }));
  }

  return Response.json(
    {
      error: status >= 500 ? "Something went wrong" : code,
      code,
      ...(details ? { details } : {}),
      ...(currentRevision !== undefined ? { currentRevision } : {}),
    },
    { status }
  );
}

function privateResponse(response: Response, requestId: string) {
  const headers = new Headers(response.headers);
  headers.set("cache-control", "private, no-store");
  headers.set("x-request-id", requestId);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export function apiRoute<TContext = unknown>(
  handler: (request: Request, context: TContext) => Promise<Response>,
  options: { mutating?: boolean } = {}
) {
  return async (request: Request, context: TContext) => {
    const suppliedRequestId = request.headers.get("x-request-id");
    const requestId =
      suppliedRequestId && /^[A-Za-z0-9._-]{1,100}$/.test(suppliedRequestId)
        ? suppliedRequestId
        : crypto.randomUUID();

    try {
      if (options.mutating) validateOrigin(request);
      return privateResponse(await handler(request, context), requestId);
    } catch (error) {
      return privateResponse(errorResponse(error, requestId), requestId);
    }
  };
}
