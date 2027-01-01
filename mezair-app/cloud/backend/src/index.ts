import { parseDeviceBearer, parseSpikeAuth, type VerifiedAuth } from './auth';
import { AccountCoordinator } from './account-coordinator';
import { SessionCoordinator } from './session-coordinator';
import { buildDescriptor } from './descriptor';
import { handleHostedRequest } from './hosted/routes';
import { hostedEnforcementEnabled } from './hosted/enforcement';
import { handleMachineApiRequest } from './hosted/machine-api';
import {
  emitFeatureUsage,
  FEATURE_USAGE_SAMPLE_RATE,
  type FeatureUsage,
  type UsageOperation,
} from './hosted/feature-metrics';
import { MachineEndpointCoordinator, machineEndpointStub } from './hosted/machine-endpoints';
import { runHostedReconcile } from './hosted/reconciler';
import { runHostedOrganizationReconcile } from './hosted/organization-webhooks';
import { prepareHostedAccountDeletion } from './hosted/organizations';
import { handleFactoryOperation } from './hosted/factories';
import { handleSkillRecommendationsOperation } from './hosted/skill-recommendations';
import { isRecord, parseRpcRequest, rpcErrorResponse, rpcSuccessResponse } from './rpc';
import { OPERATIONS, type OperationName } from '../../contract/operations';
import type { ErrorCode, RpcError, RpcRequest } from '../../contract/envelope';
import { validateSessionAttestParams } from '../../contract/companion';
import { selfHostAccountPage } from './account-page';
import { LIVE_PATH } from './cloud-live';
import { INCLUDED_PATH, MAX_INCLUDED_BYTES } from './hosted/cloud-inference';
import { readBoundedBody } from './request-body';
import { handleMeshMcp } from './mcp/transport';
import { handleMcpOAuth, MCP_RESOURCE_PATH } from './mcp/oauth';

export { AccountCoordinator, SessionCoordinator, MachineEndpointCoordinator };

// Allows the 512 KiB sealed job-input envelope plus bounded manifest/RPC framing.
const RPC_BODY_MAX_BYTES = 640 * 1024;
const AUTH_BODY_MAX_BYTES = 16 * 1024;

function normalizePathname(pathname: string): string {
  let end = pathname.length;
  while (end > 1 && pathname.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end === pathname.length ? pathname : pathname.slice(0, end);
}

function machineUsageOperation(request: Request): UsageOperation | null {
  const path = normalizePathname(new URL(request.url).pathname);
  if (request.method === 'GET' && path === '/v1/mesh/hosts') return 'machine.discover';
  if (request.method !== 'POST') return null;
  if (path === '/v1/mesh/admission-tickets/consume') return 'machine.ticket.consume';
  const match = /^\/v1\/mesh\/hosts\/[A-Za-z0-9_-]{1,128}\/(endpoint|connector-token|presence|admission-tickets|sessions\/revalidate)$/.exec(path);
  if (match === null) return null;
  switch (match[1]) {
    case 'admission-tickets':
      return 'machine.ticket.issue';
    case 'sessions/revalidate':
      return 'machine.trust.refresh';
    default:
      return 'machine.endpoint';
  }
}

function sessionStub(env: Env): DurableObjectStub {
  return env.SESSIONS.get(env.SESSIONS.idFromName('sessions'));
}

/**
 * Turns the request's bearer into a verified {accountId, enrollmentId}.
 * Device tokens are validated against the SessionCoordinator; the spike
 * bearer is honored only when MEZAIR_DEV_SPIKE is enabled for development.
 */
async function authenticate(
  request: Request,
  env: Env,
  operation?: string,
): Promise<
  | (VerifiedAuth & {
      checkedRenewal?: 'worker.connect' | 'device.advertise';
    })
  | null
> {
  const renewal =
    env.MEZAIR_MESH_INLINE_RENEWALS !== 'false' &&
    hostedEnforcementEnabled(env) &&
    (operation === 'worker.connect' || operation === 'device.advertise')
      ? operation
      : undefined;
  const deviceToken = parseDeviceBearer(request.headers.get('Authorization'));
  if (deviceToken !== null) {
    const response = await sessionStub(env).fetch('https://internal.mezair/internal/validate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ accessToken: deviceToken, renewal }),
    });
    if (!response.ok) {
      return null;
    }
    const identity = (await response.json()) as {
      accountId?: unknown;
      enrollmentId?: unknown;
      enrollmentClass?: unknown;
      environmentId?: unknown;
      checkedRenewal?: unknown;
    };
    if (typeof identity.accountId !== 'string' || typeof identity.enrollmentId !== 'string') {
      return null;
    }
    return {
      accountId: identity.accountId,
      enrollmentId: identity.enrollmentId,
      ...(renewal && identity.checkedRenewal === renewal ? { checkedRenewal: renewal } : {}),
      // ENV-01: the session object is authoritative for class; a missing
      // field (older session object) defaults to 'device' — the account
      // object still pins 'ephemeral' on first sight, so a dropped class
      // can never widen an env back to device privileges.
      enrollmentClass: identity.enrollmentClass === 'ephemeral' ? 'ephemeral' : 'device',
      ...(typeof identity.environmentId === 'string'
        ? { environmentId: identity.environmentId }
        : {}),
    };
  }
  if (env.MEZAIR_DEV_SPIKE === 'true') {
    return parseSpikeAuth(request.headers.get('Authorization'));
  }
  return null;
}

