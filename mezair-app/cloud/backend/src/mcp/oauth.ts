import { encodeBase64Url, randomChallenge } from '../device-security';
import { sha256Hex } from '../hash';
import { MCP_SCOPE, McpGrantStore, type McpRegistration } from './oauth-store';

export const MCP_RESOURCE_PATH = '/v1/mesh/mcp';
export const MCP_RESOURCE_METADATA = '/.well-known/oauth-protected-resource/v1/mesh/mcp';
const SERVER_METADATA = '/.well-known/oauth-authorization-server';
const AUTHORIZE = '/v1/mesh/mcp/oauth/authorize';
const TOKEN = '/v1/mesh/mcp/oauth/token';
const MAX_FORM_BYTES = 8192;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const CODE = /^mezair_mcp_c_[A-Za-z0-9_-]{43}$/;
const ACCESS = /^mezair_mcp_a_[A-Za-z0-9_-]{43}$/;
const REFRESH = /^mezair_mcp_r_[A-Za-z0-9_-]{43}$/;
const AUTH_PARAMS = ['response_type', 'client_id', 'redirect_uri', 'scope', 'resource',
  'code_challenge', 'code_challenge_method', 'state'];
const TOKEN_PARAMS = ['grant_type', 'client_id', 'resource', 'scope'];
const PRIVATE_HEADERS = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
};

interface Configuration extends McpRegistration {
  db: D1Database;
  origin: string;
}

function httpsUrl(value: string): URL | null {
  if (!value.startsWith('https://') || /[\s\\#]/u.test(value)) return null;
  try {
    const url = new URL(value);
    return url.username || url.password ? null : url;
  } catch {
    return null;
  }
}

function configuration(env: Env): Configuration | null {
  const { HOSTED_DB: db, MEZAIR_MCP_OAUTH_CLIENT_ID: clientId,
    MEZAIR_MCP_OAUTH_REDIRECT_URI: redirectUri } = env;
  if (env.MEZAIR_MCP_OAUTH_ENABLED !== 'true' || !db ||
      !clientId || !/^[\x21-\x7e]{1,256}$/.test(clientId) || !redirectUri) return null;
  const configuredOrigin = env.MEZAIR_MCP_OAUTH_ORIGIN ?? '';
  const origin = httpsUrl(configuredOrigin)?.origin;
  const callback = httpsUrl(redirectUri);
  if (!origin || (configuredOrigin !== origin && configuredOrigin !== origin + '/') ||
      !callback || ![callback.href, callback.origin].includes(redirectUri) ||
      ['code', 'state', 'iss', 'error', 'error_description', 'error_uri'].some(
        (name) => callback.searchParams.has(name),
      )) return null;
  return { db, origin, clientId, redirectUri, resource: new URL(MCP_RESOURCE_PATH, origin) };
}

export function mcpResource(env: Env): URL | null {
  return configuration(env)?.resource ?? null;
}

function json(body: object, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...PRIVATE_HEADERS, ...headers } });
}

function error(code: string, status = 400): Response {
  return json({ error: code }, status);
}

function validParameters(params: URLSearchParams, allowed: readonly string[]): boolean {
  return [...params.keys()].every((key) => allowed.includes(key) && params.getAll(key).length === 1);
}

async function readForm(request: Request): Promise<URLSearchParams | null> {
  const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/x-www-form-urlencoded' || !request.body ||
      Number(request.headers.get('content-length')) > MAX_FORM_BYTES) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let length = 0;
  let form = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return new URLSearchParams(form + decoder.decode());
    length += value.byteLength;
    if (length > MAX_FORM_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    form += decoder.decode(value, { stream: true });
  }
}

