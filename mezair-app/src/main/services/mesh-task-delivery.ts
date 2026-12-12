import type { JobCreateParams, JobSummary } from '../../../cloud/contract/jobs.js';
import type { SyncScope } from '../../shared/sync-mesh.js';
import { getDb } from '../db/database.js';
import { storeTaskKey, taskKeyFor } from './sync-keyring.service.js';
import { canonicalJson } from './sync-persistence.service.js';

type DeliveryIntent = Pick<
  JobCreateParams,
  'kind' | 'requestId' | 'payloadHash' | 'requestedTarget' | 'resultRecipients'
> & { datasetEpoch: string; sourceEnrollmentId: string };

interface SourceBinding {
  intent: DeliveryIntent;
  jobId?: string;
  resolvedEnrollmentId?: string;
}

function intentFor(
  scope: SyncScope,
  sourceEnrollmentId: string,
  request: JobCreateParams,
): DeliveryIntent {
  return {
    datasetEpoch: scope.datasetEpoch,
    sourceEnrollmentId,
    kind: request.kind,
    requestId: request.requestId,
    payloadHash: request.payloadHash,
    requestedTarget: request.requestedTarget,
    resultRecipients: request.resultRecipients ?? [],
  };
}

// The request row exists before job.create. A job-id row can also belong to
// a worker or reader, and possession of that key never authorizes forwarding.
function sourceRow(scope: SyncScope, requestId: string) {
  return [scope.backendId, scope.accountId, 'req:' + requestId] as const;
}

function writeBinding(scope: SyncScope, binding: SourceBinding): void {
  getDb()
    .prepare(
      `UPDATE mesh_task_keys SET delivery_json = ?
    WHERE backend_id = ? AND account_id = ? AND job_id = ?`,
    )
    .run(JSON.stringify(binding), ...sourceRow(scope, binding.intent.requestId));
}

/** The key and its local authorization must survive a crash together. */
export function storeSourceTaskKey(
  scope: SyncScope,
  sourceEnrollmentId: string,
  params: JobCreateParams,
  key: Buffer,
): void {
  getDb().transaction(() => {
    const storeId = sourceRow(scope, params.requestId)[2];
    if (taskKeyFor(scope, storeId) !== null)
      throw new Error('A task key already exists for this request. Replay the saved request.');
    storeTaskKey(scope, storeId, key);
    writeBinding(scope, { intent: intentFor(scope, sourceEnrollmentId, params) });
  })();
}

/**
 * Only an acknowledged submission can bind a job id, including a byte-exact
 * replay of a pre-upgrade request. Once a late placement resolves, pin the
 * worker even if we are still waiting for its public key to replicate.
 */
export function authorizeTaskKeyDelivery(
  scope: SyncScope,
  sourceEnrollmentId: string,
  job: JobSummary,
  submitted?: JobCreateParams,
): { taskKey: Buffer; recipients: Set<string> } | null {
  if (
    !job.id ||
    job.id.startsWith('req:') ||
    !job.requestId ||
    job.sourceEnrollmentId !== sourceEnrollmentId
  )
    return null;
  return getDb().transaction(() => {
    const row = getDb()
      .prepare(
        `SELECT delivery_json FROM mesh_task_keys
      WHERE backend_id = ? AND account_id = ? AND job_id = ?`,
      )
      .get(...sourceRow(scope, job.requestId)) as { delivery_json: string | null } | undefined;
    if (!row) return null;
    const expected = submitted?.sealedInputs
      ? intentFor(scope, sourceEnrollmentId, submitted)
      : undefined;
    const saved: SourceBinding | undefined =
      row.delivery_json === null ? undefined : JSON.parse(row.delivery_json);
    if (!expected && !saved?.jobId) return null;
    const intent = saved?.intent ?? expected;
    if (
      !intent ||
      (expected && canonicalJson(expected) !== canonicalJson(intent)) ||
      canonicalJson(intentFor(scope, sourceEnrollmentId, job)) !== canonicalJson(intent) ||
      (saved?.jobId && saved.jobId !== job.id)
    )
      return null;
    const target = intent.requestedTarget;
    const resolved =
      target.kind === 'device'
        ? target.enrollmentId
        : (saved?.resolvedEnrollmentId ?? job.targetEnrollmentId);
    if (
      (target.kind === 'device' && !resolved) ||
      job.targetEnrollmentId !== resolved ||
      (resolved !== undefined && (typeof resolved !== 'string' || !resolved))
    )
      return null;

    const taskKey = taskKeyFor(scope, sourceRow(scope, intent.requestId)[2]);
    if (!taskKey) return null;
    const existing = taskKeyFor(scope, job.id);
    if (existing && !existing.equals(taskKey)) return null;
    if (!existing) storeTaskKey(scope, job.id, taskKey);
    if (!saved?.jobId || saved.resolvedEnrollmentId !== resolved)
      writeBinding(scope, { intent, jobId: job.id, resolvedEnrollmentId: resolved });

    const recipients = new Set(intent.resultRecipients);
    if (resolved) recipients.add(resolved);
    recipients.delete(sourceEnrollmentId);
    return { taskKey, recipients };
  })();
}