/** Forwards a request to the account object with worker-verified identity headers. */
function forwardToAccount(
  env: Env,
  auth: VerifiedAuth,
  init: { method: string; headers: Headers; body?: string; path?: string },
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('x-mezair-account', auth.accountId);
  headers.set('x-mezair-enrollment', auth.enrollmentId);
  // ENV-01: always forward the verified class — omitting it would let a
  // stale client hint downgrade an ephemeral env's effective privileges.
  headers.set('x-mezair-enrollment-class', auth.enrollmentClass ?? 'device');
  if (auth.environmentId !== undefined) {
    headers.set('x-mezair-environment-id', auth.environmentId);
  }
  const id = env.ACCOUNT.idFromName(auth.accountId);
  const stub = env.ACCOUNT.get(id);
  return stub.fetch(
    new Request('https://internal.mezair' + (init.path ?? '/v1/rpc'), {
      method: init.method,
      headers,
      ...(init.body === undefined ? {} : { body: init.body }),
    }),
  );
}

/** Public auth routes: straight JSON bodies, no RPC envelope. */
async function forwardAuthRoute(
  env: Env,
  path: string,
  request: Request,
  bodyText: string,
): Promise<Response> {
  const headers = new Headers({ 'content-type': 'application/json' });
  const authorization = request.headers.get('Authorization');
  if (authorization !== null) {
    headers.set('Authorization', authorization);
  }
  return sessionStub(env).fetch(
    new Request(`https://internal.mezair${path}`, {
      method: 'POST',
      headers,
      body: bodyText,
    }),
  );
}

// A daily request block fails before the Durable Object can return its
// normal envelope. Match only that platform failure. Do not infer a quota
// from authentication, application errors or generic 5xx responses.
function requestLimitResponse(error: unknown, requestId?: string): Response | null {
  if (
    !(error instanceof Error) ||
    !/^Exceeded allowed volume of requests in Durable Objects free tier\b/i.test(error.message)
  )
    return null;
  // Free resets at midnight UTC. Allow a probe every 15 minutes in case
  // service resumes earlier, and avoid caching a temporary failure.
  const dayMs = 86_400_000;
  const seconds = Math.min(900, Math.ceil((dayMs - (Date.now() % dayMs)) / 1_000));
  const body: RpcError = {
    requestId,
    error: { code: 'unavailable', retryable: true, retryAfterMs: seconds * 1_000 },
  };
  return Response.json(body, {
    status: 503,
    headers: { 'Retry-After': String(seconds), 'Cache-Control': 'no-store' },
  });
}