async function accountIsLive(env: Env, accountId: string): Promise<boolean> {
  const sessions = env.SESSIONS.get(env.SESSIONS.idFromName('sessions'));
  const url = new URL('https://internal.mezair/internal/deletion-state');
  url.searchParams.set('accountId', accountId);
  const response = await sessions.fetch(url.href);
  if (!response.ok) return false;
  const body = (await response.json()) as { tombstoned?: unknown } | null;
  return body?.tombstoned === false;
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function consentForm(params: URLSearchParams, callbackOrigin: string): Response {
  const fields = [...params].map(([name, value]) =>
    `<input type="hidden" name="${name}" value="${escapeAttribute(value)}">`,
  ).join('\n');
  return new Response(`<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Connect to Mezair Mesh</title>
<h1>Connect to Mezair Mesh</h1>
<p>Allow this connector to read job IDs, states, timestamps and whether human action is needed in the workspace selected by the Mezair operator.</p>
<form method="post" action="${AUTHORIZE}" autocomplete="off">
${fields}
<label>One-time setup secret <input name="setup_secret" type="password" required maxlength="43"></label>
<button type="submit">Allow read-only access</button>
</form></html>`, {
    headers: {
      ...PRIVATE_HEADERS,
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy':
        `default-src 'none'; form-action 'self' ${callbackOrigin}; frame-ancestors 'none'; base-uri 'none'`,
      'x-frame-options': 'DENY',
    },
  });
}

async function authorize(request: Request, url: URL, config: Configuration, env: Env) {
  const submitting = request.method === 'POST';
  // Browsers supply Origin on form POSTs. Missing, opaque and sibling origins
  // are rejected even when the request carries a valid setup secret.
  if (submitting && (url.search || request.headers.get('origin') !== config.origin)) {
    return error('invalid_request', 403);
  }
  const params = submitting ? await readForm(request) : url.searchParams;
  if (!params || !validParameters(params, submitting ? [...AUTH_PARAMS, 'setup_secret'] : AUTH_PARAMS)) {
    return error('invalid_request');
  }
  if (params.get('client_id') !== config.clientId || params.get('redirect_uri') !== config.redirectUri) {
    return error('invalid_request');
  }
  const state = params.get('state');
  if (state !== null && (state.length === 0 || state.length > 512 || /[^\x20-\x7e]/.test(state))) {
    return error('invalid_request');
  }
  const challenge = params.get('code_challenge');
  if (params.get('response_type') !== 'code') return error('unsupported_response_type');
  if (params.get('scope') !== MCP_SCOPE) return error('invalid_scope');
  if (params.get('resource') !== config.resource.href) return error('invalid_target');
  if (params.get('code_challenge_method') !== 'S256' || !challenge || !CHALLENGE.test(challenge)) {
    return error('invalid_request');
  }
  if (!submitting) return consentForm(params, new URL(config.redirectUri).origin);

  const secret = params.get('setup_secret');
  if (!secret || !CHALLENGE.test(secret)) return error('access_denied', 403);
  const setupHash = await sha256Hex(secret);
  const store = new McpGrantStore(config.db, config);
  const now = Date.now();
  const grant = await store.find('setup', now, setupHash, now);
  if (!grant || !(await accountIsLive(env, grant.accountId))) return error('access_denied', 403);

  const code = 'mezair_mcp_c_' + randomChallenge();
  const codeHash = await sha256Hex(code);
  if (!(await store.authorize(grant.id, setupHash, challenge, codeHash, Date.now()))) {
    return error('access_denied', 403);
  }
  const callback = new URL(config.redirectUri);
  callback.searchParams.set('code', code);
  callback.searchParams.set('iss', config.origin);
  if (state !== null) callback.searchParams.set('state', state);
  return new Response(null, {
    status: 303,
    headers: { ...PRIVATE_HEADERS, location: callback.href },
  });
}

async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return encodeBase64Url(new Uint8Array(digest));
}

