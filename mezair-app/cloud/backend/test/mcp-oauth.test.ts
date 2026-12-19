import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { randomChallenge } from '../src/device-security';
import { sha256Hex } from '../src/hash';
import worker, { type AccountCoordinator } from '../src/index';
import { authenticateMcp, handleMcpOAuth, mcpResource } from '../src/mcp/oauth';

const origin = 'https://mesh.example.test';
const resource = origin + '/v1/mesh/mcp';
const authorizeUrl = resource + '/oauth/authorize';
const tokenUrl = resource + '/oauth/token';
const resourceMetadata = origin + '/.well-known/oauth-protected-resource/v1/mesh/mcp';
const serverMetadata = origin + '/.well-known/oauth-authorization-server';
const clientId = 'test-connector';
const redirect = 'https://connector.example.test/callback?installation=pilot';
const scope = 'jobs:read';
// RFC 7636 Appendix B example.
const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const challenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const state = 'state" & <tag>';
const config: Env = {
  ...env,
  MEZAIR_MCP_OAUTH_ENABLED: 'true',
  MEZAIR_MCP_OAUTH_ORIGIN: origin,
  MEZAIR_MCP_OAUTH_CLIENT_ID: clientId,
  MEZAIR_MCP_OAUTH_REDIRECT_URI: redirect,
};

const db = env.HOSTED_DB!;