async function handleRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const path = normalizePathname(url.pathname);

  // Self-host operator page. Hosted deployments keep account management on
  // the WorkOS website and must not expose this token-entry surface.
  if (request.method === 'GET' && (path === '/account' || path === '/account/index.html')) {
    if (env.HOSTED_DB !== undefined) {
      return new Response('Account management is provided by the hosted website.', {
        status: 404,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
      });
    }
    return selfHostAccountPage();
  }

  if (request.method === 'GET' && path === '/.well-known/mezair-backend') {
    return Response.json(buildDescriptor(env));
  }

  // BILL-01 hosted surface: /v1/hosted/stripe-webhook (BILL-02) is the
  // signature-verified Stripe inbox; /internal/hosted/* is the HMAC-signed
  // website service channel. Every hosted path 404s when HOSTED_DB is
  // unbound, so self-host deployments expose nothing here.
  if (path.startsWith('/v1/hosted/') || path.startsWith('/internal/hosted/')) {
    return handleHostedRequest(request, env);
  }

  if (path === MCP_RESOURCE_PATH) return handleMeshMcp(request, env);
  const oauth = await handleMcpOAuth(request, env);
  if (oauth !== null) return oauth;

  if (path.startsWith('/v1/mesh/')) {
    const startedAt = Date.now();
    const auth = await authenticate(request, env);
    const response =
      auth === null
        ? rpcErrorResponse(undefined, 'unauthenticated')
        : await handleMachineApiRequest(request, env, auth);
    const operation = machineUsageOperation(request);
    if (operation !== null) {
      const declaredBytes = Number(request.headers.get('content-length') ?? 'NaN');
      emitFeatureUsage({
        operation,
        status: response.status,
        wallMs: Date.now() - startedAt,
        ...(Number.isFinite(declaredBytes) && declaredBytes >= 0
          ? { requestBytes: declaredBytes }
          : {}),
      });
    }
    return response;
  }

  if (path === '/v1/connect') {
    return handleConnect(request, env);
  }

  // MESH-03 artifact byte routes: bytes stream through to the account
  // object's R2 binding — never buffered, never inside an RPC envelope.
  const artifactMatch = /^\/v1\/artifacts\/([A-Za-z0-9_-]{1,128})$/.exec(path);
  if (artifactMatch !== null) {
    return handleArtifactBytes(request, env, artifactMatch[1] as string, url.pathname);
  }

  // Hosted share byte uploads: same streaming rule as artifacts, but the
  // reservation lives on the session object (globally resolvable by id).
  const shareMatch = /^\/v1\/shared\/([A-Za-z0-9_-]{1,128})$/.exec(path);
  if (shareMatch !== null) {
    return handleShareBytes(request, env, url.pathname);
  }

  if (request.method === 'POST' && path.startsWith('/v1/')) {
    const authRoute =
      path === '/v1/enroll'
        ? '/enroll'
        : path === '/v1/session/refresh'
          ? '/session/refresh'
          : path === '/v1/session/revoke'
            ? '/session/revoke'
            : path === '/v1/enrollment-codes'
              ? '/enrollment-codes'
              : null;
    if (authRoute !== null) {
      const bodyText = await readBoundedBody(request, AUTH_BODY_MAX_BYTES);
      if (bodyText === null) {
        return rpcErrorResponse(undefined, 'payload-too-large');
      }
      return forwardAuthRoute(env, authRoute, request, bodyText);
    }
  }

  if (
    LIVE_PATH.test(path) &&
    request.method === 'GET' &&
    request.headers.get('Upgrade')?.toLowerCase() === 'websocket'
  ) {
    const auth = await authenticate(request, env);
    if (!auth) return rpcErrorResponse(undefined, 'unauthenticated');
    return forwardToAccount(env, auth, {
      path,
      method: 'GET',
      headers: new Headers({ Upgrade: 'websocket' }),
    });
  }
  if (path === INCLUDED_PATH && request.method === 'POST') {
    const auth = await authenticate(request, env);
    if (!auth || auth.enrollmentClass !== 'ephemeral' || !auth.environmentId)
      return rpcErrorResponse(undefined, 'forbidden');
    const body = await readBoundedBody(request, MAX_INCLUDED_BYTES);
    if (body === null) return rpcErrorResponse(undefined, 'payload-too-large');
    return forwardToAccount(env, auth, {
      path,
      method: 'POST',
      headers: new Headers({ 'content-type': 'application/json' }),
      body,
    });
  }

  if (path === '/v1/rpc') {
    return handleRpc(request, env);
  }

  return rpcErrorResponse(undefined, 'not-found');
}

async function handleConnect(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'GET') {
    return rpcErrorResponse(undefined, 'malformed-request');
  }
  const auth = await authenticate(request, env);
  if (auth === null) {
    return rpcErrorResponse(undefined, 'unauthenticated');
  }
  if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
    return rpcErrorResponse(undefined, 'malformed-request');
  }
  return forwardToAccount(env, auth, {
    method: 'GET',
    headers: new Headers(request.headers),
  });
}

/**
 * PUT/GET `/v1/artifacts/{artifactId}`: authenticated like any other route,
 * then forwarded to the owning account object with verified identity headers
 * and the request body streamed (never buffered in the Worker).
 */
async function handleArtifactBytes(
  request: Request,
  env: Env,
  _artifactId: string,
  path: string,
): Promise<Response> {
  if (request.method !== 'PUT' && request.method !== 'GET') {
    return rpcErrorResponse(undefined, 'malformed-request');
  }
  const auth = await authenticate(request, env);
  if (auth === null) {
    return rpcErrorResponse(undefined, 'unauthenticated');
  }
  const headers = new Headers();
  headers.set('x-mezair-account', auth.accountId);
  headers.set('x-mezair-enrollment', auth.enrollmentId);
  headers.set('x-mezair-enrollment-class', auth.enrollmentClass ?? 'device');
  if (auth.environmentId !== undefined) {
    headers.set('x-mezair-environment-id', auth.environmentId);
  }
  const contentType = request.headers.get('content-type');
  if (contentType !== null) {
    headers.set('content-type', contentType);
  }
  const contentLength = request.headers.get('content-length');
  if (contentLength !== null) {
    headers.set('content-length', contentLength);
  }
  const stub = env.ACCOUNT.get(env.ACCOUNT.idFromName(auth.accountId));
  const init = {
    method: request.method,
    headers,
    ...(request.method === 'PUT' && request.body !== null
      ? { body: request.body, duplex: 'half' }
      : {}),
  } as RequestInit;
  return stub.fetch(new Request(`https://internal.mezair${path}`, init));
}