async function token(request: Request, config: Configuration, env: Env) {
  if (request.headers.has('authorization')) return error('invalid_client');
  const params = await readForm(request);
  if (!params) return error('invalid_request');
  const type = params.get('grant_type');
  if (type !== 'authorization_code' && type !== 'refresh_token') {
    return error('unsupported_grant_type');
  }
  const allowed = type === 'authorization_code'
    ? [...TOKEN_PARAMS, 'redirect_uri', 'code', 'code_verifier']
    : [...TOKEN_PARAMS, 'refresh_token'];
  if (!validParameters(params, allowed)) return error('invalid_request');
  if (params.get('client_id') !== config.clientId) return error('invalid_client');
  if (params.get('resource') !== config.resource.href) return error('invalid_target');
  if (params.has('scope') && params.get('scope') !== MCP_SCOPE) return error('invalid_scope');

  const store = new McpGrantStore(config.db, config);
  const access = 'mezair_mcp_a_' + randomChallenge();
  const refresh = 'mezair_mcp_r_' + randomChallenge();
  const tokens = { access: await sha256Hex(access), refresh: await sha256Hex(refresh) };
  let expiresAt: number | null;
  if (type === 'authorization_code') {
    const code = params.get('code');
    const verifier = params.get('code_verifier');
    if (params.get('redirect_uri') !== config.redirectUri || !code || !CODE.test(code) ||
        !verifier || !VERIFIER.test(verifier)) return error('invalid_grant');
    const codeHash = await sha256Hex(code);
    const challenge = await pkceChallenge(verifier);
    const now = Date.now();
    const grant = await store.find('code', now, codeHash, challenge, now);
    if (!grant || !(await accountIsLive(env, grant.accountId))) return error('invalid_grant');
    expiresAt = await store.exchange(grant.id, codeHash, challenge, tokens, Date.now());
  } else {
    const presented = params.get('refresh_token');
    if (!presented || !REFRESH.test(presented)) return error('invalid_grant');
    const hash = await sha256Hex(presented);
    const grant = await store.find('refresh', Date.now(), hash, hash);
    if (!grant || !(await accountIsLive(env, grant.accountId))) return error('invalid_grant');
    expiresAt = await store.rotate(grant.id, hash, tokens, Date.now());
  }
  if (expiresAt === null) return error('invalid_grant');
  return json({
    access_token: access,
    token_type: 'Bearer',
    expires_in: Math.max(0, Math.floor((expiresAt - Date.now()) / 1000)),
    refresh_token: refresh,
    scope: MCP_SCOPE,
  }, 200, { pragma: 'no-cache' });
}

export async function handleMcpOAuth(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path !== MCP_RESOURCE_METADATA && path !== SERVER_METADATA && path !== AUTHORIZE && path !== TOKEN) {
    return null;
  }
  const config = configuration(env);
  if (!config || url.origin !== config.origin) return error('not_found', 404);
  const methods = path === AUTHORIZE ? ['GET', 'POST'] : [path === TOKEN ? 'POST' : 'GET'];
  if (!methods.includes(request.method)) {
    return json({ error: 'method_not_allowed' }, 405, { allow: methods.join(', ') });
  }
  if (url.search && (path !== AUTHORIZE || url.search.length > MAX_FORM_BYTES)) {
    return error('invalid_request');
  }

  try {
    switch (path) {
      case MCP_RESOURCE_METADATA:
        return json({
          resource: config.resource.href,
          authorization_servers: [config.origin],
          scopes_supported: [MCP_SCOPE],
          bearer_methods_supported: ['header'],
        });
      case SERVER_METADATA:
        return json({
          issuer: config.origin,
          authorization_endpoint: config.origin + AUTHORIZE,
          token_endpoint: config.origin + TOKEN,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          token_endpoint_auth_methods_supported: ['none'],
          code_challenge_methods_supported: ['S256'],
          scopes_supported: [MCP_SCOPE],
          authorization_response_iss_parameter_supported: true,
        });
      case AUTHORIZE:
        return await authorize(request, url, config, env);
      default:
        return await token(request, config, env);
    }
  } catch {
    return error('temporarily_unavailable', 503);
  }
}

export async function authenticateMcp(
  request: Request,
  env: Env,
): Promise<{ accountId: string; workspaceId: string } | null> {
  const config = configuration(env);
  if (!config || request.url !== config.resource.href) return null;
  const bearer = /^Bearer (\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!bearer || !ACCESS.test(bearer)) return null;
  try {
    const store = new McpGrantStore(config.db, config);
    const hash = await sha256Hex(bearer);
    const now = Date.now();
    const grant = await store.find('access', now, hash, now);
    if (!grant || !(await accountIsLive(env, grant.accountId))) return null;
    // Re-read in case the grant was revoked, expired or rotated during the DO call.
    const checkedAt = Date.now();
    const current = await store.find('access', checkedAt, hash, checkedAt);
    if (current?.id !== grant.id || current.accountId !== grant.accountId ||
        current.workspaceId !== grant.workspaceId) return null;
    return { accountId: current.accountId, workspaceId: current.workspaceId };
  } catch {
    return null;
  }
}
