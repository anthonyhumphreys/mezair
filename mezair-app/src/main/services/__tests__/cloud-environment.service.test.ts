import { customerWorkerReceipt, verifyCustomerWorker } from '../cloud-worker-access.service.js';
import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SCHEMA_SQL } from '../../db/schema';

const db = new Database(':memory:');
db.exec(SCHEMA_SQL);
vi.mock('../../db/database.js', () => ({ getDb: () => db }));
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`enc:${value}`, 'utf-8'),
    decryptString: (encrypted: Buffer) => {
      const text = encrypted.toString('utf-8');
      if (!text.startsWith('enc:')) throw new Error('Error while decrypting the ciphertext.');
      return text.slice('enc:'.length);
    },
  },
}));

const backendRpc = vi.hoisted(() => vi.fn());
vi.mock('../sync-backend-client.service.js', () => ({
  rpc: backendRpc,
}));

const sdkSend = vi.hoisted(() => vi.fn());
const sdkCommands = vi.hoisted(() => [] as Array<{ kind: string; input: Record<string, unknown> }>);
vi.mock('@aws-sdk/client-lambda-microvms', () => {
  class Command {
    readonly kind: string;
    readonly input: Record<string, unknown>;
    constructor(kind: string, input: Record<string, unknown>) {
      this.kind = kind;
      this.input = input;
      sdkCommands.push({ kind, input });
    }
  }
  return {
    LambdaMicrovmsClient: class {
      send(command: Command) {
        return sdkSend(command);
      }
    },
    RunMicrovmCommand: class extends Command {
      constructor(input: Record<string, unknown>) {
        super('run', input);
      }
    },
    GetMicrovmCommand: class extends Command {
      constructor(input: Record<string, unknown>) {
        super('get', input);
      }
    },
    TerminateMicrovmCommand: class extends Command {
      constructor(input: Record<string, unknown>) {
        super('terminate', input);
      }
    },
  };
});

import {
  addProviderConnection,
  listLocalEnvironments,
  listProviderConnections,
  provisionCapabilities,
  provisionEnvironment,
  reapExpiredEnvironments,
  requestEnvironment,
  removeProviderConnection,
  terminateEnvironment,
  type ProvisionerScope,
} from '../cloud-environment.service';

const SCOPE: ProvisionerScope = {
  backendId: 'backend-1',
  accountId: 'account-1',
  enrollmentId: 'enr-prov',
  apiUrl: 'https://api.test',
  accessToken: 'tok',
};
const OTHER_SCOPE = { backendId: 'backend-2', accountId: 'account-2' };

function addAwsConnection(overrides: Record<string, unknown> = {}) {
  return addProviderConnection(SCOPE, {
    provider: 'aws-lambda-microvm',
    displayName: 'prod-aws',
    config: {
      region: 'eu-west-1',
      imageIdentifier: 'arn:aws:lambda:img/mezair-worker:1',
      ...overrides,
    },
    secret: JSON.stringify({ accessKeyId: 'AKIA…', secretAccessKey: 'sekret' }),
  });
}

const fetchMock = vi.hoisted(() => vi.fn());
vi.stubGlobal('fetch', fetchMock);

beforeEach(() => {
  vi.stubEnv('MEZAIR_CLOUD_AGENTS_ENABLED', 'true');
  db.exec('DELETE FROM cloud_provider_connections');
  db.exec('DELETE FROM cloud_environments');
  backendRpc.mockReset();
  sdkSend.mockReset();
  sdkCommands.length = 0;
  fetchMock.mockReset();
});

