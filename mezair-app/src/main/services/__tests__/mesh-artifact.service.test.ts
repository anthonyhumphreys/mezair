import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const rpcCalls: Array<{ operation: string; params: unknown }> = [];
let rpcHandler: (operation: string, params: unknown) => unknown = () => ({});

vi.mock('../sync-backend-client.service.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../sync-backend-client.service.js')>();
  return {
    ...original,
    rpc: async (
      _connection: unknown,
      operation: string,
      params: unknown,
    ): Promise<{ result: unknown; serverTime: string }> => {
      rpcCalls.push({ operation, params });
      return { result: rpcHandler(operation, params), serverTime: '' };
    },
  };
});

const ciphertext = Buffer.from('test-ciphertext');
vi.mock('electron', () => ({ safeStorage: {} }));
vi.mock('../../db/database.js', () => ({
  getDb: () => {
    throw new Error('No key store expected');
  },
}));
vi.mock('../sync-keyring.service.js', async (original) => ({
  ...(await original<typeof import('../sync-keyring.service.js')>()),
  taskKeyFor: () => Buffer.alloc(32, 3),
  sealAccountBytes: () => ({ keyVersion: 3, bytes: ciphertext }),
}));

const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

import {
  configureMeshArtifactContext,
  downloadMeshArtifact,
  getMeshArtifact,
  listMeshArtifacts,
  resetMeshArtifactForTests,
  uploadAttemptArtifact,
  uploadCloudPatch,
  downloadCloudPatch,
} from '../mesh-artifact.service';
import { BackendRpcError } from '../sync-backend-client.service';

const CTX = {
  apiUrl: 'https://backend.test/',
  accessToken: 'tok',
  scope: { backendId: 'fixture', accountId: 'account', datasetEpoch: '1' },
};

beforeEach(() => {
  rpcCalls.length = 0;
  rpcHandler = () => ({});
  fetchMock.mockReset();
  resetMeshArtifactForTests();
  configureMeshArtifactContext(() => CTX);
});

afterEach(() => {
  resetMeshArtifactForTests();
});

