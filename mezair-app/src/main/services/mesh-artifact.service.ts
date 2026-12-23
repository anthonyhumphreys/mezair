// MESH-03: artifact upload/download client.
//
// Artifact bytes never travel inside RPC envelopes: `artifact.reserve`
// allocates an id + byte allowance and returns an `uploadPath`; the bytes
// are PUT to that worker route with the device bearer; `artifact.finalize`
// verifies size+sha256+media type server-side and publishes the manifest.
// A failed upload is not a successful artifact — the reserved row sweeps
// out if finalize never lands.
//
// The service never imports sync-runtime: the runtime injects the same
// session context shape the worker/observer use.

import { createHash, randomUUID } from 'node:crypto';
import { rpc as backendRpc } from './sync-backend-client.service.js';
import {
  sealAccountBytes,
  unsealAccountBytes,
  taskKeyFor,
  sealTaskResult,
  unsealTaskResult,
} from './sync-keyring.service.js';
import { artifactSealAssociatedData } from '../../../cloud/contract/sealed.js';
import type { SyncScope } from '../../shared/sync-mesh.js';
import type {
  ArtifactDescriptor,
  ArtifactFinalizeResult,
  ArtifactGetResult,
  ArtifactListResult,
  ArtifactManifest,
  ArtifactReserveResult,
} from '../../../cloud/contract/artifacts.js';

interface MeshArtifactContext {
  apiUrl: string;
  accessToken: string;
  /** Required for every upload. Older unsealed downloads remain readable. */
  scope?: SyncScope;
}

let contextProvider: (() => MeshArtifactContext | null) | null = null;

export function configureMeshArtifactContext(provider: () => MeshArtifactContext | null): void {
  contextProvider = provider;
}

function artifactContext(): MeshArtifactContext | null {
  return contextProvider?.() ?? null;
}

async function artifactRpc<T>(operation: string, params: unknown): Promise<T> {
  const ctx = artifactContext();
  if (ctx === null) {
    throw new Error('Mesh artifacts have no active sync session.');
  }
  const { result } = await backendRpc<T>(
    { apiUrl: ctx.apiUrl },
    operation,
    params,
    ctx.accessToken,
  );
  return result;
}

/**
 * Worker-side upload: reserve → PUT bytes → finalize. `attemptId` must be
 * one of this worker's active attempts (the backend fence-checks it).
 * Returns the published manifest; throws if any stage fails — a failed
 * upload never leaves a successful artifact.
 */
export async function uploadAttemptArtifact(input: {
  attemptId: string;
  bytes: Uint8Array;
  mediaType: string;
  retentionDays?: number;
}): Promise<ArtifactManifest> {
  const ctx = artifactContext();
  if (ctx === null) {
    throw new Error('Mesh artifacts have no active sync session.');
  }
  if (ctx.scope === undefined) throw new Error('Artifact upload requires a sync scope.');
  if (input.mediaType === PATCH_TYPE) throw new Error('Use a task key to send a patch.');
  const aad = artifactSealAssociatedData({ mediaType: input.mediaType });
  const sealed = sealAccountBytes(ctx.scope, aad, Buffer.from(input.bytes));
  return publishArtifact(
    ctx,
    input,
    new Uint8Array(sealed.bytes),
    sealed.keyVersion,
    input.bytes.byteLength,
  );
}

const PATCH_TYPE = 'application/vnd.mezair.task-patch.v1+json';
const PATCH_MAX_BYTES = 1024 * 1024;
const PATCH_RETENTION_DAYS = 7;

/** The worker never has the user's account data key. Bind ciphertext to the
 * job and attempt, separately from results, approvals and sign-in messages. */
export async function uploadCloudPatch(
  jobId: string,
  attemptId: string,
  repositoryId: string,
  patch: string,
): Promise<string> {
  const ctx = artifactContext();
  const key = ctx?.scope && taskKeyFor(ctx.scope, jobId);
  const size = Buffer.byteLength(patch);
  if (!ctx?.scope || !key || !size || size > PATCH_MAX_BYTES)
    throw new Error('Cannot encrypt this patch.');
  const envelope = sealTaskResult(ctx.scope, jobId, attemptId + '/patch/' + repositoryId, key, {
    patch,
  });
  const bytes = new TextEncoder().encode(JSON.stringify(envelope));
  const manifest = await publishArtifact(
    ctx,
    { attemptId, mediaType: PATCH_TYPE, retentionDays: PATCH_RETENTION_DAYS },
    bytes,
    1,
    size,
  );
  if (
    manifest.state !== 'published' ||
    manifest.attemptId !== attemptId ||
    manifest.mediaType !== PATCH_TYPE
  )
    throw new Error('Patch publication was not verified.');
  return manifest.id;
}

function artifactURL(ctx: MeshArtifactContext, path: string): URL {
  const url = new URL(path, ctx.apiUrl);
  if (url.origin !== new URL(ctx.apiUrl).origin || url.username || url.password)
    throw new Error('Artifact path is outside the Sync backend.');
  return url;
}

