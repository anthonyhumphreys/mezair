import { isCloudAgentRoute, permitsWorkerLogin, type CloudAgentRoute } from '../../contract/environment';

export interface MeshEnvironmentBootstrap {
  kind: 'mezair.mesh-environment';
  schemaVersion: '0.2';
  environmentId: string;
  provider?: string;
  backendUrl: string;
  enrollmentCode: string;
  ttlSeconds: number;
  networkPolicy?: string[];
  cloudAgentRoute?: CloudAgentRoute;
  /** Set only when starting from the same thread's private saved snapshot. */
  resumeFromSnapshot?: boolean;
}

export function validBootstrap(bootstrap: unknown): bootstrap is MeshEnvironmentBootstrap {
  if (typeof bootstrap !== 'object' || bootstrap === null) return false;
  const doc = bootstrap as Record<string, unknown>;
  return (
    doc.kind === 'mezair.mesh-environment' && doc.schemaVersion === '0.2' &&
    typeof doc.environmentId === 'string' && doc.environmentId.length > 0 &&
    typeof doc.backendUrl === 'string' && doc.backendUrl.length > 0 &&
    typeof doc.enrollmentCode === 'string' && doc.enrollmentCode.length > 0 &&
    !doc.enrollmentCode.startsWith('mezair-pair-') && !('pairing' in doc) &&
    typeof doc.ttlSeconds === 'number' && Number.isFinite(doc.ttlSeconds) &&
    Number.isInteger(doc.ttlSeconds) && doc.ttlSeconds > 0 &&
    (doc.provider === undefined || typeof doc.provider === 'string') &&
    (doc.cloudAgentRoute === undefined || isCloudAgentRoute(doc.cloudAgentRoute)) &&
    (doc.networkPolicy === undefined ||
      (Array.isArray(doc.networkPolicy) && doc.networkPolicy.every((item) => typeof item === 'string'))) &&
    (doc.resumeFromSnapshot === undefined || typeof doc.resumeFromSnapshot === 'boolean')
  );
}

/** Restrict managed compute to the checkpointable class. A legacy worker
 * cannot enforce a network policy and must reject it before allocation. */
export function supportedPolicy(doc: MeshEnvironmentBootstrap, thread: boolean): boolean {
  if (
    doc.provider === 'mezair-managed' &&
    (!thread ||
      !doc.networkPolicy?.length ||
      !doc.cloudAgentRoute ||
      !permitsWorkerLogin(doc.cloudAgentRoute, doc.networkPolicy) ||
      doc.ttlSeconds > 1800 ||
      doc.ttlSeconds < 60)
  )
    return false;
  if (doc.networkPolicy === undefined) return true;
  if (!thread || !doc.networkPolicy.length || doc.networkPolicy.length > 64) return false;
  try {
    const backend = new URL(doc.backendUrl);
    return (
      backend.protocol === 'https:' &&
      !backend.port &&
      !backend.username &&
      !backend.password &&
      doc.networkPolicy.includes(backend.hostname) &&
      doc.networkPolicy.every(
        (host) =>
          host.length <= 253 &&
          /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host),
      )
    );
  } catch {
    return false;
  }
}

export function validTtlSeconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value > 0;
}