/**
 * PUT `/v1/shared/{shareId}`: authenticated like any other route, then
 * forwarded to the session object with verified identity headers and the
 * request body streamed into R2 (never buffered in the Worker).
 */
async function handleShareBytes(request: Request, env: Env, path: string): Promise<Response> {
  if (request.method !== 'PUT') {
    return rpcErrorResponse(undefined, 'malformed-request');
  }
  const auth = await authenticate(request, env);
  if (auth === null) {
    return rpcErrorResponse(undefined, 'unauthenticated');
  }
  const headers = new Headers();
  headers.set('x-mezair-account', auth.accountId);
  headers.set('x-mezair-enrollment', auth.enrollmentId);
  const contentType = request.headers.get('content-type');
  if (contentType !== null) {
    headers.set('content-type', contentType);
  }
  const contentLength = request.headers.get('content-length');
  if (contentLength !== null) {
    headers.set('content-length', contentLength);
  }
  const init = {
    method: 'PUT',
    headers,
    ...(request.body !== null ? { body: request.body, duplex: 'half' } : {}),
  } as RequestInit;
  return sessionStub(env).fetch(new Request(`https://internal.mezair${path}`, init));
}

/**
 * `account.deletionStatus` forwarding: device callers get the standard
 * verified-identity headers; callers whose session is already revoked
 * (i.e. post-deletion) fall back to the raw Authorization header, which
 * the session object accepts only from the deployment admin credential.
 */
async function handleDeletionStatusRpc(
  request: Request,
  env: Env,
  requestId: string,
  params: unknown,
): Promise<Response> {
  const auth = await authenticate(request, env);
  const headers = new Headers({ 'content-type': 'application/json' });
  if (auth !== null) {
    headers.set('x-mezair-account', auth.accountId);
    headers.set('x-mezair-enrollment', auth.enrollmentId);
  } else {
    const authorization = request.headers.get('Authorization');
    if (authorization === null) {
      return rpcErrorResponse(requestId, 'unauthenticated');
    }
    headers.set('Authorization', authorization);
  }
  const response = await sessionStub(env).fetch(
    new Request('https://internal.mezair/internal/account-deletion-status', {
      method: 'POST',
      headers,
      body: JSON.stringify(params ?? {}),
    }),
  );
  const payload = (await response.json().catch(() => null)) as {
    error?: { code?: string };
  } | null;
  if (!response.ok) {
    const code = payload?.error?.code;
    return rpcErrorResponse(requestId, code === 'malformed-request' ? code : 'unauthenticated');
  }
  return rpcSuccessResponse(requestId, payload);
}

/**
 * Reset is the one security operation that may be authorized by a fresh OIDC
 * proof after the existing bearer has been fenced. It therefore reaches the
 * session object before the normal Worker authentication gate.
 */
async function handleSecurityResetRpc(
  request: Request,
  env: Env,
  requestId: string,
  params: unknown,
): Promise<Response> {
  const auth = await authenticate(request, env);
  const headers = new Headers({ 'content-type': 'application/json' });
  if (auth !== null) {
    headers.set('x-mezair-account', auth.accountId);
    headers.set('x-mezair-enrollment', auth.enrollmentId);
    headers.set('x-mezair-enrollment-class', auth.enrollmentClass ?? 'device');
    if (auth.environmentId !== undefined) headers.set('x-mezair-environment-id', auth.environmentId);
  }
  const response = await sessionStub(env).fetch(
    new Request('https://internal.mezair/internal/security-reset', {
      method: 'POST',
      headers,
      body: JSON.stringify(params ?? {}),
    }),
  );
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const code =
      typeof payload === 'object' && payload !== null && 'error' in payload
        ? (payload as { error?: { code?: unknown } }).error?.code
        : undefined;
    const mapped =
      code === 'malformed-request' ||
      code === 'forbidden' ||
      code === 'conflict' ||
      code === 'not-found'
        ? (code as ErrorCode)
        : 'unauthenticated';
    return rpcErrorResponse(requestId, mapped);
  }
  // Reset fences the old account generation just like account deletion.
  // Release its managed routes as well so revoked devices do not leave
  // provider resources behind while the hosted identity stays active.
  if (isRecord(payload) && typeof payload['accountId'] === 'string') {
    await machineEndpointStub(env)
      .fetch('https://internal.mezair/internal/release-account', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ accountId: payload['accountId'] }),
      })
      .catch(() => undefined);
  }
  return rpcSuccessResponse(requestId, payload);
}