async function provision(createdAt = Date.now(), lifetime = 3_600_000) {
  const id = crypto.randomUUID();
  const billingId = 'billing-' + id;
  const accountId = 'sync-' + id;
  const workspaceId = 'workspace-' + id;
  const secret = randomChallenge();
  await db.batch([
    db.prepare(
      `INSERT INTO billing_accounts
         (id, workos_client_id, workos_user_id, sync_account_id, created_at, updated_at)
       VALUES (?, 'test', ?, ?, ?, ?)`,
    ).bind(billingId, id, accountId, createdAt, createdAt),
    db.prepare(
      `INSERT INTO mcp_oauth_grants (id, billing_account_id, sync_account_id, account_generation,
         workspace_id, client_id, redirect_uri, resource, scope, created_at, expires_at,
         setup_secret_hash, setup_expires_at)
       VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      id, billingId, accountId, workspaceId, clientId, redirect, resource, scope,
      createdAt, createdAt + lifetime, await sha256Hex(secret), createdAt + Math.min(900_000, lifetime),
    ),
  ]);
  return { id, billingId, accountId, workspaceId, secret };
}

function authParameters(overrides: Record<string, string> = {}) {
  return {
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirect,
    scope,
    resource,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    ...overrides,
  };
}

async function route(request: Request, bindings = config): Promise<Response> {
  const result = await handleMcpOAuth(request, bindings);
  if (!result) throw new Error('Expected an OAuth route');
  return result;
}

function form(url: string, params: Record<string, string>, headers: HeadersInit = {}) {
  return new Request(url, { method: 'POST', body: new URLSearchParams(params), headers });
}

function consent(secret: string, browserOrigin: string | null = origin, bindings = config) {
  const headers: HeadersInit = browserOrigin === null ? {} : { origin: browserOrigin };
  return route(form(authorizeUrl, authParameters({ setup_secret: secret }), headers), bindings);
}

async function authorize(secret: string) {
  const response = await consent(secret);
  expect(response.status).toBe(303);
  const callback = new URL(response.headers.get('location')!);
  expect(callback.origin + callback.pathname).toBe('https://connector.example.test/callback');
  expect(callback.searchParams.get('installation')).toBe('pilot');
  expect(callback.searchParams.get('state')).toBe(state);
  expect(callback.searchParams.get('iss')).toBe(origin);
  expect(callback.href.includes(secret)).toBe(false);
  return callback.searchParams.get('code')!;
}

function exchange(code: string, overrides: Record<string, string> = {}, bindings = config) {
  return route(form(tokenUrl, {
    grant_type: 'authorization_code',
    resource,
    client_id: clientId,
    redirect_uri: redirect,
    code,
    code_verifier: verifier,
    ...overrides,
  }), bindings);
}

function refresh(token: string, overrides: Record<string, string> = {}) {
  return route(form(tokenUrl, {
    grant_type: 'refresh_token', resource, client_id: clientId, refresh_token: token, ...overrides,
  }));
}

interface Tokens {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  scope: string;
  token_type: string;
}

async function tokens(response: Response): Promise<Tokens> {
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  const body = (await response.json()) as Tokens;
  expect(body.scope).toBe(scope);
  expect(body.token_type).toBe('Bearer');
  expect(body.expires_in > 0 && body.expires_in <= 300).toBe(true);
  return body;
}

function authenticate(bearer: string, url = resource, bindings = config) {
  return authenticateMcp(new Request(url, { headers: { authorization: 'Bearer ' + bearer } }), bindings);
}

function revoke(id: string) {
  return db.prepare('UPDATE mcp_oauth_grants SET revoked_at = ? WHERE id = ?').bind(Date.now(), id).run();
}

function withDeletionProbe(probe: (url: string) => Promise<Response>): Env {
  const sessions = {
    idFromName: (name: string) => name,
    get: () => ({ fetch: probe }),
  } as unknown as DurableObjectNamespace;
  return { ...config, SESSIONS: sessions };
}

describe('hosted MCP OAuth', () => {
  it('advertises only the canonical, opt-in public client flow', async () => {
    const disabled = { ...config, MEZAIR_MCP_OAUTH_ENABLED: undefined };
    expect(mcpResource(disabled)).toBeNull();
    expect((await route(new Request(resourceMetadata), disabled)).status).toBe(404);
    expect((await route(new Request(resourceMetadata.replace('mesh.', 'alias.')))).status).toBe(404);
    expect(mcpResource({ ...config, HOSTED_DB: undefined })).toBeNull();
    expect(mcpResource({ ...config, MEZAIR_MCP_OAUTH_ORIGIN: origin + '/alternate' })).toBeNull();
    expect(mcpResource({ ...config, MEZAIR_MCP_OAUTH_REDIRECT_URI: redirect.replace('https:', 'http:') })).toBeNull();
    expect(mcpResource(config)?.href).toBe(resource);
    expect(await handleMcpOAuth(new Request(resource), config)).toBeNull();
    expect(await (await route(new Request(resourceMetadata))).json()).toEqual({
      resource, authorization_servers: [origin], scopes_supported: [scope], bearer_methods_supported: ['header'],
    });
    expect(await (await route(new Request(serverMetadata))).json()).toMatchObject({
      issuer: origin, authorization_endpoint: authorizeUrl, token_endpoint: tokenUrl,
      token_endpoint_auth_methods_supported: ['none'], code_challenge_methods_supported: ['S256'],
    });
  });

  it('renders consent without credentials and rejects cross-site or query-string setup', async () => {
    const grant = await provision();
    const query = new URLSearchParams(authParameters()).toString();
    const page = await route(new Request(authorizeUrl + '?' + query));
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(page.headers.get('referrer-policy')).toBe('no-referrer');
    const html = await page.text();
    expect(html).toContain('state&quot; &amp; &lt;tag&gt;');
    expect(html).toContain('type="password"');
    expect(html).not.toContain(grant.secret);
    for (const badOrigin of ['https://other.example.test', 'null', null]) {
      const response = await consent(grant.secret, badOrigin);
      expect(response.status).toBe(403);
      expect(await response.text()).not.toContain(grant.secret);
    }
    const leaked = await route(new Request(authorizeUrl + '?' + query + '&setup_secret=' + grant.secret));
    expect(leaked.status).toBe(400);
    expect(await leaked.text()).not.toContain(grant.secret);
    await authorize(grant.secret);
  });

  it('rejects unauthorized parameters before consuming setup credentials', async () => {
    const { secret } = await provision();
    const invalidParameters: Record<string, string>[] = [
      { client_id: 'another-client' },
      { redirect_uri: redirect + '&extra=1' },
      { resource: resource + '/' },
      { scope: 'jobs:read jobs:write' },
      { code_challenge_method: 'plain' },
      { response_type: 'token' },
      { workspace_id: 'another-workspace' },
    ];
    for (const overrides of invalidParameters) {
      const response = await route(form(
        authorizeUrl, authParameters({ setup_secret: secret, ...overrides }), { origin },
      ));
      expect(response.status).toBe(400);
      expect(response.headers.get('location')).toBeNull();
    }
    const duplicate = new URLSearchParams(authParameters());
    duplicate.append('resource', resource);
    expect((await route(new Request(authorizeUrl + '?' + duplicate))).status).toBe(400);
    expect((await route(form(tokenUrl, { padding: 'x'.repeat(9000) }))).status).toBe(400);
    await authorize(secret);
  });

  it('uses each setup secret and code only once, including concurrent exchange', async () => {
    const grant = await provision();
    const attempts = await Promise.all([consent(grant.secret), consent(grant.secret)]);
    expect(attempts.map((response) => response.status).sort()).toEqual([303, 403]);
    const success = attempts.find((response) => response.status === 303)!;
    const code = new URL(success.headers.get('location')!).searchParams.get('code')!;
    const invalidParameters: Record<string, string>[] = [
      { client_id: 'other' },
      { code_verifier: 'x'.repeat(43) },
      { redirect_uri: redirect + '&extra=1' },
      { resource: resource + '/other' },
      { scope: 'jobs:write' },
    ];
    for (const overrides of invalidParameters) {
      expect((await exchange(code, overrides)).status).toBe(400);
    }
    const redemptions = await Promise.all([exchange(code), exchange(code)]);
    expect(redemptions.map((response) => response.status).sort()).toEqual([200, 400]);
    const issued = await tokens(redemptions.find((response) => response.ok)!);
    expect(await authenticate(issued.access_token)).toEqual({
      accountId: grant.accountId, workspaceId: grant.workspaceId,
    });
    expect(await authenticate(issued.access_token, resource + '/other')).toBeNull();
    expect(await authenticate(issued.access_token, resource.replace('mesh.', 'alias.'))).toBeNull();
    expect(await authenticate(issued.access_token, resource + '?workspace=other')).toBeNull();
    expect(await authenticate(issued.refresh_token)).toBeNull();
    expect(await authenticate(code)).toBeNull();
    expect(await authenticate('spike:' + grant.accountId)).toBeNull();
    const persisted = await db.prepare('SELECT * FROM mcp_oauth_grants WHERE id = ?').bind(grant.id).first();
    expect(persisted).toMatchObject({
      setup_secret_hash: await sha256Hex(grant.secret),
      code_hash: null,
      access_token_hash: await sha256Hex(issued.access_token),
      refresh_token_hash: await sha256Hex(issued.refresh_token),
    });
  });

  it('rotates refresh credentials and revokes the family on replay', async () => {
    const grant = await provision();
    const issued = await tokens(await exchange(await authorize(grant.secret)));
    expect((await refresh(issued.refresh_token, { resource: origin })).status).toBe(400);
    expect((await refresh(issued.refresh_token, { scope: 'jobs:write' })).status).toBe(400);
    expect((await refresh(issued.refresh_token, { client_id: 'other' })).status).toBe(400);
    const rotated = await tokens(await refresh(issued.refresh_token));
    expect(await authenticate(issued.access_token)).toBeNull();
    const latest = await tokens(await refresh(rotated.refresh_token));
    expect(await authenticate(latest.access_token)).toEqual({
      accountId: grant.accountId, workspaceId: grant.workspaceId,
    });
    expect((await refresh(issued.refresh_token)).status).toBe(400);
    expect(await authenticate(latest.access_token)).toBeNull();
    expect((await refresh(latest.refresh_token)).status).toBe(400);
  });

  it('denies expired setup, code, access and grant credentials', async () => {
    const staleSetup = await provision(Date.now() - 1_000_000);
    expect((await consent(staleSetup.secret)).status).toBe(403);
    const { id, secret } = await provision();
    const code = await authorize(secret);
    await db.prepare('UPDATE mcp_oauth_grants SET code_expires_at = 0 WHERE id = ?').bind(id).run();
    expect((await exchange(code)).status).toBe(400);

    const live = await provision(Date.now() - 5_000);
    const issued = await tokens(await exchange(await authorize(live.secret)));
    await db.prepare('UPDATE mcp_oauth_grants SET access_expires_at = 0 WHERE id = ?').bind(live.id).run();
    expect(await authenticate(issued.access_token)).toBeNull();
    const rotated = await tokens(await refresh(issued.refresh_token));
    await db.prepare(
      `UPDATE mcp_oauth_grants SET expires_at = ?, setup_expires_at = ? WHERE id = ?`,
    ).bind(Date.now() - 100, Date.now() - 100, live.id).run();
    expect(await authenticate(rotated.access_token)).toBeNull();
    expect((await refresh(rotated.refresh_token)).status).toBe(400);
  });

  it('denies revoked grants and inactive or replaced hosted accounts', async () => {
    const revoked = await provision();
    const code = await authorize(revoked.secret);
    await revoke(revoked.id);
    expect((await exchange(code)).status).toBe(400);
    expect((await consent(revoked.secret)).status).toBe(403);

    const linked = await provision();
    const issued = await tokens(await exchange(await authorize(linked.secret)));
    await db.prepare("UPDATE billing_accounts SET lifecycle = 'deleting' WHERE id = ?").bind(linked.billingId).run();
    expect(await authenticate(issued.access_token)).toBeNull();
    expect((await refresh(issued.refresh_token)).status).toBe(400);

    const relinked = await provision();
    const old = await tokens(await exchange(await authorize(relinked.secret)));
    await db.prepare('UPDATE billing_accounts SET generation = 2, sync_account_id = ? WHERE id = ?')
      .bind(relinked.accountId + '~2', relinked.billingId).run();
    expect(await authenticate(old.access_token)).toBeNull();
    expect((await refresh(old.refresh_token)).status).toBe(400);
  });

  it('checks the account tombstone and fences revocation during authentication', async () => {
    const grant = await provision();
    const code = await authorize(grant.secret);
    const tombstone = withDeletionProbe(async (url) => {
      expect(new URL(url).searchParams.get('accountId')).toBe(grant.accountId);
      return Response.json({ tombstoned: true });
    });
    expect((await exchange(code, {}, tombstone)).status).toBe(400);
    const issued = await tokens(await exchange(code));
    expect(await authenticate(issued.access_token, resource, tombstone)).toBeNull();
    const revokedDuringProbe = withDeletionProbe(async () => {
      await revoke(grant.id);
      return Response.json({ tombstoned: false });
    });
    expect(await authenticate(issued.access_token, resource, revokedDuringProbe)).toBeNull();
    expect((await refresh(issued.refresh_token)).status).toBe(400);
  });
});

describe('read-only Mesh MCP endpoint', () => {
  it('authenticates requests and exposes only status for the granted workspace', async () => {
    const grant = await provision();
    const { access_token } = await tokens(await exchange(await authorize(grant.secret)));
    const account = env.ACCOUNT.get(env.ACCOUNT.idFromName(grant.accountId));
    const timestamp = Date.now();
    await runInDurableObject(account, (_instance: AccountCoordinator, state) => {
      for (const [id, workspaceId, jobState, attempt] of [
        ['approval', grant.workspaceId, 'awaiting-approval', null],
        ['stopping', grant.workspaceId, 'cancel-requested', 'expired-attempt'],
        ['cancelled', grant.workspaceId, 'cancelled', null],
        ['other', 'different-workspace', 'queued', null],
        ['unscoped', null, 'queued', null],
      ] as const) {
        state.storage.sql.exec(
          `INSERT INTO jobs(job_id, account_id, source_enrollment_id, request_id, payload_hash,
            kind, requested_target, input_manifest, state, queue_deadline, retry_policy,
            active_attempt_id, created_at, updated_at)
            VALUES (?, ?, 'source', ?, 'hash', 'code-task', '{}', ?, ?, 1, 'never', ?, ?, ?)`,
          id, grant.accountId, id, JSON.stringify({
            inputs: workspaceId === null ? {} : { workspaceId },
            model: 'private-manifest-content',
          }), jobState, attempt, timestamp, timestamp,
        );
      }
      state.storage.sql.exec(
        `INSERT INTO attempts(attempt_id, job_id, worker_enrollment_id, worker_incarnation,
          fence, state, lease_expires_at, created_at, updated_at)
          VALUES ('expired-attempt', 'stopping', 'worker', 'incarnation', 1, 'stopping', ?, ?, ?)`,
        timestamp - 1_000, timestamp, timestamp,
      );
    });

    const request = (method: string, params: object = {}, bearer = access_token, site = origin) =>
      worker.fetch(new Request(resource, {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + bearer,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          origin: site,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 42, method, params }),
      }), config);
    expect(await (await request('initialize', { protocolVersion: '2025-11-25' })).json())
      .toMatchObject({ result: { protocolVersion: '2025-11-25', capabilities: { tools: {} } } });
    const discovery = await (await request('tools/list')).json<{ result: { tools: { name: string }[] } }>();
    expect(discovery.result.tools.map((tool) => tool.name)).toEqual(['job.list', 'job.get']);

    const call = (name: string, args?: object) => request('tools/call', { name, arguments: args });
    const approval = await (await call('job.get', { jobId: 'approval' }))
      .json<{ result: { content: { text: string }[] } }>();
    expect(JSON.parse(approval.result.content[0].text)).toEqual({ job: {
      jobId: 'approval',
      state: 'awaiting-approval',
      updatedAt: new Date(timestamp).toISOString(),
      needsAttention: true,
      workerContactLost: false,
    } });
    const list = await (await call('job.list')).json<{ result: { content: { text: string }[] } }>();
    const jobs = JSON.parse(list.result.content[0].text).jobs;
    expect(jobs.map((job: { jobId: string }) => job.jobId)).toEqual(['approval', 'cancelled', 'stopping']);
    expect(jobs[1]).toMatchObject({ state: 'cancelled', needsAttention: false, workerContactLost: false });
    expect(jobs[2]).toMatchObject({ state: 'cancel-requested', needsAttention: true, workerContactLost: true });
    for (const jobId of ['other', 'unscoped', 'missing']) {
      expect(await (await call('job.get', { jobId })).json()).toMatchObject({ result: { isError: true } });
    }
    expect(await (await call('job.cancel', { jobId: 'approval' })).json())
      .toMatchObject({ error: { code: -32602 } });
    expect(await (await call('job.list', { workspaceId: 'different-workspace' })).json())
      .toMatchObject({ error: { code: -32602 } });
    expect((await request('tools/list', {}, access_token, 'https://other.example.test')).status).toBe(403);
    const unauthenticated = await request('tools/list', {}, 'device-credential');
    expect(unauthenticated.status).toBe(401);
    expect(unauthenticated.headers.get('www-authenticate')).toContain(resourceMetadata);
    expect(await (await worker.fetch(new Request(resourceMetadata), config)).json())
      .toMatchObject({ resource });

    await runInDurableObject(account, (_instance: AccountCoordinator, state) => {
      expect(state.storage.sql.exec('SELECT state FROM jobs WHERE job_id = ?', 'other').one())
        .toEqual({ state: 'queued' });
    });
    await revoke(grant.id);
    expect((await request('tools/list')).status).toBe(401);
  });
});
