import { ml_kem768_x25519 as xwing } from '@noble/post-quantum/hybrid.js';
import {
  meshMachineAdmissionProofKeyAssociatedData,
} from '../../contract/machine';
import { XWING_RECIPIENT_SEAL } from '../../contract/recipient-seal';
import { env, runInDurableObject, SELF } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { DeviceSession, EnrollmentCodeIssueResult } from '../../contract/auth';
import type { DevicePresenceResult } from '../../contract/companion';
import type { MeshMachineHostsResponse } from '../../contract/machine';
import { handleMachineApiRequest, listMachineHostsForAccount } from '../src/hosted/machine-api';
import {
  createProvider,
  machineEndpointStub,
  type MachineEndpointAllocationView,
} from '../src/hosted/machine-endpoints';
import type { MachineEndpointCoordinator } from '../src/hosted/machine-endpoints';
import { expectSuccess, postRpc, withSelfHostedBackend } from './helpers';

const ADMIN_TOKEN = 'test-admin-credential';
const generation = () => `listener-${crypto.randomUUID()}`;
const machineId = () => `machine-${crypto.randomUUID()}`;
const randomId = (prefix: string) => `${prefix}-${crypto.randomUUID()}`;

async function issueCode(accountId: string): Promise<EnrollmentCodeIssueResult> {
  env.ENROLLMENT_ADMIN_TOKEN = ADMIN_TOKEN;
  const response = await withSelfHostedBackend(() =>
    SELF.fetch('https://spike.test/v1/enrollment-codes', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${ADMIN_TOKEN}` },
      body: JSON.stringify({ accountId }),
    }),
  );
  expect(response.status).toBe(200);
  return (await response.json()) as EnrollmentCodeIssueResult;
}

async function enroll(accountId: string, displayName: string): Promise<DeviceSession> {
  const code = await issueCode(accountId);
  return enrollWithCode(code.code, displayName);
}

async function enrollWithCode(code: string, displayName: string): Promise<DeviceSession> {
  const response = await withSelfHostedBackend(() =>
    SELF.fetch('https://spike.test/v1/enroll', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        proof: { method: 'enrollment-code', code },
        installationId: randomId('install'),
        displayName,
      }),
    }),
  );
  expect(response.status).toBe(200);
  return (await response.json()) as DeviceSession;
}

async function pairEnrollment(source: DeviceSession, displayName: string): Promise<DeviceSession> {
  const response = await withSelfHostedBackend(() => SELF.fetch('https://spike.test/v1/enrollment-codes', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${source.accessToken}` },
    body: JSON.stringify({ accountId: '' }),
  }));
  expect(response.status).toBe(200);
  const code = (await response.json()) as EnrollmentCodeIssueResult;
  const paired = await enrollWithCode(code.code, displayName);
  expectSuccess(await postRpc(
    'security.approve',
    { enrollmentId: paired.enrollmentId, source: 'pairing' },
    `Bearer ${source.accessToken}`,
  ));
  return paired;
}

async function publicPost(path: string, authorization: string, body: unknown): Promise<Response> {
  const send = () => SELF.fetch(`https://spike.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization },
    body: JSON.stringify(body),
  });
  return path === '/v1/enrollment-codes' || path === '/v1/enroll'
    ? withSelfHostedBackend(send)
    : send();
}

function standardBase64(bytes: ArrayBuffer): string {
  let binary = '';
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function clientPublicKey(): string {
  return standardBase64(xwing.keygen().publicKey.buffer);
}

function hostAdvertisement(hostEnrollmentId: string, id: string, endpointGeneration: string) {
  return {
    endpoints: [{ kind: 'lan', host: '192.168.1.21', port: 47631 }],
    capabilities: ['observe', 'approve', 'steer'],
    machine: {
      hostEnrollmentId,
      machineId: id,
      endpointGeneration,
      protocolVersion: 2,
      capabilities: ['machine.session/2'],
      operations: ['read.snapshot', 'command.submit'],
    },
  };
}

function machineStub(name?: string) {
  return name === undefined
    ? machineEndpointStub(env)
    : env.MACHINE_ENDPOINTS.get(env.MACHINE_ENDPOINTS.idFromName(name));
}

async function machineRequest(path: string, body: unknown, stub = machineStub()): Promise<Response> {
  return stub.fetch(`https://internal.mezair${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  env.MEZAIR_MESH_MANAGED_ENDPOINTS = 'false';
  env.CLOUDFLARE_TUNNEL_ACCOUNT_ID = '';
  env.CLOUDFLARE_TUNNEL_ZONE_ID = '';
  env.CLOUDFLARE_TUNNEL_API_TOKEN = '';
  env.MACHINE_ENDPOINT_DOMAIN = '';
});