async function handleRpc(request: Request, env: Env): Promise<Response> {
  // Sample before encoding body text a second time. Missing lengths stay unknown.
  const sample = Math.random();
  if (sample >= FEATURE_USAGE_SAMPLE_RATE) return handleRpcInternal(request, env);
  const startedAt = Date.now();
  const usage: Partial<FeatureUsage> = {};
  const response = await handleRpcInternal(request, env, usage);
  if (usage.operation) {
    emitFeatureUsage(
      {
        ...usage,
        operation: usage.operation,
        status: response.status,
        wallMs: Date.now() - startedAt,
        responseBytes: Number(response.headers.get('content-length') ?? 'NaN'),
      },
      sample,
    );
  }
  return response;
}

async function handleRpcInternal(
  request: Request,
  env: Env,
  usage?: Partial<FeatureUsage>,
): Promise<Response> {
  if (request.method !== 'POST') {
    return rpcErrorResponse(undefined, 'malformed-request');
  }
  const bodyText = await readBoundedBody(request, RPC_BODY_MAX_BYTES);
  if (bodyText === null) {
    return rpcErrorResponse(undefined, 'payload-too-large');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText) as unknown;
  } catch {
    return rpcErrorResponse(undefined, 'malformed-request');
  }
  const envelope = parseRpcRequest(parsed);
  if (!envelope.ok) {
    return rpcErrorResponse(envelope.requestId, envelope.code);
  }
  if (usage && (OPERATIONS as readonly string[]).includes(envelope.request.operation)) {
    usage.operation = envelope.request.operation as OperationName;
    usage.requestBytes = new TextEncoder().encode(bodyText).byteLength;
    if (usage.operation === 'job.get' || usage.operation === 'job.list') {
      usage.meshPath =
        isRecord(envelope.request.params) && envelope.request.params['view'] === 'status'
          ? 'status'
          : 'full';
    }
    if (
      usage.operation === 'handoff.list' &&
      isRecord(envelope.request.params) &&
      Array.isArray(envelope.request.params['ids'])
    )
      usage.batchItems = envelope.request.params['ids'].length;
  }
  try {
    return await dispatchRpc(request, env, envelope, bodyText, usage);
  } catch (error) {
    const limited = requestLimitResponse(error, envelope.request.requestId);
    if (limited) return limited;
    throw error;
  }
}