describe('provider connections', () => {
  it('stores config, encrypts the secret, and never exposes it in summaries', () => {
    const created = addAwsConnection();
    expect(created.id).toMatch(/^cpc_/);
    expect(created.provider).toBe('aws-lambda-microvm');
    expect(created.hasSecret).toBe(true);
    expect(created.config['imageIdentifier']).toBe('arn:aws:lambda:img/mezair-worker:1');
    expect(JSON.stringify(created)).not.toContain('sekret');
    // Provider metadata wraps the keychain ciphertext, not a bare plaintext column.
    const raw = db
      .prepare('SELECT secret_blob FROM cloud_provider_connections WHERE id = ?')
      .get(created.id) as { secret_blob: Buffer };
    expect(raw.secret_blob.toString('utf-8').startsWith('mezair-secret:v1:keychain:enc:')).toBe(
      true,
    );
  });

  it('rejects unknown provider config fields and partial AWS credentials', () => {
    expect(() =>
      addProviderConnection(SCOPE, {
        provider: 'aws-lambda-microvm',
        config: { imageIdentifier: 'img', clientSecret: 'must-not-be-config' },
      }),
    ).toThrow(/secret field/);
    expect(() =>
      addProviderConnection(SCOPE, {
        provider: 'aws-lambda-microvm',
        config: { imageIdentifier: 'img', unsupported: 'nope' },
      }),
    ).toThrow(/unknown .* config field/i);
    expect(() =>
      addProviderConnection(SCOPE, {
        provider: 'aws-lambda-microvm',
        config: { imageIdentifier: 'img' },
        secret: JSON.stringify({ accessKeyId: 'AKIA-only' }),
      }),
    ).toThrow(/must be supplied together/);
  });

  it('redacts credential-shaped fields from legacy nested config before returning it', () => {
    const created = addAwsConnection();
    db.prepare('UPDATE cloud_provider_connections SET config_json = ? WHERE id = ?').run(
      JSON.stringify({
        region: 'eu-west-1',
        nested: { clientSecret: 'legacy-leak', safe: 'visible' },
      }),
      created.id,
    );
    const listed = listProviderConnections(SCOPE);
    expect(JSON.stringify(listed)).not.toContain('legacy-leak');
    expect(listed[0]?.config['nested']).toEqual({ safe: 'visible' });
  });

  it('scopes connections to (backend, account) and advertises provision capabilities', () => {
    addAwsConnection();
    addProviderConnection(OTHER_SCOPE, {
      provider: 'vercel-sandbox',
      config: { url: 'https://sandbox.example.org' },
      secret: JSON.stringify({ provisionerKey: 'mezair-vp1-' + 'e'.repeat(64) }),
    });
    const list = listProviderConnections(SCOPE);
    expect(list).toHaveLength(1);
    expect(list[0]?.provider).toBe('aws-lambda-microvm');
    expect(provisionCapabilities(SCOPE)).toEqual(['provision:aws-lambda-microvm']);
    expect(listProviderConnections(OTHER_SCOPE)[0]?.provider).toBe('vercel-sandbox');
  });

  it('removes a connection within its scope only', () => {
    const created = addAwsConnection();
    expect(removeProviderConnection(OTHER_SCOPE, created.id)).toBe(false);
    expect(removeProviderConnection(SCOPE, created.id)).toBe(true);
    expect(listProviderConnections(SCOPE)).toHaveLength(0);
  });

  it('refuses to remove a connection while cleanup is unverified', () => {
    const created = addAwsConnection();
    db.prepare(
      `INSERT INTO cloud_environments (
         environment_id, backend_id, account_id, provider, state, handle_json,
         enrollment_id, job_id, connection_id, created_by, expires_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'env_unverified',
      SCOPE.backendId,
      SCOPE.accountId,
      'aws-lambda-microvm',
      'failed',
      JSON.stringify({ environmentId: 'env_unverified', providerRef: 'mvm-1' }),
      null,
      null,
      created.id,
      SCOPE.accountId,
      null,
      new Date().toISOString(),
      new Date().toISOString(),
    );
    expect(() => removeProviderConnection(SCOPE, created.id)).toThrow(/still needed/);
    expect(listProviderConnections(SCOPE)).toHaveLength(1);
  });
});

describe('provisionEnvironment', () => {
  const inputs = {
    environmentId: 'env_test1',
    provider: 'aws-lambda-microvm' as const,
    ttlSeconds: 1800,
  };

  it('maps inputs onto RunMicrovm and reports provisioning lifecycle', async () => {
    addAwsConnection();
    backendRpc.mockResolvedValue({ result: { environment: {} }, serverTime: '' });
    sdkSend.mockResolvedValue({
      microvmId: 'mvm-123',
      state: 'PENDING',
      startedAt: new Date('2026-01-01T00:00:00Z'),
    });

    const out = await provisionEnvironment(SCOPE, inputs, 'mezair-ec-AAAAA');
    expect(out['providerRef']).toBe('mvm-123');

    const run = sdkCommands.find((c) => c.kind === 'run');
    expect(run).toBeDefined();
    const input = run?.input as Record<string, unknown>;
    expect(input['imageIdentifier']).toBe('arn:aws:lambda:img/mezair-worker:1');
    expect(input['maximumDurationInSeconds']).toBe(1800);
    expect(input['clientToken']).toBe('mezair-env-env_test1');
    const hook = JSON.parse(input['runHookPayload'] as string) as Record<string, unknown>;
    expect(hook['enrollmentCode']).toBe('mezair-ec-AAAAA');
    expect(hook['backendUrl']).toBe('https://api.test');
    expect(hook['environmentId']).toBe('env_test1');

    const reports = backendRpc.mock.calls.map((call) => call[2] as Record<string, unknown>);
    expect(reports.map((r) => r['state'])).toEqual(['provisioning']);
    expect(JSON.stringify(reports)).not.toContain('mvm-123');
    const local = listLocalEnvironments(SCOPE);
    expect(local).toHaveLength(1);
    expect(local[0]?.handle?.['providerRef']).toBe('mvm-123');
    expect(local[0]?.state).toBe('provisioning');
  });

  it('prefers the job imageRef over the connection imageIdentifier', async () => {
    addAwsConnection();
    backendRpc.mockResolvedValue({ result: { environment: {} }, serverTime: '' });
    sdkSend.mockResolvedValue({ microvmId: 'mvm-9', state: 'PENDING' });
    await provisionEnvironment(SCOPE, { ...inputs, imageRef: 'img-override' }, 'mezair-ec-BBBBB');
    const run = sdkCommands.find((c) => c.kind === 'run');
    expect((run?.input as Record<string, unknown>)['imageIdentifier']).toBe('img-override');
  });

  it('rejects a cross-scope environment id before calling the provider', async () => {
    const otherScope: ProvisionerScope = {
      ...SCOPE,
      backendId: 'backend-2',
      accountId: 'account-2',
      enrollmentId: 'enr-other',
    };
    addAwsConnection();
    addProviderConnection(otherScope, {
      provider: 'aws-lambda-microvm',
      config: { imageIdentifier: 'arn:aws:lambda:img/other:1' },
      secret: JSON.stringify({ accessKeyId: 'AKIA-other', secretAccessKey: 'secret-other' }),
    });
    backendRpc.mockResolvedValue({ result: { environment: {} }, serverTime: '' });
    sdkSend.mockResolvedValue({ microvmId: 'mvm-original', state: 'PENDING' });
    await provisionEnvironment(
      SCOPE,
      { environmentId: 'env_cross_scope', provider: 'aws-lambda-microvm', ttlSeconds: 1800 },
      'mezair-ec-ORIGINAL',
    );
    const original = listLocalEnvironments(SCOPE)[0];
    sdkCommands.length = 0;

    await expect(
      provisionEnvironment(
        otherScope,
        { environmentId: 'env_cross_scope', provider: 'aws-lambda-microvm', ttlSeconds: 1800 },
        'mezair-ec-OTHER',
      ),
    ).rejects.toThrow(/another sync scope/);
    expect(sdkCommands).toHaveLength(0);
    expect(listLocalEnvironments(SCOPE)[0]).toMatchObject({
      environmentId: 'env_cross_scope',
      handle: original?.handle,
      connectionId: original?.connectionId,
    });
  });

  it('uses the backend discovery URL in worker bootstrap, not the RPC API path', async () => {
    addAwsConnection();
    backendRpc.mockResolvedValue({ result: { environment: {} }, serverTime: '' });
    sdkSend.mockResolvedValue({ microvmId: 'mvm-base', state: 'PENDING' });
    await provisionEnvironment(
      { ...SCOPE, backendUrl: 'https://sync.example.test/' },
      inputs,
      'mezair-ec-BASEURL',
    );
    const run = sdkCommands.find((c) => c.kind === 'run');
    const hook = JSON.parse(
      (run?.input as Record<string, unknown>)['runHookPayload'] as string,
    ) as Record<string, unknown>;
    expect(hook['backendUrl']).toBe('https://sync.example.test/');
  });

  it('marks the environment failed when provider.create rejects', async () => {
    addAwsConnection();
    backendRpc.mockResolvedValue({ result: { environment: {} }, serverTime: '' });
    sdkSend.mockRejectedValue(new Error('access denied'));
    await expect(provisionEnvironment(SCOPE, inputs, 'mezair-ec-CCCCC')).rejects.toThrow(
      'access denied',
    );
    expect(listLocalEnvironments(SCOPE)[0]?.state).toBe('failed');
    const reports = backendRpc.mock.calls.map((call) => call[2] as Record<string, unknown>);
    expect(reports.map((r) => r['state'])).toContain('failed');
    expect(JSON.stringify(reports)).not.toContain('access denied');
  });

  it('rejects mezair-managed: no device-side provider exists', async () => {
    await expect(
      provisionEnvironment(
        SCOPE,
        { environmentId: 'env_m', provider: 'mezair-managed', ttlSeconds: 60 },
        'mezair-ec-DDDDD',
      ),
    ).rejects.toThrow('mezair-managed');
    expect(backendRpc).not.toHaveBeenCalled();
  });
});

describe('requestEnvironment', () => {
  const managedInput = {
    environmentId: 'remote-9e96ee56-95d8-4bdf-8882-1109a1abde33',
    hostedRemoteChat: true,
    cloudAgentRoute: 'codex-account' as const,
    provider: 'mezair-managed' as const,
    ttlSeconds: 1800,
  };

  it('rejects Mezair-managed provisioning while Cloud Agents are disabled', async () => {
    vi.stubEnv('MEZAIR_CLOUD_AGENTS_ENABLED', 'false');
    const mint = vi.fn();

    await expect(
      requestEnvironment(SCOPE, managedInput, { mintEnvironmentCode: mint }),
    ).rejects.toThrow('Mezair Cloud Agents are unavailable.');
    expect(mint).not.toHaveBeenCalled();
    expect(backendRpc).not.toHaveBeenCalled();
  });

  it('keeps customer-owned environment requests available while Cloud Agents are disabled', async () => {
    vi.stubEnv('MEZAIR_CLOUD_AGENTS_ENABLED', 'false');
    backendRpc.mockResolvedValue({ result: { job: { id: 'byo-job' } }, serverTime: '' });

    await expect(
      requestEnvironment(SCOPE, {
        environmentId: 'env_byo',
        provider: 'aws-lambda-microvm',
        ttlSeconds: 1800,
        connectionId: 'customer-aws',
      }),
    ).resolves.toMatchObject({ environmentId: 'env_byo', job: { id: 'byo-job' } });
    expect(backendRpc.mock.calls.map((call) => call[1])).toEqual(['job.create']);
  });

  it('recovers an existing managed job before minting another bootstrap code', async () => {
    const mint = vi.fn().mockResolvedValue('mezair-ec-AAAAA-BBBBB-CCCCC-DDDDD');
    let createdJob: {
      id: string;
      requestId: string;
      payloadHash: string;
      sourceEnrollmentId: string;
    } | null = null;
    backendRpc.mockImplementation(
      async (_connection: unknown, operation: string, params: unknown) => {
        if (operation === 'job.list') return { result: { jobs: [] }, serverTime: '' };
        if (operation === 'environment.bootstrap') return { result: { ok: true }, serverTime: '' };
        if (operation === 'job.create') {
          const request = params as { requestId: string; payloadHash: string };
          createdJob = {
            id: 'job-existing',
            requestId: request.requestId,
            payloadHash: request.payloadHash,
            sourceEnrollmentId: SCOPE.enrollmentId,
          };
          return { result: { job: createdJob }, serverTime: '' };
        }
        throw new Error(`unexpected operation ${operation}`);
      },
    );

    await requestEnvironment(SCOPE, managedInput, { mintEnvironmentCode: mint });
    expect(mint).toHaveBeenCalledTimes(1);
    expect(createdJob).not.toBeNull();

    backendRpc.mockReset();
    backendRpc.mockResolvedValue({ result: { jobs: [createdJob] }, serverTime: '' });
    mint.mockClear();
    const replay = await requestEnvironment(SCOPE, managedInput, { mintEnvironmentCode: mint });
    expect(replay.job.id).toBe('job-existing');
    expect(mint).not.toHaveBeenCalled();
    expect(backendRpc.mock.calls.map((call) => call[1])).toEqual(['job.list']);
  });

  it('coalesces concurrent managed retries into one code issuance', async () => {
    const operations: string[] = [];
    backendRpc.mockImplementation(async (_connection: unknown, operation: string) => {
      operations.push(operation);
      if (operation === 'job.list') {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return { result: { jobs: [] }, serverTime: '' };
      }
      if (operation === 'environment.bootstrap') return { result: { ok: true }, serverTime: '' };
      return {
        result: {
          job: {
            id: 'job-new',
            requestId: 'env-env_flight',
            payloadHash: 'b'.repeat(64),
            kind: 'provision-environment',
            sourceEnrollmentId: SCOPE.enrollmentId,
            state: 'queued',
            inputManifest: {},
            requestedTarget: { kind: 'auto' },
          },
        },
        serverTime: '',
      };
    });
    const mint = vi.fn().mockResolvedValue('mezair-ec-FFFFF-GGGGG-HHHHH-IIIII');
    const input = { ...managedInput, environmentId: 'remote-8e96ee56-95d8-4bdf-8882-1109a1abde34' };
    const [first, second] = await Promise.all([
      requestEnvironment(SCOPE, input, { mintEnvironmentCode: mint }),
      requestEnvironment(SCOPE, input, { mintEnvironmentCode: mint }),
    ]);
    expect(first.job.id).toBe('job-new');
    expect(second.job.id).toBe('job-new');
    expect(mint).toHaveBeenCalledTimes(1);
    expect(operations).toEqual(['job.list', 'environment.bootstrap', 'job.create']);
  });

  it('rejects unreviewed managed worker and workflow requests before minting', async () => {
    for (const invalid of [
      { hostedRemoteChat: false },
      { cloudAgentRoute: undefined },
      { imageRef: 'other' },
    ])
      await expect(requestEnvironment(SCOPE, { ...managedInput, ...invalid })).rejects.toThrow(
        /interactive chat/,
      );
    expect(backendRpc).not.toHaveBeenCalled();
  });
});

describe('cloudflare-sandbox provider (ENV-04)', () => {
  const inputs = {
    environmentId: 'env_cf1',
    provider: 'cloudflare-sandbox' as const,
    ttlSeconds: 1800,
  };

  function addCfConnection() {
    return addProviderConnection(SCOPE, {
      provider: 'cloudflare-sandbox',
      config: { url: 'https://provisioner.example.workers.dev/' },
      secret: JSON.stringify({ token: 'prov-token' }),
    });
  }

  it('posts the bootstrap doc to the provisioner and stores the providerRef', async () => {
    addCfConnection();
    backendRpc.mockResolvedValue({ result: { environment: {} }, serverTime: '' });
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ providerRef: 'env_cf1' }), { status: 201 }),
    );

    const out = await provisionEnvironment(SCOPE, inputs, 'mezair-ec-FFFFF');
    expect(out['providerRef']).toBe('env_cf1');

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://provisioner.example.workers.dev/v1/environments');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['authorization']).toBe('Bearer prov-token');
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body['environmentId']).toBe('env_cf1');
    const bootstrap = body['bootstrap'] as Record<string, unknown>;
    expect(bootstrap['kind']).toBe('mezair.mesh-environment');
    expect(bootstrap['provider']).toBe('cloudflare-sandbox');
    expect(bootstrap['enrollmentCode']).toBe('mezair-ec-FFFFF');
    expect(bootstrap['backendUrl']).toBe('https://api.test');
  });

  it('fails the environment when the provisioner rejects', async () => {
    addCfConnection();
    backendRpc.mockResolvedValue({ result: { environment: {} }, serverTime: '' });
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: 'quota' }), { status: 429 }));
    await expect(provisionEnvironment(SCOPE, inputs, 'mezair-ec-GGGGG')).rejects.toThrow('429');
    expect(listLocalEnvironments(SCOPE)[0]?.state).toBe('failed');
  });

  it('terminates through the provisioner DELETE', async () => {
    addCfConnection();
    backendRpc.mockResolvedValue({ result: { environment: {} }, serverTime: '' });
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ providerRef: 'env_cf1' }), { status: 201 }),
    );
    await provisionEnvironment(SCOPE, inputs, 'mezair-ec-HHHHH');
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true })));

    const outcome = await terminateEnvironment(SCOPE, 'env_cf1');
    expect(outcome).toBe('requested');
    const [url, init] = fetchMock.mock.calls.find(
      (call) => (call[1] as RequestInit).method === 'DELETE',
    ) as [string, RequestInit];
    expect(url).toBe('https://provisioner.example.workers.dev/v1/environments/env_cf1');
    expect(init.method).toBe('DELETE');
    expect(listLocalEnvironments(SCOPE)[0]?.state).toBe('terminating');
  });
});

describe('vercel-sandbox provider (ENV-05)', () => {
  const inputs = {
    environmentId: 'env_VC1',
    provider: 'vercel-sandbox' as const,
    ttlSeconds: 3600,
  };

  const key = 'mezair-vp1-' + 'a'.repeat(64);
  const url = 'https://sandbox.example.org';
  function addVercelConnection(
    secret = { provisionerKey: key },
    config: Record<string, string> = { url },
  ) {
    return addProviderConnection(SCOPE, {
      provider: 'vercel-sandbox',
      config,
      secret: JSON.stringify(secret),
    });
  }
  it('only accepts a customer provisioner, never a Vercel token or image override', async () => {
    expect(() => addVercelConnection({ provisionerKey: 'unrelated-token' })).toThrow(/dedicated/);
    expect(() =>
      addProviderConnection(SCOPE, {
        provider: 'vercel-sandbox',
        config: { url },
        secret: JSON.stringify({ token: 'secret' }),
      }),
    ).toThrow();
    for (const bad of [
      'http://service.example',
      'https://api.vercel.com',
      'https://name:secret@worker.dev',
      'https://worker.dev/?key=foo',
    ])
      expect(() => addVercelConnection(undefined, { url: bad })).toThrow(/HTTPS origin/);
    expect(() => addVercelConnection(undefined, { url, image: 'untrusted' })).toThrow();
    addVercelConnection();
    await expect(
      provisionEnvironment(SCOPE, { ...inputs, imageRef: 'bad' }, 'mezair-ec-IIIII'),
    ).rejects.toThrow(/provisioner/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('uses the dedicated key only with the pinned origin, then verifies deletion', async () => {
    addVercelConnection();
    backendRpc.mockResolvedValue({ result: { environment: {} }, serverTime: '' });
    const providerRef = 'mezair-' + 'f'.repeat(32);
    fetchMock.mockResolvedValueOnce(Response.json({ providerRef }, { status: 201 }));
    const out = await provisionEnvironment(SCOPE, inputs, 'mezair-ec-IIIII');
    expect(out.providerRef).toBe(providerRef);
    const [origin, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(origin).toBe(url + '/v1/environments');
    expect(init).toMatchObject({
      method: 'POST',
      redirect: 'error',
      headers: { authorization: 'Bearer ' + key },
    });
    expect(JSON.parse(String(init.body)).bootstrap).toMatchObject({
      provider: 'vercel-sandbox',
      enrollmentCode: 'mezair-ec-IIIII',
    });
    expect(String(init.body)).not.toContain(key);
    expect(JSON.stringify(backendRpc.mock.calls)).not.toContain(key);
    fetchMock
      .mockResolvedValueOnce(Response.json({ ok: true }, { status: 202 }))
      .mockResolvedValueOnce(Response.json({ status: 'running' }));
    expect(await terminateEnvironment(SCOPE, inputs.environmentId)).toBe('requested');
    fetchMock
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(new Response('Page not found', { status: 404 }));
    expect(await terminateEnvironment(SCOPE, inputs.environmentId)).toBe('requested');
    fetchMock
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ status: 'terminated' }));
    expect(await terminateEnvironment(SCOPE, inputs.environmentId)).toBe('verified');
  });
  it('limits ephemeral access to the issuing desktop, its live provider receipt and matching enrollment', async () => {
    const scope = { ...SCOPE, datasetEpoch: '1' };
    const device = {
      ...inputs,
      enrollmentId: 'enr-worker',
      enrollmentClass: 'ephemeral' as const,
      self: false,
      revoked: false,
      credentialGeneration: 1,
      installationId: 'app',
      createdAt: new Date().toISOString(),
      issuedBySelf: true as const,
      enrollmentExpiresAt: new Date(Date.now() + 30_000).toISOString(),
    };
    expect(customerWorkerReceipt(scope, device)).toBe(false);
    addVercelConnection();
    backendRpc.mockResolvedValue({ result: { environment: {} }, serverTime: '' });
    fetchMock.mockResolvedValueOnce(
      Response.json({ providerRef: 'mezair-' + 'c'.repeat(32) }, { status: 201 }),
    );
    await provisionEnvironment(SCOPE, inputs, 'mezair-ec-IIIII');
    expect(customerWorkerReceipt(scope, device)).toBe(true);
    expect(customerWorkerReceipt({ ...scope, ...OTHER_SCOPE }, device)).toBe(false);
    for (const mismatch of [
      { issuedBySelf: undefined },
      { revoked: true },
      { provider: 'cloudflare-sandbox' },
      { enrollmentExpiresAt: 'invalid' },
      { environmentId: 'different' },
    ])
      expect(customerWorkerReceipt(scope, { ...device, ...mismatch })).toBe(false);
    const active = {
      ...inputs,
      enrollmentId: device.enrollmentId,
      state: 'enrolled',
      expiresAt: device.enrollmentExpiresAt,
    };
    for (const mismatch of [
      { state: 'terminating' },
      { enrollmentId: 'other' },
      { reapedAt: new Date().toISOString() },
    ]) {
      backendRpc.mockResolvedValueOnce({ result: { environment: { ...active, ...mismatch } } });
      expect(await verifyCustomerWorker(scope, device, SCOPE)).toBe(false);
    }
    backendRpc.mockResolvedValueOnce({ result: { environment: active } });
    expect(await verifyCustomerWorker(scope, device, SCOPE)).toBe(true);
    fetchMock
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ status: 'running' }));
    await terminateEnvironment(SCOPE, inputs.environmentId);
    expect(customerWorkerReceipt(scope, device)).toBe(false);
  });
  it('redacts provider errors', async () => {
    addVercelConnection();
    backendRpc.mockResolvedValue({ result: { environment: {} }, serverTime: '' });
    fetchMock.mockResolvedValue(Response.json({ error: 'private response' }, { status: 500 }));
    await expect(provisionEnvironment(SCOPE, inputs, 'mezair-ec-JJJJJ')).rejects.toThrow(/500/);
    expect(JSON.stringify(backendRpc.mock.calls)).not.toContain('private response');
  });
});

describe('terminate + reap', () => {
  async function provisioned(environmentId = 'env_term'): Promise<void> {
    addAwsConnection();
    backendRpc.mockResolvedValue({ result: { environment: {} }, serverTime: '' });
    sdkSend.mockResolvedValue({ microvmId: 'mvm-t', state: 'PENDING' });
    await provisionEnvironment(
      SCOPE,
      { environmentId, provider: 'aws-lambda-microvm', ttlSeconds: 3600 },
      'mezair-ec-EEEEE',
    );
  }

  it('keeps an accepted but unverified teardown in terminating until inspected gone', async () => {
    await provisioned();
    sdkSend.mockImplementation((command: { kind: string }) =>
      Promise.resolve(command.kind === 'get' ? { state: 'TERMINATING' } : {}),
    );
    const outcome = await terminateEnvironment(SCOPE, 'env_term');
    expect(outcome).toBe('requested');
    const terminate = sdkCommands.find((c) => c.kind === 'terminate');
    expect((terminate?.input as Record<string, unknown>)['microvmIdentifier']).toBe('mvm-t');
    expect(listLocalEnvironments(SCOPE)[0]?.state).toBe('terminating');
    const reports = backendRpc.mock.calls.map((call) => call[2] as Record<string, unknown>);
    expect(reports.map((r) => r['state'])).toContain('terminating');

    sdkSend.mockImplementation((command: { kind: string }) =>
      Promise.resolve(command.kind === 'get' ? { state: 'TERMINATED' } : {}),
    );
    expect(await terminateEnvironment(SCOPE, 'env_term')).toBe('verified');
    expect(listLocalEnvironments(SCOPE)[0]?.state).toBe('terminated');
  });

  it('coalesces deletion and retries a lost provider receipt without reopening the worker', async () => {
    await provisioned();
    sdkSend.mockImplementation((command: { kind: string }) =>
      Promise.resolve(command.kind === 'get' ? { state: 'TERMINATED' } : {}),
    );
    backendRpc.mockRejectedValueOnce(new Error('lost report'));
    const end = () => terminateEnvironment(SCOPE, 'env_term');
    expect(await Promise.all([end(), end()])).toEqual(['requested', 'requested']);
    expect(sdkCommands.filter((c) => c.kind === 'terminate')).toHaveLength(1);
    expect(listLocalEnvironments(SCOPE)[0]?.state).toBe('terminating');
    expect(await reapExpiredEnvironments(SCOPE)).toBe(1);
    expect(listLocalEnvironments(SCOPE)[0]?.state).toBe('terminated');
    backendRpc.mockClear();
    expect(await reapExpiredEnvironments(SCOPE)).toBe(0);
    expect(backendRpc).not.toHaveBeenCalled();
  });

  it('keeps a failed deletion eligible for the next sweep before its TTL', async () => {
    await provisioned();
    sdkSend.mockRejectedValueOnce(new Error('provider unavailable'));
    await expect(terminateEnvironment(SCOPE, 'env_term')).rejects.toThrow();
    expect(listLocalEnvironments(SCOPE)[0]?.state).toBe('terminating');
    sdkSend.mockImplementation((command: { kind: string }) =>
      Promise.resolve(command.kind === 'get' ? { state: 'TERMINATED' } : {}),
    );
    expect(await reapExpiredEnvironments(SCOPE)).toBe(1);
  });

  it('returns untracked for unknown environments', async () => {
    expect(await terminateEnvironment(SCOPE, 'env_nope')).toBe('untracked');
  });

  it('reaps locally-expired environments and honors backend reap intent', async () => {
    await provisioned('env_stale');
    // Age the row past its TTL.
    db.prepare(
      "UPDATE cloud_environments SET expires_at = '2000-01-01T00:00:00Z' WHERE environment_id = 'env_stale'",
    ).run();
    backendRpc.mockImplementation((_conn: unknown, op: string) => {
      if (op === 'environment.list') {
        return Promise.resolve({ result: { environments: [] }, serverTime: '' });
      }
      return Promise.resolve({ result: { environment: {} }, serverTime: '' });
    });
    sdkSend.mockImplementation((command: { kind: string }) =>
      Promise.resolve(command.kind === 'get' ? { state: 'TERMINATED' } : {}),
    );
    expect(await reapExpiredEnvironments(SCOPE)).toBe(1);
    expect(listLocalEnvironments(SCOPE)[0]?.state).toBe('terminated');
  });

  it('still reaps a failed environment when the provider handle remains', async () => {
    await provisioned('env_failed_handle');
    db.prepare(
      "UPDATE cloud_environments SET state = 'failed', expires_at = '2999-01-01T00:00:00Z' WHERE environment_id = 'env_failed_handle'",
    ).run();
    backendRpc.mockImplementation((_conn: unknown, op: string) => {
      if (op === 'environment.list') {
        return Promise.resolve({ result: { environments: [] }, serverTime: '' });
      }
      return Promise.resolve({ result: { environment: {} }, serverTime: '' });
    });
    sdkSend.mockImplementation((command: { kind: string }) =>
      Promise.resolve(command.kind === 'get' ? { state: 'TERMINATED' } : {}),
    );
    expect(await reapExpiredEnvironments(SCOPE)).toBe(1);
    expect(listLocalEnvironments(SCOPE)[0]?.state).toBe('terminated');
  });

  it('terminates locally-tracked envs the backend marked reap-requested', async () => {
    await provisioned('env_intent');
    backendRpc.mockImplementation((_conn: unknown, op: string) => {
      if (op === 'environment.list') {
        return Promise.resolve({
          result: {
            environments: [{ environmentId: 'env_intent', state: 'reap-requested' }],
          },
          serverTime: '',
        });
      }
      return Promise.resolve({ result: { environment: {} }, serverTime: '' });
    });
    sdkSend.mockImplementation((command: { kind: string }) =>
      Promise.resolve(command.kind === 'get' ? { state: 'TERMINATED' } : {}),
    );
    expect(await reapExpiredEnvironments(SCOPE)).toBe(1);
    expect(sdkCommands.some((c) => c.kind === 'terminate')).toBe(true);
  });
});