async function publishArtifact(
  ctx: MeshArtifactContext,
  input: { attemptId: string; mediaType: string; retentionDays?: number },
  wireBytes: Uint8Array,
  keyVersion: number,
  plaintextBytes: number,
): Promise<ArtifactManifest> {
  const sealMetadata = { sealed: true, keyVersion, plaintextBytes };
  const sha256 = createHash('sha256').update(wireBytes).digest('hex');
  const reservation = await artifactRpc<ArtifactReserveResult>('artifact.reserve', {
    attemptId: input.attemptId,
    byteLength: wireBytes.byteLength,
    sha256,
    mediaType: input.mediaType,
    ...(input.retentionDays !== undefined ? { retentionDays: input.retentionDays } : {}),
    ...sealMetadata,
  });
  const response = await fetch(artifactURL(ctx, reservation.uploadPath), {
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${ctx.accessToken}`,
      'Content-Type': input.mediaType,
    },
    body: new Blob([new Uint8Array(wireBytes)]),
  });
  if (!response.ok) {
    throw new Error(`artifact upload failed: HTTP ${response.status}`);
  }
  const finalized = await artifactRpc<ArtifactFinalizeResult>('artifact.finalize', {
    artifactId: reservation.artifactId,
    byteLength: wireBytes.byteLength,
    sha256,
    ...sealMetadata,
  });
  return finalized.manifest;
}

/** Lists artifact descriptors for a job or attempt (account-scoped read). */
export async function listMeshArtifacts(scope: {
  jobId?: string;
  attemptId?: string;
  state?: string;
  limit?: number;
}): Promise<ArtifactDescriptor[]> {
  const result = await artifactRpc<ArtifactListResult>('artifact.list', scope);
  return result.artifacts;
}

export async function getMeshArtifact(
  artifactId: string,
): Promise<ArtifactGetResult['artifact'] | null> {
  try {
    const result = await artifactRpc<ArtifactGetResult>('artifact.get', { artifactId });
    return result.artifact;
  } catch {
    return null;
  }
}

/**
 * Downloads a published artifact's bytes via the `downloadPath` the
 * backend returns from `artifact.get` — present only while the manifest
 * is `published` and unexpired. Verifies sha256 against the manifest.
 */
export async function downloadMeshArtifact(artifactId: string): Promise<Uint8Array> {
  return downloadArtifact(artifactId);
}

export async function downloadCloudPatch(
  artifactId: string,
  jobId: string,
  attemptId: string,
  repositoryId: string,
): Promise<string> {
  const bytes = await downloadArtifact(artifactId, { jobId, attemptId, repositoryId });
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

async function downloadArtifact(
  artifactId: string,
  expected?: { jobId: string; attemptId: string; repositoryId: string },
): Promise<Uint8Array> {
  const ctx = artifactContext();
  if (ctx === null) {
    throw new Error('Mesh artifacts have no active sync session.');
  }
  const { artifact, downloadPath } = await artifactRpc<ArtifactGetResult>('artifact.get', {
    artifactId,
  });
  if (artifact.state !== 'published' || downloadPath === null) {
    throw new Error('artifact is not published');
  }
  if (
    expected
      ? artifact.jobId !== expected.jobId ||
        artifact.attemptId !== expected.attemptId ||
        artifact.id !== artifactId ||
        artifact.mediaType !== PATCH_TYPE ||
        !artifact.sealed ||
        artifact.keyVersion !== 1 ||
        !artifact.plaintextBytes ||
        artifact.plaintextBytes > PATCH_MAX_BYTES ||
        artifact.byteLength > 9 * PATCH_MAX_BYTES
      : artifact.mediaType === PATCH_TYPE
  )
    throw new Error('The patch does not belong to this task.');
  const response = await fetch(artifactURL(ctx, downloadPath), {
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
    headers: { Authorization: `Bearer ${ctx.accessToken}` },
  });
  if (!response.ok) {
    throw new Error(`artifact download failed: HTTP ${response.status}`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== artifact.sha256) {
    throw new Error('artifact checksum mismatch on download');
  }
  if (expected) {
    const key = ctx.scope && taskKeyFor(ctx.scope, expected.jobId);
    if (!ctx.scope || !key || bytes.byteLength !== artifact.byteLength)
      throw new Error('Patch key unavailable.');
    const result = unsealTaskResult(
      ctx.scope,
      expected.jobId,
      expected.attemptId + '/patch/' + expected.repositoryId,
      key,
      JSON.parse(new TextDecoder().decode(bytes)),
    ) as { patch?: unknown };
    if (
      typeof result?.patch !== 'string' ||
      Buffer.byteLength(result.patch) !== artifact.plaintextBytes
    )
      throw new Error('Patch length mismatch.');
    return new TextEncoder().encode(result.patch);
  }
  // E2E: sealed manifests carry ciphertext — open it under the declared
  // ADK version. A missing key or tamper throws UnsealError; plaintext is
  // never returned for a sealed manifest.
  if (artifact.sealed === true) {
    if (ctx.scope === undefined || artifact.keyVersion === undefined) {
      throw new Error('artifact is sealed but this session has no sync scope');
    }
    const plain = unsealAccountBytes(
      ctx.scope,
      artifactSealAssociatedData({ mediaType: artifact.mediaType }),
      artifact.keyVersion,
      Buffer.from(bytes),
    );
    if (artifact.plaintextBytes !== undefined && plain.byteLength !== artifact.plaintextBytes) {
      throw new Error('artifact plaintext length mismatch after unseal');
    }
    return new Uint8Array(plain);
  }
  return bytes;
}

export async function deleteMeshArtifact(artifactId: string): Promise<void> {
  await artifactRpc('artifact.delete', { artifactId });
}

export function resetMeshArtifactForTests(): void {
  contextProvider = null;
}

/** Stable helper for artifact ids generated client-side when needed. */
export function newArtifactRequestId(): string {
  return `art-${randomUUID()}`;
}