describe('artifact upload', () => {
  it('binds task-encrypted patches to job, attempt and repository and rejects ambiguous downloads', async () => {
    const patch = 'diff --git a/one b/one\n+private patch content\n';
    let stored = new Uint8Array();
    let manifest: Record<string, unknown> = {};
    rpcHandler = (op, params) => {
      if (op === 'artifact.reserve') {
        manifest = { ...(params as object), id: 'p1', jobId: 'job', state: 'published' };
        return { artifactId: 'p1', uploadPath: 'v1/artifacts/p1' };
      }
      if (op === 'artifact.finalize') return { manifest };
      if (op === 'artifact.get') return { artifact: manifest, downloadPath: 'v1/artifacts/p1' };
      throw Error('Unexpected RPC');
    };
    fetchMock.mockImplementation(async (_url, init) => {
      if (init.method === 'PUT') {
        stored = new Uint8Array(await init.body.arrayBuffer());
        return new Response(null, { status: 200 });
      }
      return new Response(stored);
    });
    expect(await uploadCloudPatch('job', 'attempt', 'one', patch)).toBe('p1');
    expect(manifest).toMatchObject({ retentionDays: 7, sealed: true, keyVersion: 1 });
    expect(new TextDecoder().decode(stored)).not.toContain('private patch content');
    expect(JSON.stringify(rpcCalls)).not.toContain('private patch content');
    expect(await downloadCloudPatch('p1', 'job', 'attempt', 'one')).toBe(patch);
    await expect(downloadCloudPatch('p1', 'job', 'attempt', 'two')).rejects.toThrow();
    await expect(downloadCloudPatch('p1', 'job', 'different', 'one')).rejects.toThrow();
    await expect(downloadCloudPatch('p1', 'different', 'attempt', 'one')).rejects.toThrow();
    await expect(downloadMeshArtifact('p1')).rejects.toThrow();
    stored[0] ^= 1;
    await expect(downloadCloudPatch('p1', 'job', 'attempt', 'one')).rejects.toThrow(/checksum/);
  });
  it('never forwards a bearer to a cross-origin artifact path', async () => {
    rpcHandler = () => ({ artifactId: 'p', uploadPath: 'https://foreign.example/upload' });
    await expect(uploadCloudPatch('job', 'attempt', 'repo', 'changes')).rejects.toThrow(/outside/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('refuses to upload when there is no key scope', async () => {
    configureMeshArtifactContext(() => ({ apiUrl: CTX.apiUrl, accessToken: CTX.accessToken }));
    await expect(
      uploadAttemptArtifact({
        attemptId: 'att-1',
        bytes: Buffer.from('secret'),
        mediaType: 'application/json',
      }),
    ).rejects.toThrow(/sync scope/);
    expect(rpcCalls).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reserves, PUTs ciphertext to the upload path, then finalizes', async () => {
    const bytes = new TextEncoder().encode('checkpoint-bytes');
    const sha256 = createHash('sha256').update(ciphertext).digest('hex');
    rpcHandler = (op, _params) => {
      if (op === 'artifact.reserve') {
        return { artifactId: 'art-1', uploadPath: 'v1/artifacts/art-1', expiresAt: 't' };
      }
      if (op === 'artifact.finalize') {
        return {
          manifest: {
            id: 'art-1',
            attemptId: 'att-1',
            byteLength: ciphertext.byteLength,
            sha256,
            mediaType: 'application/json',
            retentionDays: 30,
            state: 'published',
          },
        };
      }
      return {};
    };
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));

    const manifest = await uploadAttemptArtifact({
      attemptId: 'att-1',
      bytes,
      mediaType: 'application/json',
    });

    expect(manifest.state).toBe('published');
    expect(rpcCalls.map((c) => c.operation)).toEqual(['artifact.reserve', 'artifact.finalize']);
    const reserve = rpcCalls[0].params as { byteLength: number; sha256: string };
    for (const call of rpcCalls)
      expect(call.params).toMatchObject({
        sealed: true,
        keyVersion: 3,
        plaintextBytes: bytes.byteLength,
        byteLength: ciphertext.byteLength,
      });
    expect(reserve.sha256).toBe(sha256);
    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(url.toString()).toBe('https://backend.test/v1/artifacts/art-1');
    expect(init.method).toBe('PUT');
    expect(await (init.body as Blob).text()).toBe(ciphertext.toString());
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
  });

  it('propagates an upload HTTP failure instead of finalizing', async () => {
    rpcHandler = () => ({
      artifactId: 'art-1',
      uploadPath: 'v1/artifacts/art-1',
      expiresAt: 't',
    });
    fetchMock.mockResolvedValue(new Response('no', { status: 413 }));
    await expect(
      uploadAttemptArtifact({
        attemptId: 'att-1',
        bytes: new Uint8Array([1]),
        mediaType: 'application/octet-stream',
      }),
    ).rejects.toThrow('413');
    expect(rpcCalls.some((c) => c.operation === 'artifact.finalize')).toBe(false);
  });
});

describe('artifact download', () => {
  it('fetches bytes from the returned downloadPath and verifies sha256', async () => {
    const bytes = new TextEncoder().encode('payload');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    rpcHandler = () => ({
      artifact: {
        id: 'art-9',
        attemptId: 'att-1',
        jobId: 'job-1',
        byteLength: bytes.byteLength,
        sha256,
        mediaType: 'text/plain',
        retentionDays: 30,
        state: 'published',
      },
      downloadPath: 'v1/artifacts/art-9',
    });
    fetchMock.mockResolvedValue(new Response(new Uint8Array(bytes), { status: 200 }));
    const got = await downloadMeshArtifact('art-9');
    expect(new TextDecoder().decode(got)).toBe('payload');
    const [url] = fetchMock.mock.calls[0] as [URL];
    expect(url.toString()).toBe('https://backend.test/v1/artifacts/art-9');
  });

  it('rejects a checksum mismatch — corrupted bytes never surface', async () => {
    rpcHandler = () => ({
      artifact: {
        id: 'art-9',
        attemptId: 'att-1',
        byteLength: 4,
        sha256: 'deadbeef',
        mediaType: 'text/plain',
        retentionDays: 30,
        state: 'published',
      },
      downloadPath: 'v1/artifacts/art-9',
    });
    fetchMock.mockResolvedValue(new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }));
    await expect(downloadMeshArtifact('art-9')).rejects.toThrow('checksum');
  });

  it('rejects when downloadPath is absent (not published)', async () => {
    rpcHandler = () => ({
      artifact: {
        id: 'art-9',
        attemptId: 'att-1',
        byteLength: 4,
        sha256: 'x',
        mediaType: 'text/plain',
        retentionDays: 30,
        state: 'reserved',
      },
      downloadPath: null,
    });
    await expect(downloadMeshArtifact('art-9')).rejects.toThrow('not published');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('artifact listing/get', () => {
  it('lists descriptors for an attempt', async () => {
    rpcHandler = () => ({ artifacts: [{ id: 'a1' }, { id: 'a2' }] });
    const list = await listMeshArtifacts({ attemptId: 'att-1' });
    expect(list).toHaveLength(2);
    expect(rpcCalls[0].params).toEqual({ attemptId: 'att-1' });
  });

  it('returns null when the artifact lookup fails', async () => {
    rpcHandler = () => {
      throw new BackendRpcError({ code: 'not-found', retryable: false });
    };
    expect(await getMeshArtifact('missing')).toBeNull();
  });
});