describe('managed machine endpoint broker', () => {
  it('checks only currently trusted devices of the same account in one bounded read', async () => {
    const accountId = randomId('batch');
    const first = await enroll(accountId, 'First');
    const second = await pairEnrollment(first, 'Second');
    const foreign = await enroll(randomId('foreign'), 'Foreign');
    const sessions = env.SESSIONS.get(env.SESSIONS.idFromName('sessions'));
    const read = (enrollmentIds: string[]) =>
      sessions.fetch('https://internal.mezair/internal/active-devices-for-account', {
        method: 'POST',
        body: JSON.stringify({ accountId, enrollmentIds }),
      });
    const eligible = async () => {
      const response = await read([
        first.enrollmentId,
        second.enrollmentId,
        foreign.enrollmentId,
        'absent',
      ]);
      expect(response.status).toBe(200);
      return ((await response.json()) as { active: string[] }).active.sort();
    };
    expect(await eligible()).toEqual([first.enrollmentId, second.enrollmentId].sort());
    for (const assignments of [
      "trust_state = 'pending'",
      "trust_state = 'trusted', enrollment_class = 'ephemeral'",
      "enrollment_class = 'device', enrollment_expires_at = 1",
      'enrollment_expires_at = NULL, revoked_at = 1',
    ]) {
      await runInDurableObject(sessions, (_instance, state) => {
        state.storage.sql.exec(
          `UPDATE device_sessions SET ${assignments} WHERE enrollment_id = ?`,
          second.enrollmentId,
        );
      });
      expect(await eligible()).toEqual([first.enrollmentId]);
    }
    expect((await read([])).status).toBe(400);
    expect((await read([''])).status).toBe(400);
    expect((await read(Array.from({ length: 51 }, (_, i) => String(i)))).status).toBe(400);
  });

  it('bounds host discovery by pages and only falls back on an older coordinator', async () => {
    const devices = Array.from({ length: 100 }, (_, i) => ({
      enrollmentId: 'host-' + i,
      lastSeenAt: new Date().toISOString(),
      ...hostAdvertisement('host-' + i, machineId(), generation()),
    }));
    let count = 10;
    let mode = 'healthy';
    let reads = 0;
    const namespace = (fetch: (url: string, init: RequestInit) => Promise<Response>) => ({
      idFromName: () => 'test',
      get: () => ({ fetch }),
    });
    const bindings = {
      ACCOUNT: namespace(async () =>
        Response.json({ result: { devices: devices.slice(0, count) } }),
      ),
      SESSIONS: namespace(async (url, init) => {
        ++reads;
        const body = JSON.parse(String(init.body));
        if (url.endsWith('/device-active-for-account'))
          return Response.json({ active: body.enrollmentId !== 'host-1' });
        if (mode === 'legacy') return new Response(null, { status: 404 });
        if (mode === 'busy') return new Response(null, { status: 503 });
        if (mode === 'malformed') return Response.json({ active: ['host-0', 'unrequested'] });
        return Response.json({
          active: body.enrollmentIds.filter((id: string) => id !== 'host-1'),
        });
      }),
    } as unknown as Env;
    const list = () => listMachineHostsForAccount(bindings, 'account', 'client');
    for (count of [0, 1, 10, 50, 51, 100]) {
      reads = 0;
      expect((await list())?.hosts.map((host) => host.enrollmentId)).toEqual(
        devices
          .slice(0, count)
          .map((device) => device.enrollmentId)
          .filter((id) => id !== 'host-1'),
      );
      expect(reads).toBe(Math.ceil(count / 50));
    }
    count = 3;
    mode = 'legacy';
    reads = 0;
    expect((await list())?.hosts.map((host) => host.enrollmentId)).toEqual(['host-0', 'host-2']);
    expect(reads).toBe(4);
    for (mode of ['busy', 'malformed']) {
      reads = 0;
      expect(await list()).toBeNull();
      expect(reads).toBe(1);
    }
  });

  it('omits unrelated advertisements on host-local reads and still hides duplicate machines', async () => {
    const host = await enroll(randomId('scope'), 'First');
    const other = await pairEnrollment(host, 'Second');
    for (const device of [host, other]) {
      expectSuccess(
        await postRpc(
          'device.advertise',
          hostAdvertisement(device.enrollmentId, machineId(), generation()),
          `Bearer ${device.accessToken}`,
        ),
      );
    }
    const presence = async (params: unknown) =>
      expectSuccess<DevicePresenceResult>(
        await postRpc('device.presence', params, `Bearer ${host.accessToken}`),
      );
    const full = await presence({});
    expect(full.devices).toHaveLength(2);
    const own = await presence({ selfOnly: true, enrollmentId: other.enrollmentId });
    expect(own.devices).toEqual(full.devices.filter((d) => d.self));
    expect(own.devices[0]?.machine).toBeDefined();
    const account = env.ACCOUNT.get(env.ACCOUNT.idFromName(host.accountId));
    await runInDurableObject(account, (_instance, state) => {
      state.storage.sql.exec(
        'UPDATE presence_advertisements SET machine = ? WHERE enrollment_id = ?',
        JSON.stringify(own.devices[0]!.machine),
        other.enrollmentId,
      );
    });
    expect((await presence({ selfOnly: true })).devices[0]?.machine).toBeUndefined();
  });

  it('skips unused broker calls while preserving trust checks and cleanup', async () => {
    const host = hostAdvertisement('host', machineId(), generation());
    const device = {
      enrollmentId: 'host',
      self: true,
      lastSeenAt: new Date().toISOString(),
      ...host,
    };
    const devices = [{ enrollmentId: 'client' }, { enrollmentId: 'phone' }, device];
    const trust = vi.fn(async () => Response.json({ active: true }));
    const endpointFetch = vi.fn(async () => Response.json({ allocations: [] }));
    const namespace = (fetch: () => Promise<Response>) => ({
      idFromName: () => 'test',
      get: () => ({ fetch }),
    });
    const bindings = {
      MEZAIR_MESH_MANAGED_ENDPOINTS: 'false',
      ACCOUNT: namespace(async () => Response.json({ result: { devices } })),
      SESSIONS: namespace(trust),
      MACHINE_ENDPOINTS: namespace(endpointFetch),
    } as unknown as Env;
    const result = await listMachineHostsForAccount(bindings, 'account', 'client');
    expect(result?.hosts).toMatchObject([{ enrollmentId: 'host', allocationState: 'disabled' }]);
    expect(endpointFetch).not.toHaveBeenCalled();
    expect(trust).toHaveBeenCalledTimes(1);
    bindings.MEZAIR_MESH_MANAGED_ENDPOINTS = 'true';
    expect((await listMachineHostsForAccount(bindings, 'account', 'client'))?.hosts)
      .toMatchObject([{ enrollmentId: 'host', allocationState: 'unallocated' }]);
    expect(endpointFetch).toHaveBeenCalledTimes(1);
    devices.pop();
    expect((await listMachineHostsForAccount(bindings, 'account', 'client'))?.hosts).toEqual([]);
    expect(endpointFetch).toHaveBeenCalledTimes(1);
    expect(trust).toHaveBeenCalledTimes(2);
    // An older Desktop can still ask for allocation even if the hint was false.
    devices.push(device);
    bindings.MEZAIR_MESH_MANAGED_ENDPOINTS = 'false';
    endpointFetch.mockClear();
    const endpoint = (action: string) => handleMachineApiRequest(
      new Request(`https://spike.test/v1/mesh/hosts/${host.machine.machineId}/endpoint`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action, endpointGeneration: host.machine.endpointGeneration,
          localOrigin: 'http://127.0.0.1:43127', requestId: randomId('request'),
        }),
      }), bindings, { accountId: 'account', enrollmentId: 'host', enrollmentClass: 'device' },
    );
    const denial = await endpoint('allocate');
    expect(denial.status).toBe(503);
    expect(await denial.json()).toEqual({ error: { code: 'managed-endpoints-disabled' } });
    expect(endpointFetch).not.toHaveBeenCalled();
    await endpoint('release');
    expect(endpointFetch).toHaveBeenCalledTimes(1);
  });

  it('preserves conservative network hints and omits loopback and unusable remote origins', async () => {
    const accountId = randomId('acct-routes');
    const source = await enroll(accountId, 'Mesh client');
    const host = await pairEnrollment(source, 'Mesh host');
    const advertisement = hostAdvertisement(host.enrollmentId, machineId(), generation());
    expectSuccess(await postRpc('device.advertise', {
      ...advertisement,
      endpoints: [
        { kind: 'lan', host: '192.168.1.21', port: 47631, meshNetworkKind: 'lan' },
        { kind: 'lan', host: '192.168.1.22', port: 47631 },
        { kind: 'lan', host: '10.1.2.3', port: 47631, meshNetworkKind: 'unknown' },
        { kind: 'tailscale', host: '100.64.1.1', port: 47631 },
        { kind: 'loopback', host: '127.0.0.1', port: 47631 },
        { kind: 'lan', host: '127.1', port: 47631, meshNetworkKind: 'lan' },
        { kind: 'lan', host: '8.8.8.8', port: 47631, meshNetworkKind: 'lan' },
        { kind: 'lan', host: '192.168.1.21', port: 47631, meshNetworkKind: 'lan' },
      ],
    }, `Bearer ${host.accessToken}`));
    const response = await SELF.fetch('https://spike.test/v1/mesh/hosts', {
      headers: { authorization: `Bearer ${source.accessToken}` },
    });
    expect(response.status).toBe(200);
    const result = await response.json() as MeshMachineHostsResponse;
    const routes = result.hosts.find((item) => item.enrollmentId === host.enrollmentId)?.routes;
    expect(routes).toHaveLength(4);
    expect(routes?.map(({ url, networkKind }) => ({ url, networkKind }))).toEqual([
      { url: 'http://10.1.2.3:47631', networkKind: undefined },
      { url: 'http://100.64.1.1:47631', networkKind: 'private-network' },
      { url: 'http://192.168.1.21:47631', networkKind: 'lan' },
      { url: 'http://192.168.1.22:47631', networkKind: undefined },
    ]);
  });

  it('keeps a configured provider available for cleanup when allocation is disabled', () => {
    env.MEZAIR_MESH_MANAGED_ENDPOINTS = 'false';
    env.CLOUDFLARE_TUNNEL_ACCOUNT_ID = 'test-cloudflare-account';
    env.CLOUDFLARE_TUNNEL_ZONE_ID = 'test-cloudflare-zone';
    env.CLOUDFLARE_TUNNEL_API_TOKEN = 'test-cloudflare-token-value';
    env.MACHINE_ENDPOINT_DOMAIN = 'mesh.example.test';

    expect(createProvider(env)).not.toBeNull();
  });

  it('discovers a host across enrollments and fences one-use admission to its current identity', async () => {
    const accountId = randomId('acct');
    const source = await enroll(accountId, 'Mesh client');
    const host = await pairEnrollment(source, 'Mesh host');
    const hostMachineId = machineId();
    const endpointGeneration = generation();
    const hostAuth = `Bearer ${host.accessToken}`;
    const sourceAuth = `Bearer ${source.accessToken}`;

    const advertised = expectSuccess(await postRpc('device.advertise',
      hostAdvertisement(host.enrollmentId, hostMachineId, endpointGeneration), hostAuth));
    expect(advertised).toMatchObject({ advertised: true, managedEndpointsEnabled: false });

    const discovery = await SELF.fetch('https://spike.test/v1/mesh/hosts', {
      headers: { authorization: sourceAuth },
    });
    expect(discovery.status).toBe(200);
    const hosts = (await discovery.json()) as MeshMachineHostsResponse;
    expect(hosts.hosts).toHaveLength(1);
    expect(hosts.hosts[0]).toMatchObject({ enrollmentId: host.enrollmentId, machineId: hostMachineId });
    expect(hosts.hosts[0]?.routes[0]).toMatchObject({ kind: 'private', machineId: hostMachineId, endpointGeneration });
    expect(JSON.stringify(hosts)).not.toMatch(/connectorToken|accessToken|test-cloudflare-token/);

    const arbitraryOrigin = await publicPost(`/v1/mesh/hosts/${hostMachineId}/endpoint`, hostAuth, {
      action: 'allocate',
      endpointGeneration,
      requestId: randomId('allocation-request'),
      localOrigin: 'https://attacker.example/redirect',
    });
    expect(arbitraryOrigin.status).toBe(400);
    const defaultOff = await publicPost(`/v1/mesh/hosts/${hostMachineId}/endpoint`, hostAuth, {
      action: 'allocate',
      endpointGeneration,
      requestId: randomId('allocation-request'),
      localOrigin: 'http://127.0.0.1:43127',
    });
    expect(defaultOff.status).toBe(503);

    const claimsInput = {
      kind: 'enrollment',
      endpointGeneration,
      clientPublicKey: clientPublicKey(),
      requestedCapabilities: ['machine.session/2'],
      operations: ['read.snapshot'],
      scopes: ['workspace:read'],
      bootstrapChallenge: randomId('challenge'),
      requestId: randomId('ticket-request'),
    };
    const issuedResponse = await publicPost(
      `/v1/mesh/hosts/${hostMachineId}/admission-tickets`,
      sourceAuth,
      claimsInput,
    );
    expect(issuedResponse.status, await issuedResponse.clone().text()).toBe(200);
    const issued = (await issuedResponse.json()) as {
      v: 1;
      ticket: string;
      claims: { accountId: string; hostMachineId: string; endpointGeneration: string; principal: { kind: string; sourceEnrollmentId?: string } };
      sealedProofKey: { enc: string; ephPub: string; nonce: string; ct: string };
    };
    expect(issued.claims).toMatchObject({
      accountId,
      hostMachineId,
      endpointGeneration,
      principal: { kind: 'enrollment', sourceEnrollmentId: source.enrollmentId },
    });
    expect(issued.sealedProofKey.enc).toBe(XWING_RECIPIENT_SEAL);
    expect(JSON.stringify(issued)).not.toContain(source.accessToken);

    const wrongHost = await publicPost(
      `/v1/mesh/hosts/${machineId()}/admission-tickets`,
      sourceAuth,
      claimsInput,
    );
    expect(wrongHost.status).toBe(404);
    const unrelatedAccount = await enroll(randomId('acct'), 'Unrelated client');
    const crossAccount = await publicPost(
      `/v1/mesh/hosts/${hostMachineId}/admission-tickets`,
      `Bearer ${unrelatedAccount.accessToken}`,
      claimsInput,
    );
    expect(crossAccount.status).toBe(404);

    const consume = () => publicPost('/v1/mesh/admission-tickets/consume', hostAuth, { ticket: issued.ticket });
    const results = await Promise.all([consume(), consume()]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    const accepted = results.find((result) => result.status === 200);
    const consumed = (await accepted?.json()) as { claims: unknown; proofKey: string };
    expect(consumed.proofKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(consumed.claims).toEqual(issued.claims);
  });

  it('issues an X-Wing admission seal bound to the enrolled client key', async () => {
    const accountId = randomId('acct');
    const source = await enroll(accountId, 'Hybrid client');
    const host = await pairEnrollment(source, 'Hybrid host');
    const id = machineId();
    const endpointGeneration = generation();
    const hostAuth = `Bearer ${host.accessToken}`;
    const sourceAuth = `Bearer ${source.accessToken}`;
    const advertisement = hostAdvertisement(host.enrollmentId, id, endpointGeneration);
    expectSuccess(await postRpc('device.advertise', advertisement, hostAuth));

    const client = xwing.keygen();
    const issue = {
      kind: 'enrollment',
      endpointGeneration,
      clientPublicKey: standardBase64(client.publicKey.buffer),
      requestedCapabilities: ['machine.session/2'],
      operations: ['read.snapshot'],
      scopes: [],
      bootstrapChallenge: randomId('challenge'),
      requestId: randomId('ticket-request'),
    };
    const url = `/v1/mesh/hosts/${id}/admission-tickets`;
    const mismatch = await publicPost(url, sourceAuth, {
      ...issue,
      clientPublicKey: standardBase64(new Uint8Array(32).buffer),
    });
    expect(mismatch.status).toBe(400);
    const response = await publicPost(url, sourceAuth, issue);
    expect(response.status, await response.clone().text()).toBe(200);
    const { ticket, claims, sealedProofKey } =
      (await response.json()) as import('../../contract/machine').MeshMachineAdmissionIssueResponse;
    expect(sealedProofKey?.enc).toBe(XWING_RECIPIENT_SEAL);
    function decode(value: string) {
      return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
    }
    const encapsulation = decode(sealedProofKey!.ephPub);
    expect(encapsulation).toHaveLength(1120);
    const shared = xwing.decapsulate(encapsulation, client.secretKey);
    const salt = new Uint8Array([...encapsulation, ...client.publicKey]);
    const key = await crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt,
        info: new TextEncoder().encode('mezair/recipient-seal/xwing/v2'),
      },
      await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']),
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt'],
    );
    const plaintext = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: decode(sealedProofKey!.nonce),
        additionalData: new TextEncoder().encode(
          meshMachineAdmissionProofKeyAssociatedData(claims),
        ),
      },
      key,
      decode(sealedProofKey!.ct),
    );
    const accepted = await publicPost('/v1/mesh/admission-tickets/consume', hostAuth, { ticket });
    expect(accepted.status).toBe(200);
    const { proofKey } = (await accepted.json()) as { proofKey: string };
    expect(
      standardBase64(plaintext).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
    ).toBe(proofKey);
  });

  it('burns an admission ticket after source-device revocation, before returning its proof key', async () => {
    const accountId = randomId('acct');
    const source = await enroll(accountId, 'Mesh client');
    const host = await pairEnrollment(source, 'Mesh host');
    const hostMachineId = machineId();
    const endpointGeneration = generation();
    const hostAuth = `Bearer ${host.accessToken}`;
    expectSuccess(await postRpc('device.advertise', hostAdvertisement(host.enrollmentId, hostMachineId, endpointGeneration), hostAuth));

    const issue = await publicPost(`/v1/mesh/hosts/${hostMachineId}/admission-tickets`, `Bearer ${source.accessToken}`, {
      kind: 'enrollment',
      endpointGeneration,
      clientPublicKey: clientPublicKey(),
      requestedCapabilities: ['machine.session/2'],
      operations: ['read.snapshot'],
      scopes: ['workspace:read'],
      bootstrapChallenge: randomId('challenge'),
      requestId: randomId('ticket-request'),
    });
    expect(issue.status, await issue.clone().text()).toBe(200);
    const { ticket } = (await issue.json()) as { ticket: string };

    expectSuccess(await postRpc('device.revoke', { enrollmentId: source.enrollmentId }, hostAuth));
    const consumed = await publicPost('/v1/mesh/admission-tickets/consume', hostAuth, { ticket });
    expect(consumed.status).toBe(403);
    expect(await consumed.json()).toMatchObject({ error: { code: 'source-no-longer-trusted' } });
    const replay = await publicPost('/v1/mesh/admission-tickets/consume', hostAuth, { ticket });
    expect(replay.status).toBe(409);
  });

  it('keeps provisioning default-off and makes release durable until provider cleanup is available', async () => {
    const accountId = randomId('acct');
    const hostMachineId = machineId();
    const endpointGeneration = generation();
    const allocationInput = {
      accountId,
      machineId: hostMachineId,
      hostEnrollmentId: randomId('enrollment'),
      endpointGeneration,
      requestId: randomId('allocation-request'),
      localOrigin: 'http://127.0.0.1:43127',
    };
    const allocate = await machineRequest('/internal/allocate', allocationInput);
    expect(allocate.status).toBe(503);

    await runInDurableObject(machineStub(), (_instance: MachineEndpointCoordinator, state) => {
      const now = Date.now();
      state.storage.sql.exec(
        `INSERT INTO machine_endpoint_allocations
         (account_id, machine_id, host_enrollment_id, endpoint_generation, allocation_generation, state,
          stable_host_label, stable_tunnel_name, hostname, provider_operation_id, provider_tunnel_id,
          provider_dns_record_id, request_id, created_at, updated_at, last_reachable_at, retry_at,
          attempts, lock_id, lock_until, error_code)
         VALUES (?, ?, ?, ?, 1, 'ready', 'host-0123456789abcdef01234567', 'mezair-host-0123456789abcdef01234567-g1',
           'host-0123456789abcdef01234567.mesh.example.test', ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, 0, NULL)`,
        accountId,
        hostMachineId,
        allocationInput.hostEnrollmentId,
        endpointGeneration,
        crypto.randomUUID(),
        crypto.randomUUID(),
        crypto.randomUUID(),
        allocationInput.requestId,
        now,
        now,
        now,
        now,
      );
    });
    const released = await machineRequest('/internal/release', {
      accountId,
      machineId: hostMachineId,
      endpointGeneration,
      allocationGeneration: 1,
    });
    expect(released.status).toBe(200);
    expect(await released.json()).toMatchObject({ allocation: { state: 'retiring', allocationGeneration: 1 } });

    const stalePresence = await machineRequest('/internal/presence', {
      accountId,
      machineId: hostMachineId,
      endpointGeneration,
      allocationGeneration: 1,
    });
    expect(stalePresence.status).toBe(409);
    const list = await machineRequest('/internal/list', { accountId });
    const view = (await list.json()) as { allocations: MachineEndpointAllocationView[] };
    expect(view.allocations[0]).toMatchObject({ state: 'retiring' });
    expect(JSON.stringify(view)).not.toContain('connectorToken');
  });

  it('retires only the reset account endpoints, including a regenerated account', async () => {
    const accountId = `${randomId('acct')}~2`;
    const source = await enroll(accountId, 'Reset device');
    const unrelatedAccount = randomId('acct');
    const hostMachineId = machineId();
    await runInDurableObject(machineStub(), (_instance: MachineEndpointCoordinator, state) => {
      const now = Date.now();
      for (const owner of [accountId, unrelatedAccount]) {
        state.storage.sql.exec(
          `INSERT INTO machine_endpoint_allocations
           (account_id, machine_id, host_enrollment_id, endpoint_generation, allocation_generation,
            state, stable_host_label, stable_tunnel_name, hostname, provider_operation_id, request_id,
            created_at, updated_at, last_reachable_at, retry_at, attempts, lock_until)
           VALUES (?, ?, ?, ?, 1, 'ready', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)`,
          owner, hostMachineId, source.enrollmentId, generation(), owner, owner,
          `${owner}.mesh.example.test`, crypto.randomUUID(), randomId('request'), now, now, now, now,
        );
      }
    });
    const reset = await postRpc(
      'security.reset',
      { accountId, confirmation: 'RESET ENCRYPTED DATA' },
      `Bearer ${source.accessToken}`,
    );
    expectSuccess(reset);
    const own = await machineRequest('/internal/list', { accountId });
    expect(own.status).toBe(200);
    expect(await own.json()).toMatchObject({ allocations: [{ state: 'retiring' }] });
    const unrelated = await machineRequest('/internal/list', { accountId: unrelatedAccount });
    expect(await unrelated.json()).toMatchObject({ allocations: [{ state: 'ready' }] });
  });

  it.each(['false', 'true'])('releases a ready allocation through SQLite and provider cleanup (enabled=%s)', async (enabled) => {
    env.MEZAIR_MESH_MANAGED_ENDPOINTS = enabled;
    env.CLOUDFLARE_TUNNEL_ACCOUNT_ID = 'test-cloudflare-account';
    env.CLOUDFLARE_TUNNEL_ZONE_ID = 'test-cloudflare-zone';
    env.CLOUDFLARE_TUNNEL_API_TOKEN = 'test-cloudflare-token-value';
    env.MACHINE_ENDPOINT_DOMAIN = 'mesh.example.test';
    const tunnelId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const dnsRecordId = '023e105f4ecef8ad9ca31a8372d0c353';
    const hostname = 'host-0123456789abcdef01234567.mesh.example.test';
    const tunnelName = 'mezair-host-0123456789abcdef01234567-g1';
    const providerRequests: string[] = [];
    let tokenStatus = 503;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input.toString());
      const method = init?.method ?? 'GET';
      if (method === 'GET' && url.pathname.endsWith(`/cfd_tunnel/${tunnelId}/token`)) {
        return Response.json({ success: false }, { status: tokenStatus });
      }
      providerRequests.push(`${method} ${url.pathname}`);
      if (method === 'GET' && url.pathname.endsWith('/cfd_tunnel')) {
        return Response.json({
          success: true,
          result: [{ id: tunnelId, name: tunnelName, deleted_at: null }],
        });
      }
      if (method === 'GET' && url.pathname.endsWith('/dns_records')) {
        return Response.json({
          success: true,
          result: [{
            id: dnsRecordId,
            type: 'CNAME',
            name: hostname,
            content: `${tunnelId}.cfargotunnel.com`,
          }],
        });
      }
      if (method === 'DELETE' && url.pathname.endsWith(`/dns_records/${dnsRecordId}`)) {
        return Response.json({ success: true, result: { id: dnsRecordId } });
      }
      if (method === 'DELETE' && url.pathname.endsWith(`/cfd_tunnel/${tunnelId}`)) {
        return Response.json({ success: true, result: { id: tunnelId } });
      }
      throw new Error(`unexpected Cloudflare request: ${method} ${url.pathname}`);
    });
    const isolatedStub = machineStub(randomId('machine-endpoint-test'));
    const accountId = randomId('acct');
    const hostMachineId = machineId();
    const endpointGeneration = generation();
    const enrollmentId = randomId('enrollment');
    const requestId = randomId('allocation-request');

    await runInDurableObject(isolatedStub, (_instance: MachineEndpointCoordinator, state) => {
      const now = Date.now();
      state.storage.sql.exec(
        `INSERT INTO machine_endpoint_allocations
         (account_id, machine_id, host_enrollment_id, endpoint_generation, allocation_generation, state,
          stable_host_label, stable_tunnel_name, hostname, provider_operation_id, provider_tunnel_id,
          provider_dns_record_id, request_id, created_at, updated_at, last_reachable_at, retry_at,
          attempts, lock_id, lock_until, error_code)
         VALUES (?, ?, ?, ?, 1, 'ready', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, 0, NULL)`,
        accountId,
        hostMachineId,
        enrollmentId,
        endpointGeneration,
        'host-0123456789abcdef01234567',
        tunnelName,
        hostname,
        crypto.randomUUID(),
        tunnelId,
        dnsRecordId,
        requestId,
        now,
        now,
        now,
        now,
      );
    });

    const claim = { accountId, machineId: hostMachineId, endpointGeneration, allocationGeneration: 1 };
    if (enabled === 'true') {
      expect((await machineRequest('/internal/connector-token', claim, isolatedStub)).status).toBe(503);
      tokenStatus = 404;
      const missing = await machineRequest('/internal/connector-token', claim, isolatedStub);
      expect(missing.status).toBe(410);
      expect(await missing.json()).toEqual({ error: { code: 'tunnel-gone' } });
    }
    const released = await machineRequest('/internal/release', claim, isolatedStub);

    expect(released.status).toBe(200);
    expect(await released.json()).toMatchObject({ allocation: { state: 'unallocated', allocationGeneration: 1 } });
    expect(providerRequests).toEqual([
      'GET /client/v4/accounts/test-cloudflare-account/cfd_tunnel',
      'GET /client/v4/zones/test-cloudflare-zone/dns_records',
      `DELETE /client/v4/zones/test-cloudflare-zone/dns_records/${dnsRecordId}`,
      `DELETE /client/v4/accounts/test-cloudflare-account/cfd_tunnel/${tunnelId}`,
    ]);
  });

  it('reports missing and invalid provider configuration without logging its values', async () => {
    env.MEZAIR_MESH_MANAGED_ENDPOINTS = 'true';
    env.CLOUDFLARE_TUNNEL_ACCOUNT_ID = 'sentinel-account-id';
    env.CLOUDFLARE_TUNNEL_ZONE_ID = 'sentinel-zone-id';
    env.CLOUDFLARE_TUNNEL_API_TOKEN = '';
    env.MACHINE_ENDPOINT_DOMAIN = 'sentinel.mesh.example.test';
    const isolatedStub = machineStub(randomId('machine-endpoint-test'));
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    try {
      const response = await machineRequest('/internal/allocate', {
        accountId: randomId('acct'),
        machineId: machineId(),
        hostEnrollmentId: randomId('enrollment'),
        endpointGeneration: generation(),
        requestId: randomId('allocation-request'),
        localOrigin: 'http://127.0.0.1:43127',
      }, isolatedStub);
      expect(response.status).toBe(503);

      env.CLOUDFLARE_TUNNEL_ACCOUNT_ID = 'invalid account id';
      env.CLOUDFLARE_TUNNEL_API_TOKEN = 'sentinel-cloudflare-api-token';
      const invalidConfigResponse = await machineRequest('/internal/allocate', {
        accountId: randomId('acct'),
        machineId: machineId(),
        hostEnrollmentId: randomId('enrollment'),
        endpointGeneration: generation(),
        requestId: randomId('allocation-request'),
        localOrigin: 'http://127.0.0.1:43127',
      }, isolatedStub);
      expect(invalidConfigResponse.status).toBe(503);

      const events = log.mock.calls
        .map(([line]) => (typeof line === 'string' ? JSON.parse(line) as Record<string, unknown> : null))
        .filter((event) => event?.metric === 'managed_endpoint.provider_failure');
      expect(events).toContainEqual(expect.objectContaining({
        phase: 'configuration',
        reason: 'config-missing',
        missingBindings: ['CLOUDFLARE_TUNNEL_API_TOKEN'],
        status: 503,
        retryable: false,
      }));
      expect(events).toContainEqual(expect.objectContaining({
        phase: 'configuration',
        reason: 'config-invalid',
        missingBindings: [],
        status: 503,
        retryable: false,
      }));
      const serializedLogs = JSON.stringify(log.mock.calls);
      expect(serializedLogs).not.toContain('sentinel-account-id');
      expect(serializedLogs).not.toContain('sentinel-zone-id');
      expect(serializedLogs).not.toContain('sentinel.mesh.example.test');
      expect(serializedLogs).not.toContain('sentinel-cloudflare-api-token');
    } finally {
      log.mockRestore();
    }
  });

  it('logs provider phase and status without response bodies or credentials', async () => {
    const apiToken = 'sentinel-cloudflare-api-token-value';
    const responseBody = 'sentinel provider response must stay private';
    env.MEZAIR_MESH_MANAGED_ENDPOINTS = 'true';
    env.CLOUDFLARE_TUNNEL_ACCOUNT_ID = 'test-cloudflare-account';
    env.CLOUDFLARE_TUNNEL_ZONE_ID = 'test-cloudflare-zone';
    env.CLOUDFLARE_TUNNEL_API_TOKEN = apiToken;
    env.MACHINE_ENDPOINT_DOMAIN = 'mesh.example.test';
    vi.stubGlobal('fetch', async () => new Response(responseBody, { status: 403 }));
    const isolatedStub = machineStub(randomId('machine-endpoint-test'));
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    try {
      const response = await machineRequest('/internal/allocate', {
        accountId: randomId('acct'),
        machineId: machineId(),
        hostEnrollmentId: randomId('enrollment'),
        endpointGeneration: generation(),
        requestId: randomId('allocation-request'),
        localOrigin: 'http://127.0.0.1:43127',
      }, isolatedStub);
      expect(response.status).toBe(503);

      const events = log.mock.calls
        .map(([line]) => (typeof line === 'string' ? JSON.parse(line) as Record<string, unknown> : null))
        .filter((event) => event?.metric === 'managed_endpoint.provider_failure');
      expect(events).toContainEqual(expect.objectContaining({
        phase: 'tunnel-list',
        status: 403,
        retryable: false,
      }));
      const serializedLogs = JSON.stringify(log.mock.calls);
      expect(serializedLogs).not.toContain(apiToken);
      expect(serializedLogs).not.toContain(responseBody);
    } finally {
      log.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('serializes concurrent allocation retries around one durable provider operation', async () => {
    env.MEZAIR_MESH_MANAGED_ENDPOINTS = 'true';
    env.CLOUDFLARE_TUNNEL_ACCOUNT_ID = 'test-cloudflare-account';
    env.CLOUDFLARE_TUNNEL_ZONE_ID = 'test-cloudflare-zone';
    env.CLOUDFLARE_TUNNEL_API_TOKEN = 'test-cloudflare-token-value';
    env.MACHINE_ENDPOINT_DOMAIN = 'mesh.example.test';
    const accountId = randomId('acct');
    const hostMachineId = machineId();
    const endpointGeneration = generation();
    const hostEnrollmentId = randomId('enrollment');
    const requestId = randomId('allocation-request');
    const operationId = crypto.randomUUID();
    const now = Date.now();

    await runInDurableObject(machineStub(), (_instance: MachineEndpointCoordinator, state) => {
      state.storage.sql.exec(
        `INSERT INTO machine_endpoint_allocations
         (account_id, machine_id, host_enrollment_id, endpoint_generation, allocation_generation, state,
          stable_host_label, stable_tunnel_name, hostname, local_service, provider_operation_id, provider_tunnel_id,
          provider_dns_record_id, request_id, created_at, updated_at, last_reachable_at, retry_at,
          attempts, lock_id, lock_until, error_code)
         VALUES (?, ?, ?, ?, 1, 'allocating', 'host-0123456789abcdef01234567',
           'mezair-host-0123456789abcdef01234567-g1', 'host-0123456789abcdef01234567.mesh.example.test',
           'http://127.0.0.1:43127', ?, NULL, NULL, ?, ?, ?, ?, ?, 0, ?, ?, NULL)`,
        accountId,
        hostMachineId,
        hostEnrollmentId,
        endpointGeneration,
        operationId,
        requestId,
        now,
        now,
        now,
        now,
        randomId('lock'),
        now + 90_000,
      );
    });

    const body = {
      accountId,
      machineId: hostMachineId,
      hostEnrollmentId,
      endpointGeneration,
      requestId,
      localOrigin: 'http://127.0.0.1:43127',
    };
    const responses = await Promise.all([
      machineRequest('/internal/allocate', body),
      machineRequest('/internal/allocate', body),
    ]);
    expect(responses.map((response) => response.status)).toEqual([202, 202]);
    for (const response of responses) {
      expect(await response.json()).toMatchObject({
        allocation: { machineId: hostMachineId, endpointGeneration, allocationGeneration: 1, state: 'allocating' },
      });
    }
    await runInDurableObject(machineStub(), (_instance: MachineEndpointCoordinator, state) => {
      const rows = state.storage.sql.exec<{ provider_operation_id: string; allocation_generation: number }>(
        `SELECT provider_operation_id, allocation_generation FROM machine_endpoint_allocations
         WHERE account_id = ? AND machine_id = ?`,
        accountId,
        hostMachineId,
      ).toArray();
      expect(rows).toEqual([{ provider_operation_id: operationId, allocation_generation: 1 }]);
    });
  });

  it('reserves account and provider capacity before a delayed hash or provider call can interleave', async () => {
    env.MEZAIR_MESH_MANAGED_ENDPOINTS = 'true';
    env.CLOUDFLARE_TUNNEL_ACCOUNT_ID = 'test-cloudflare-account';
    env.CLOUDFLARE_TUNNEL_ZONE_ID = 'test-cloudflare-zone';
    env.CLOUDFLARE_TUNNEL_API_TOKEN = 'test-cloudflare-token-value';
    env.MACHINE_ENDPOINT_DOMAIN = 'mesh.example.test';

    const makeDeferred = <T,>() => {
      let resolve!: (value: T | PromiseLike<T>) => void;
      const promise = new Promise<T>((done) => { resolve = done; });
      return { promise, resolve };
    };
    let digestGate = makeDeferred<void>();
    let digestReady = makeDeferred<void>();
    let digestCalls = 0;
    const originalDigest = crypto.subtle.digest.bind(crypto.subtle);
    const digestSpy = vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (algorithm, data) => {
      const gate = digestGate;
      const ready = digestReady;
      digestCalls += 1;
      if (digestCalls === 2) ready.resolve();
      await gate.promise;
      return originalDigest(algorithm, data);
    });

    let providerGate = makeDeferred<void>();
    let providerStarted = makeDeferred<void>();
    let holdNextProviderCall = true;
    const tunnelId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const dnsId = '023e105f4ecef8ad9ca31a8372d0c353';
    const providerFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = new URL(input.toString());
      const method = init?.method ?? 'GET';
      if (url.hostname !== 'api.cloudflare.com') {
        throw new Error(`unexpected outbound request: ${url.hostname}`);
      }
      if (holdNextProviderCall && method === 'GET' && /\/cfd_tunnel\?/.test(url.pathname + url.search)) {
        holdNextProviderCall = false;
        providerStarted.resolve();
        await providerGate.promise;
      }
      if (url.pathname.endsWith('/cfd_tunnel') && method === 'GET') return Response.json({ success: true, result: [] });
      if (url.pathname.endsWith('/cfd_tunnel') && method === 'POST') return Response.json({ success: true, result: { id: tunnelId } });
      if (url.pathname.endsWith(`/cfd_tunnel/${tunnelId}/configurations`) && method === 'PUT') return Response.json({ success: true, result: {} });
      if (url.pathname.endsWith('/dns_records') && method === 'GET') return Response.json({ success: true, result: [] });
      if (url.pathname.endsWith('/dns_records') && method === 'POST') return Response.json({ success: true, result: { id: dnsId } });
      if (url.pathname.endsWith(`/cfd_tunnel/${tunnelId}/token`) && method === 'GET') {
        return Response.json({ success: true, result: 'test-connector-token-value-that-is-long-enough' });
      }
      throw new Error(`unexpected Cloudflare API request: ${method} ${url.pathname}`);
    };
    vi.stubGlobal('fetch', providerFetch);

    const seedAllocations = async (rows: Array<{ accountId: string; machineId: string; state: 'ready' | 'allocating' }>) => {
      await runInDurableObject(machineStub(), (_instance: MachineEndpointCoordinator, state) => {
        const now = Date.now();
        for (const [index, row] of rows.entries()) {
          const label = `host-${String(index).padStart(24, '0')}`;
          state.storage.sql.exec(
            `INSERT INTO machine_endpoint_allocations
             (account_id, machine_id, host_enrollment_id, endpoint_generation, allocation_generation, state,
              stable_host_label, stable_tunnel_name, hostname, local_service, provider_operation_id,
              provider_tunnel_id, provider_dns_record_id, request_id, created_at, updated_at,
              last_reachable_at, retry_at, attempts, lock_id, lock_until, error_code)
             VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, 'http://127.0.0.1:43127', ?, NULL, NULL, ?, ?, ?, ?, ?, 0,
                     NULL, ?, NULL)`,
            row.accountId,
            row.machineId,
            randomId('enrollment'),
            generation(),
            row.state,
            label,
            `mezair-${label}-g1`,
            `${label}.mesh.example.test`,
            crypto.randomUUID(),
            randomId('allocation-request'),
            now,
            now,
            now,
            now,
            row.state === 'allocating' ? now + 90_000 : 0,
          );
        }
      });
    };

    const runCappedPair = async (accountIds: [string, string]) => {
      digestGate = makeDeferred<void>();
      digestReady = makeDeferred<void>();
      digestCalls = 0;
      providerGate = makeDeferred<void>();
      providerStarted = makeDeferred<void>();
      holdNextProviderCall = true;
      const bodies = accountIds.map((accountId) => ({
        accountId,
        machineId: machineId(),
        hostEnrollmentId: randomId('enrollment'),
        endpointGeneration: generation(),
        requestId: randomId('allocation-request'),
        localOrigin: 'http://127.0.0.1:43127',
      }));
      const responses = [
        machineRequest('/internal/allocate', bodies[0]),
        machineRequest('/internal/allocate', bodies[1]),
      ];
      await digestReady.promise;
      digestGate.resolve();
      await providerStarted.promise;

      const firstResult = await Promise.race(
        responses.map((response, index) => response.then((value) => ({ index, value }))),
      );
      expect(firstResult.value.status).toBe(429);

      providerGate.resolve();
      const accepted = await responses[1 - firstResult.index];
      expect(accepted.status).toBe(201);
    };

    try {
      await runInDurableObject(machineStub(), (_instance: MachineEndpointCoordinator, state) => {
        state.storage.sql.exec('DELETE FROM machine_endpoint_allocations');
        state.storage.sql.exec('DELETE FROM machine_endpoint_rate_limits');
      });
      const accountId = randomId('acct');
      await seedAllocations(
        Array.from({ length: 4 }, () => ({ accountId, machineId: machineId(), state: 'ready' as const })),
      );
      await runCappedPair([accountId, accountId]);

      const otherAccountA = randomId('acct');
      const otherAccountB = randomId('acct');
      await seedAllocations([
        { accountId: randomId('acct'), machineId: machineId(), state: 'allocating' },
        { accountId: randomId('acct'), machineId: machineId(), state: 'allocating' },
      ]);
      await runInDurableObject(machineStub(), (_instance: MachineEndpointCoordinator, state) => {
        const count = state.storage.sql.exec<{ count: number }>(
          `SELECT COUNT(*) AS count FROM machine_endpoint_allocations
           WHERE state = 'allocating' AND lock_until > ?`,
          Date.now(),
        ).one().count;
        expect(count).toBe(2);
      });
      await runCappedPair([otherAccountA, otherAccountB]);
    } finally {
      digestGate.resolve();
      providerGate.resolve();
      digestSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});