async function dispatchRpc(
  request: Request,
  env: Env,
  envelope: { request: RpcRequest },
  bodyText: string,
  usage?: Partial<FeatureUsage>,
): Promise<Response> {
  // `account.deletionStatus` is the one op that must stay reachable after
  // deletion revokes every session — authenticate when we can, otherwise
  // forward the raw Authorization for the session object's admin check.
  if (envelope.request.operation === 'account.deletionStatus') {
    return handleDeletionStatusRpc(
      request,
      env,
      envelope.request.requestId,
      envelope.request.params,
    );
  }
  if (envelope.request.operation === 'security.reset') {
    return handleSecurityResetRpc(
      request,
      env,
      envelope.request.requestId,
      envelope.request.params,
    );
  }
  // These views live on the session object. It can check the access token
  // and read the view in one visit, without caching authentication or
  // forwarding client-supplied identity headers.
  const { operation, requestId } = envelope.request;
  if (operation === 'device.list' || operation === 'security.get' || operation === 'session.describe') {
    const accessToken = parseDeviceBearer(request.headers.get('Authorization'));
    if (accessToken !== null) {
      try {
        const response = await sessionStub(env).fetch('https://internal.mezair/internal/session-read', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ accessToken, operation }),
        });
        if (response.ok) return rpcSuccessResponse(requestId, await response.json());
        if (response.status === 401) return rpcErrorResponse(requestId, 'unauthenticated');
        // An older coordinator can briefly serve requests during rollout.
        if (response.status !== 404) return rpcErrorResponse(requestId, 'unavailable');
        if (usage) usage.meshPath = 'session-fallback';
      } catch (error) {
        return requestLimitResponse(error, requestId) ?? rpcErrorResponse(requestId, 'unavailable');
      }
    }
  }
  const auth = await authenticate(request, env, operation);
  if (
    usage &&
    auth &&
    hostedEnforcementEnabled(env) &&
    (operation === 'worker.connect' || operation === 'device.advertise')
  ) {
    usage.meshPath = auth.checkedRenewal ? 'combined-renewal' : 'separate-renewal';
  }
  if (auth === null) {
    return rpcErrorResponse(envelope.request.requestId, 'unauthenticated');
  }
  if (envelope.request.operation.startsWith('skills.recommendations.')) {
    try {
      const result = await handleSkillRecommendationsOperation(
        envelope.request.operation,
        envelope.request.params,
        auth,
        env,
      );
      const value = (await result.json()) as {
        error?: { code?: ErrorCode; details?: Record<string, unknown> };
      };
      const output = result.ok
        ? rpcSuccessResponse(envelope.request.requestId, value)
        : rpcErrorResponse(
            envelope.request.requestId,
            value.error?.code ?? 'forbidden',
            value.error?.details,
          );
      output.headers.set('cache-control', 'private, no-store');
      return output;
    } catch {
      const output = rpcErrorResponse(envelope.request.requestId, 'unavailable');
      output.headers.set('cache-control', 'private, no-store');
      return output;
    }
  }
  if (envelope.request.operation.startsWith('factory.')) {
    try {
      const result = await handleFactoryOperation(envelope.request.operation, envelope.request.params, auth, env);
      const value = await result.json() as {error?: {code?: ErrorCode;details?:Record<string,unknown>}};
      const output = result.ok
        ? rpcSuccessResponse(envelope.request.requestId, value)
        : rpcErrorResponse(envelope.request.requestId, value.error?.code ?? 'forbidden', value.error?.details);
      output.headers.set('cache-control', 'private, no-store');
      return output;
    } catch {
      const output = rpcErrorResponse(envelope.request.requestId, 'unavailable');
      output.headers.set('cache-control', 'private, no-store');
      return output;
    }
  }
  switch (envelope.request.operation) {
    // Device lifecycle lives on the session object — `device_sessions` is
    // the authoritative record for names and revocation. Account deletion
    // shares that home: the session object owns the durable tombstone.
    case 'account.delete':
    case 'device.list':
    case 'device.rename':
    case 'device.revoke': {
      if (envelope.request.operation === 'account.delete' && env.HOSTED_DB !== undefined) {
        const hostedAccount = await env.HOSTED_DB.prepare(
          "SELECT id FROM billing_accounts WHERE sync_account_id = ? AND lifecycle = 'active'",
        )
          .bind(auth.accountId)
          .first<{ id: string }>();
        if (
          hostedAccount !== null &&
          !(await prepareHostedAccountDeletion(env.HOSTED_DB, hostedAccount.id, Date.now()))
        ) {
          return rpcErrorResponse(envelope.request.requestId, 'conflict', {
            reason: 'last-organization-owner',
          });
        }
      }
      const internal =
        envelope.request.operation === 'account.delete'
          ? '/internal/account-delete'
          : envelope.request.operation === 'device.list'
            ? '/internal/device-list'
            : envelope.request.operation === 'device.rename'
              ? '/internal/device-rename'
              : '/internal/device-revoke';
      const response = await sessionStub(env).fetch(
        new Request(`https://internal.mezair${internal}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-mezair-account': auth.accountId,
            'x-mezair-enrollment': auth.enrollmentId,
          },
          body: JSON.stringify(envelope.request.params ?? {}),
        }),
      );
      const payload = (await response.json().catch(() => null)) as {
        error?: { code?: string };
      } | null;
      if (!response.ok) {
        // Preserve the session object's precise error (not-found,
        // malformed-request) rather than collapsing to unauthenticated.
        const code = payload?.error?.code;
        return rpcErrorResponse(
          envelope.request.requestId,
          code === 'not-found' || code === 'malformed-request' ? code : 'unauthenticated',
        );
      }
      if (envelope.request.operation === 'account.delete') {
        await machineEndpointStub(env).fetch('https://internal.mezair/internal/release-account', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ accountId: auth.accountId }),
        }).catch(() => undefined);
      } else if (envelope.request.operation === 'device.revoke') {
        const params = envelope.request.params;
        if (
          typeof params === 'object' && params !== null && !Array.isArray(params) &&
          typeof (params as Record<string, unknown>)['enrollmentId'] === 'string'
        ) {
          await machineEndpointStub(env).fetch('https://internal.mezair/internal/release-enrollment', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              accountId: auth.accountId,
              enrollmentId: (params as Record<string, unknown>)['enrollmentId'],
            }),
          }).catch(() => undefined);
        }
      }
      return rpcSuccessResponse(envelope.request.requestId, payload);
    }
    case 'session.describe': {
      const response = await sessionStub(env).fetch(
        new Request('https://internal.mezair/internal/describe', {
          method: 'POST',
          headers: {
            'x-mezair-account': auth.accountId,
            'x-mezair-enrollment': auth.enrollmentId,
          },
        }),
      );
      if (!response.ok) {
        return rpcErrorResponse(envelope.request.requestId, 'unauthenticated');
      }
      return rpcSuccessResponse(envelope.request.requestId, await response.json());
    }
    case 'security.get':
    case 'security.challenge':
    case 'security.identityChallenge':
    case 'security.bindIdentity':
    case 'security.configure':
    case 'security.recover':
    case 'security.approve':
    case 'security.setPolicy':
    case 'security.updateRecovery': {
      const internal =
        envelope.request.operation === 'security.get'
          ? '/internal/security-get'
          : envelope.request.operation === 'security.challenge'
            ? '/internal/security-challenge'
            : envelope.request.operation === 'security.identityChallenge'
              ? '/internal/security-identity-challenge'
              : envelope.request.operation === 'security.bindIdentity'
                ? '/internal/security-bind-identity'
                : envelope.request.operation === 'security.configure'
                  ? '/internal/security-configure'
                  : envelope.request.operation === 'security.recover'
                    ? '/internal/security-recover'
                    : envelope.request.operation === 'security.approve'
                      ? '/internal/security-approve'
                      : envelope.request.operation === 'security.setPolicy'
                        ? '/internal/security-set-policy'
                        : '/internal/security-update-recovery';
      const response = await sessionStub(env).fetch(
        new Request(`https://internal.mezair${internal}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-mezair-account': auth.accountId,
            'x-mezair-enrollment': auth.enrollmentId,
            'x-mezair-enrollment-class': auth.enrollmentClass ?? 'device',
            ...(auth.environmentId === undefined
              ? {}
              : { 'x-mezair-environment-id': auth.environmentId }),
          },
          body: JSON.stringify(envelope.request.params ?? {}),
        }),
      );
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        const code =
          typeof payload === 'object' && payload !== null && 'error' in payload
            ? (
                payload as {
                  error?: {
                    code?: unknown;
                    details?: Record<string, unknown>;
                    retryable?: boolean;
                  };
                }
              ).error
            : undefined;
        return rpcErrorResponse(
          envelope.request.requestId,
          typeof code?.code === 'string' ? (code.code as ErrorCode) : 'unavailable',
          code?.details,
          code?.retryable,
        );
      }
      return rpcSuccessResponse(envelope.request.requestId, payload);
    }
    // MOB-01: a host presents a companion's device access token; the
    // session object's validate lookup returns its verified claims. The
    // caller is already authenticated — a failure here is about the
    // *presented* token, so it maps to unauthenticated, never a new grant.
    case 'session.attest': {
      if (!validateSessionAttestParams(envelope.request.params)) {
        return rpcErrorResponse(envelope.request.requestId, 'malformed-request');
      }
      const response = await sessionStub(env).fetch(
        new Request('https://internal.mezair/internal/validate', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ accessToken: envelope.request.params.accessToken }),
        }),
      );
      if (!response.ok) {
        return rpcErrorResponse(envelope.request.requestId, 'unauthenticated');
      }
      const claims = (await response.json().catch(() => null)) as unknown;
      if (typeof claims !== 'object' || claims === null || Array.isArray(claims)) {
        return rpcErrorResponse(envelope.request.requestId, 'unauthenticated');
      }
      const { accountId, enrollmentId } = claims as {
        accountId?: unknown;
        enrollmentId?: unknown;
      };
      if (accountId !== auth.accountId || typeof enrollmentId !== 'string') {
        return rpcErrorResponse(envelope.request.requestId, 'unauthenticated');
      }
      return rpcSuccessResponse(envelope.request.requestId, { accountId, enrollmentId });
    }
    // Hosted artifact sharing (share.*): metadata ops live on the session
    // object so a share id resolves globally; byte uploads ride
    // PUT /v1/shared/{shareId}. Error codes pass through verbatim —
    // quota-exceeded/conflict/forbidden are meaningful to the client.
    case 'share.audiences':
    case 'share.create':
    case 'share.finalize':
    case 'share.list':
    case 'share.revoke':
    case 'share.update': {
      const internal =
        envelope.request.operation === 'share.audiences'
          ? '/internal/share-audiences'
          : envelope.request.operation === 'share.create'
            ? '/internal/share-create'
            : envelope.request.operation === 'share.finalize'
              ? '/internal/share-finalize'
              : envelope.request.operation === 'share.list'
                ? '/internal/share-list'
                : envelope.request.operation === 'share.update'
                  ? '/internal/share-update'
                  : '/internal/share-revoke';
      const response = await sessionStub(env).fetch(
        new Request(`https://internal.mezair${internal}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-mezair-account': auth.accountId,
            'x-mezair-enrollment': auth.enrollmentId,
          },
          body: JSON.stringify(envelope.request.params ?? {}),
        }),
      );
      const payload = (await response.json().catch(() => null)) as {
        error?: { code?: string; details?: Record<string, unknown>; retryable?: boolean };
      } | null;
      if (!response.ok) {
        const code = payload?.error?.code;
        return rpcErrorResponse(
          envelope.request.requestId,
          typeof code === 'string' && code.length > 0 ? (code as ErrorCode) : 'unavailable',
          payload?.error?.details,
          payload?.error?.retryable,
        );
      }
      return rpcSuccessResponse(envelope.request.requestId, payload);
    }
    case 'device.advertise':
    case 'device.presence':
    case 'sync.push':
    case 'sync.pull':
    case 'sync.scan.begin':
    case 'sync.scan.page':
    case 'sync.scan.finish':
    case 'sync.snapshot.begin':
    case 'sync.snapshot.chunk.put':
    case 'sync.snapshot.verify':
    case 'sync.snapshot.commit':
    case 'sync.snapshot.get':
    case 'sync.snapshot.chunk.get':
    // MESH-01 worker lifecycle. device.policy.publish is the local opt-in
    // bootstrap; the account object enforces the fail-closed policy gate on
    // every worker.* operation. MESH-02 adds the durable job/attempt ops.
    case 'device.policy.publish':
    case 'worker.connect':
    case 'worker.describe':
    case 'worker.capabilities.publish':
    case 'worker.replica.publish':
    case 'job.create':
    case 'job.get':
    case 'job.list':
    case 'job.claim':
    case 'attempt.renew':
    case 'attempt.report':
    case 'job.cancel':
    // MESH-03 durable events, approvals, and artifact manifests.
      case 'event.pull':
      case 'event.append':
    case 'approval.get':
    case 'approval.decide':
    case 'artifact.reserve':
    case 'artifact.finalize':
    case 'artifact.get':
    case 'artifact.list':
    case 'artifact.delete':
    // ENV-01 cloud environment lifecycle + ENV-06 credential grants.
    case 'environment.report':
    case 'environment.get':
    case 'environment.list':
    case 'environment.limits':
    case 'environment.reap':
    case 'environment.bootstrap':
    case 'environment.suspend':
    case 'environment.resume':
    case 'credential.deliver':
    case 'credential.pull':
    // E2EE task-key delivery + rotation reports + dashboard grants —
    // opaque envelopes the account object indexes but never opens.
    case 'taskkey.deliver':
    case 'taskkey.pull':
    case 'keyring.report':
    case 'dashboard.requests':
    case 'dashboard.decide':
    case 'dashboard.publish':
    case 'dashboard.revoke':
    // Browser workspace commands use the same authenticated, account-scoped RPC path.
    case 'dashboard.command.claim':
    case 'dashboard.command.complete':
    // SESSION-03 session ownership handoff.
    case 'handoff.create':
    case 'handoff.get':
    case 'handoff.list':
    case 'handoff.advance':
    case 'handoff.cancel':
    // Data portability: paged export, staged import, op status.
    case 'data.export.begin':
    case 'data.export.page':
    case 'data.import.preview':
    case 'data.import.commit':
    case 'data.operationStatus': {
      // Construct the internal request here. Neither a client query parameter nor a
      // forwarded header can carry the trusted, operation-specific renewal check.
      return forwardToAccount(env, auth, {
        method: 'POST',
        path: auth.checkedRenewal ? '/v1/rpc?checked=' + auth.checkedRenewal : '/v1/rpc',
        headers: new Headers({ 'content-type': 'application/json' }),
        body: bodyText,
      });
    }
    default:
      return rpcErrorResponse(envelope.request.requestId, 'unsupported-operation');
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await handleRequest(request, env);
    } catch (error) {
      const limited = requestLimitResponse(error);
      if (limited) return limited;
      throw error;
    }
  },
  // BILL-06: hosted cron — reconciles stale billing accounts and emits
  // the aggregate sweep. No-op on self-host (HOSTED_DB unbound).
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      Promise.all([
        runHostedReconcile(env),
        runHostedOrganizationReconcile(env),
        machineEndpointStub(env).fetch('https://internal.mezair/internal/reconcile', { method: 'POST' }),
      ]).then(
        () => undefined,
      ),
    );
  },
} satisfies ExportedHandler<Env>;
