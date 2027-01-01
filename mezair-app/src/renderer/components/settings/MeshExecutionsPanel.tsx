import { useCallback, useEffect, useRef, useState } from 'react';
import { handoffLabel } from '../chat/SessionHandoff';
import { preserveApprovalDecisions, useApprovalDeadlines } from '../../hooks/useApprovalDeadlines';
import {
  MESH_CONSISTENCY_MS,
  watchMeshView,
  type MeshViewWatch,
} from '../../utils/mesh-view-refresh';
import type { ReactNode } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Loader2,
  RefreshCw,
  Square,
  XCircle,
} from 'lucide-react';
import type {
  ApprovalRecord,
  ExecutionAttempt,
  MeshHandoffPage,
  JobState,
  JobSummary,
  SyncAttemptActivity,
  SyncDevice,
} from '../../../shared/sync-runtime';

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** §18 honest labeling: stopping-in-progress and lost contact never read as cancelled. */
function jobStateLabel(state: JobState): string {
  switch (state) {
    case 'queued':
      return 'Queued';
    case 'running':
      return 'Running';
    case 'awaiting-approval':
      return 'Needs approval';
    case 'completed':
      return 'Completed';
    case 'failed':
      return 'Failed';
    case 'cancel-requested':
      return 'Stopping…';
    case 'cancelled':
      return 'Cancelled';
    case 'unknown-outcome':
      return 'Lost contact — outcome unknown';
  }
}

function jobStateTone(state: JobState): string {
  switch (state) {
    case 'running':
      return 'text-accent';
    case 'awaiting-approval':
    case 'cancel-requested':
    case 'unknown-outcome':
      return 'text-warning';
    case 'completed':
      return 'text-success';
    case 'failed':
      return 'text-error';
    default:
      return 'text-text-tertiary';
  }
}

const JOB_TERMINAL: ReadonlySet<JobState> = new Set([
  'completed',
  'failed',
  'cancelled',
  'unknown-outcome',
]);

const ATTEMPT_TERMINAL: ReadonlySet<ExecutionAttempt['state']> = new Set([
  'completed',
  'failed',
  'cancelled',
  'unknown-outcome',
]);

const ACTIVITY_TAIL = 120;
const JOB_LIST_LIMIT = 100;

export function MeshExecutionsPanel({
  localWorkerIncarnation,
  devices,
}: {
  devices: SyncDevice[];
  localWorkerIncarnation: string | null;
}): ReactNode {
  const [jobs, setJobs] = useState<JobSummary[] | null>(null);
  const [page, setPage] = useState<MeshHandoffPage>({ handoffs: [] });
  const [cursors, setCursors] = useState<number[]>([]);
  const before = cursors.at(-1);
  const { handoffs } = page;
  const jobWatch = useRef<MeshViewWatch | null>(null);
  const forceHistoryRead = useRef(false);
  const historyWatch = useRef<MeshViewWatch | null>(null);
  const expanded = useRef<string | null>(null);
  const detailRequest = useRef(0);
  const detailState = useRef<JobState | null>(null);
  const [jobError, setJobError] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [expandedJobId, setExpandedJobId] = useState<string | null>(null);
  const [attemptsByJob, setAttemptsByJob] = useState<Record<string, ExecutionAttempt[]>>({});
  const [approvalRows, setApprovalRows] = useState<ApprovalRecord[]>([]);
  const approvals = useApprovalDeadlines(approvalRows);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshedAt, setRefreshedAt] = useState<string | null>(null);
  const [observingAttemptId, setObservingAttemptId] = useState<string | null>(null);
  const [activity, setActivity] = useState<SyncAttemptActivity[]>([]);
  const activityRef = useRef<HTMLDivElement>(null);

  const deviceName = useCallback(
    (enrollmentId: string | undefined): string => {
      if (enrollmentId === undefined) return 'unplaced';
      const device = devices.find((d) => d.enrollmentId === enrollmentId);
      const base = device?.displayName ?? `device ${enrollmentId.slice(0, 8)}`;
      return device?.self === true ? `${base} (this device)` : base;
    },
    [devices],
  );

  const expand = useCallback((id: string | null) => {
    detailRequest.current++;
    expanded.current = id;
    detailState.current = null;
    setExpandedJobId(id);
    setAttemptsByJob({});
    setApprovalRows([]);
    setObservingAttemptId(null);
    setActivity([]);
    setError(null);
  }, []);

  const readDetail = useCallback(async (id: string) => {
    const request = ++detailRequest.current;
    try {
      const detail = await window.mezair.syncRuntime.getMeshJobDetail(id);
      if (request !== detailRequest.current) return;
      detailState.current = detail.job.state;
      setAttemptsByJob({ [id]: detail.attempts });
      setApprovalRows((rows) => preserveApprovalDecisions(rows, detail.approvals));
      setError(null);
    } catch (err) {
      if (request === detailRequest.current) setError(toErrorMessage(err));
    }
  }, []);

  useEffect(() => {
    const watch = watchMeshView({
      area: 'jobs',
      read: () => window.mezair.syncRuntime.listMeshJobs(),
      accept: (next) => {
        setJobs(next);
        setJobError(null);
        setRefreshedAt(new Date().toLocaleTimeString());
        const id = expanded.current;
        if (!id) return;
        const row = next.find((job) => job.id === id);
        if (!row) expand(null);
        else if (!JOB_TERMINAL.has(row.state) || detailState.current !== row.state)
          void readDetail(id);
      },
      reset: () => {
        setJobs(null);
        setRefreshedAt(null);
        setJobError(null);
        expand(null);
      },
      fail: (err) => setJobError(toErrorMessage(err)),
      interval: (rows, live) =>
        live && rows.every((job) => JOB_TERMINAL.has(job.state)) ? 2 * MESH_CONSISTENCY_MS : 15_000,
    });
    jobWatch.current = watch;
    return () => {
      detailRequest.current++;
      jobWatch.current = null;
      watch.dispose();
    };
  }, [expand, readDetail]);

  useEffect(() => {
    const watch = watchMeshView({
      area: 'handoffs',
      read: () => {
        const fresh = forceHistoryRead.current;
        forceHistoryRead.current = false;
        return window.mezair.syncRuntime.listMeshHandoffs(before, fresh);
      },
      accept: (next) => {
        setPage(next);
        setHistoryError(null);
      },
      reset: () => {
        setCursors([]);
        setPage({ handoffs: [] });
        setHistoryError(null);
      },
      fail: (err) => setHistoryError(toErrorMessage(err)),
      interval: (next, live) =>
        next.handoffs.every(
          (row) =>
            row.activationOutcome || ['completed', 'failed', 'cancelled'].includes(row.state),
        )
          ? 2 * MESH_CONSISTENCY_MS
          : live
            ? 30_000
            : 15_000,
    });
    historyWatch.current = watch;
    return () => {
      historyWatch.current = null;
      watch.dispose();
    };
  }, [before]);

  const refresh = () => {
    setError(null);
    detailState.current = null;
    void jobWatch.current?.refresh();
    forceHistoryRead.current = true;
    void historyWatch.current?.refresh();
  };

  const handleExpand = (jobId: string) => {
    const id = expandedJobId === jobId ? null : jobId;
    expand(id);
    if (id) void readDetail(id);
  };

  const handleCancel = async (jobId: string): Promise<void> => {
    setBusyKey(`cancel:${jobId}`);
    setError(null);
    try {
      await window.mezair.syncRuntime.cancelMeshJob(jobId);
      await jobWatch.current?.refresh();
    } catch (err) {
      setError(toErrorMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleDecide = async (approvalId: string, decision: 'approved' | 'denied') => {
    setBusyKey(`approval:${approvalId}`);
    setError(null);
    try {
      const watch = jobWatch.current;
      const { approval } = await window.mezair.syncRuntime.decideMeshApproval(approvalId, decision);
      if (watch !== jobWatch.current) return;
      if (approval.id === approvalId && approval.jobId === expanded.current) {
        // A detail read started before the acknowledgement must not reopen
        // the controls. Keep any locally decrypted action text on this row.
        detailRequest.current++;
        setApprovalRows((rows) =>
          rows.map((row) =>
            row.id === approvalId && row.state === 'pending'
              ? { ...row, state: approval.state }
              : row,
          ),
        );
      }
      watch?.afterDecision();
    } catch (err) {
      setError(toErrorMessage(err));
    } finally {
      setBusyKey(null);
    }
  };

  // Observe/unobserve the live attempt stream — paired with the IPC
  // subscription the service holds per sender.
  useEffect(() => {
    if (observingAttemptId === null) return;
    setActivity([]);
    const unsubscribe = window.mezair.syncRuntime.observeAttemptActivity(
      observingAttemptId,
      (item) => {
        setActivity((prev) => {
          const next = [...prev, item];
          return next.length > ACTIVITY_TAIL ? next.slice(next.length - ACTIVITY_TAIL) : next;
        });
      },
    );
    return unsubscribe;
  }, [observingAttemptId]);

  // Drop the watch when its attempt is no longer live inside the expanded
  // job — otherwise a poll flipping it terminal (or collapsing the row)
  // would leave a renewing subscription pushing into a hidden pane.
  useEffect(() => {
    if (observingAttemptId === null) return;
    if (expandedJobId === null) {
      setObservingAttemptId(null);
      return;
    }
    const watched = (attemptsByJob[expandedJobId] ?? []).find((a) => a.id === observingAttemptId);
    if (watched === undefined || ATTEMPT_TERMINAL.has(watched.state)) {
      setObservingAttemptId(null);
    }
  }, [observingAttemptId, expandedJobId, attemptsByJob]);

  useEffect(() => {
    activityRef.current?.scrollTo({ top: activityRef.current.scrollHeight });
  }, [activity]);

  const targetLabel = (job: JobSummary): string => {
    if (job.targetEnrollmentId !== undefined) {
      return deviceName(job.targetEnrollmentId);
    }
    if (job.requestedTarget.kind === 'device') {
      return deviceName(job.requestedTarget.enrollmentId);
    }
    return 'auto-placement pending';
  };

  const selfEnrollmentId = devices.find((d) => d.self === true)?.enrollmentId;

  const canDecide = (approval: ApprovalRecord): boolean => {
    if (approval.approverEnrollmentId !== undefined) {
      return approval.approverEnrollmentId === selfEnrollmentId;
    }
    // A worker cannot approve its own request — hide the controls when the
    // pending attempt is running on this device's worker incarnation.
    const attempt = (attemptsByJob[approval.jobId] ?? []).find((a) => a.id === approval.attemptId);
    return attempt?.workerIncarnation !== localWorkerIncarnation;
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-text-tertiary">
          {refreshedAt === null ? 'Loading…' : `Refreshed ${refreshedAt}`}
        </p>
        <button
          type="button"
          onClick={() => void refresh()}
          className="flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-xs text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary"
        >
          <RefreshCw size={12} />
          Refresh
        </button>
      </div>

      {jobs === null ? (
        <p className="flex items-center gap-2 text-sm text-text-tertiary">
          <Loader2 size={14} className="animate-spin motion-reduce:animate-none" /> Loading jobs…
        </p>
      ) : jobs.length === 0 ? (
        <p className="text-sm text-text-tertiary">No remote executions on this account yet.</p>
      ) : (
        <>
          <ul className="space-y-1.5">
            {jobs.map((job) => (
              <li key={job.id} className="rounded-md border border-border">
                <button
                  type="button"
                  onClick={() => void handleExpand(job.id)}
                  aria-expanded={expandedJobId === job.id}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-bg-tertiary/50"
                >
                  {expandedJobId === job.id ? (
                    <ChevronDown size={14} className="shrink-0 text-text-tertiary" />
                  ) : (
                    <ChevronRight size={14} className="shrink-0 text-text-tertiary" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-text-primary">
                      {job.kind} · {job.id.slice(0, 8)}…
                    </span>
                    <span className="block text-xs text-text-tertiary">
                      {deviceName(job.sourceEnrollmentId)} → {targetLabel(job)}
                      {job.placementExplanation ? ` · ${job.placementExplanation}` : ''}
                    </span>
                  </span>
                  <span className={`shrink-0 text-xs ${jobStateTone(job.state)}`}>
                    {jobStateLabel(job.state)}
                  </span>
                </button>

                {expandedJobId === job.id && (
                  <div className="space-y-3 border-t border-border-subtle px-3 py-2.5">
                    {job.stateReason !== undefined && (
                      <p className="text-xs text-text-tertiary">Reason: {job.stateReason}</p>
                    )}
                    {(attemptsByJob[job.id] ?? []).length === 0 ? (
                      <p className="text-xs text-text-tertiary">No attempts yet.</p>
                    ) : (
                      <ul className="space-y-1.5">
                        {(attemptsByJob[job.id] ?? []).map((attempt) => (
                          <li
                            key={attempt.id}
                            className="rounded-md border border-border-subtle bg-bg-primary/50 px-2.5 py-1.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <p className="font-mono text-xs text-text-secondary">
                                attempt {attempt.id.slice(0, 8)}… · {attempt.state}
                              </p>
                              {!ATTEMPT_TERMINAL.has(attempt.state) && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setObservingAttemptId(
                                      observingAttemptId === attempt.id ? null : attempt.id,
                                    )
                                  }
                                  className="flex items-center gap-1 rounded-md border border-border px-2 py-0.5 text-xs text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary"
                                >
                                  {observingAttemptId === attempt.id ? (
                                    <EyeOff size={11} />
                                  ) : (
                                    <Eye size={11} />
                                  )}
                                  {observingAttemptId === attempt.id ? 'Hide' : 'Watch'}
                                </button>
                              )}
                            </div>
                            <p className="mt-0.5 text-xs text-text-tertiary">
                              lease until {new Date(attempt.leaseExpiresAt).toLocaleTimeString()} ·
                              worker {attempt.workerIncarnation.slice(0, 8)}…
                            </p>
                            {observingAttemptId === attempt.id && (
                              <div
                                ref={activityRef}
                                role="log"
                                aria-label="Attempt activity"
                                className="mt-2 max-h-48 overflow-y-auto rounded-md border border-border bg-bg-primary p-2 font-mono text-xs leading-relaxed text-text-secondary"
                              >
                                {activity.length === 0 ? (
                                  <p className="text-text-tertiary">
                                    Listening — durable replay fills history, live frames append…
                                  </p>
                                ) : (
                                  activity.map((item, index) => (
                                    <div key={`${item.sequence}:${index}`}>
                                      {item.gapBefore && (
                                        <p className="my-1 border-y border-dashed border-warning/40 py-0.5 text-center text-xs text-warning">
                                          gap in stream — replay may still be filling it
                                        </p>
                                      )}
                                      <p
                                        className={
                                          item.kind === 'stderr'
                                            ? 'text-error'
                                            : item.kind === 'status'
                                              ? 'text-text-tertiary'
                                              : ''
                                        }
                                      >
                                        {item.text}
                                      </p>
                                    </div>
                                  ))
                                )}
                              </div>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}

                    {approvals.length > 0 && (
                      <ul className="space-y-1.5">
                        {approvals.map((approval) => (
                          <li
                            key={approval.id}
                            className="flex items-center justify-between gap-2 rounded-md border border-warning/40 bg-warning/5 px-2.5 py-1.5"
                          >
                            <div className="min-w-0 text-xs text-text-secondary">
                              <span className="font-medium text-text-primary">
                                {approval.state === 'pending'
                                  ? 'Approval requested'
                                  : approval.state}
                              </span>{' '}
                              · {approval.actionDigest.slice(0, 12)}… · expires{' '}
                              {new Date(approval.expiresAt).toLocaleTimeString()}
                              {approval.details && (
                                <pre className="mt-1 whitespace-pre-wrap break-words text-xs">
                                  {approval.details}
                                </pre>
                              )}
                              {approval.sealedDetails && !approval.details && (
                                <p className="mt-1">
                                  Unlock this job's key to review the requested action.
                                </p>
                              )}
                            </div>
                            {approval.state === 'pending' &&
                              (canDecide(approval) &&
                              (approval.sealedDetails === undefined ||
                                approval.details !== undefined) ? (
                                <span className="flex shrink-0 gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => void handleDecide(approval.id, 'approved')}
                                    disabled={busyKey === `approval:${approval.id}`}
                                    className="flex items-center gap-1 rounded-md bg-success/15 px-2 py-1 text-xs font-medium text-success transition-colors hover:bg-success/25 disabled:opacity-50"
                                  >
                                    <CheckCircle2 size={11} /> Approve
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDecide(approval.id, 'denied')}
                                    disabled={busyKey === `approval:${approval.id}`}
                                    className="flex items-center gap-1 rounded-md bg-error/15 px-2 py-1 text-xs font-medium text-error transition-colors hover:bg-error/25 disabled:opacity-50"
                                  >
                                    <XCircle size={11} /> Deny
                                  </button>
                                </span>
                              ) : (
                                <span className="shrink-0 text-xs text-text-tertiary">
                                  {approval.approverEnrollmentId !== undefined
                                    ? `waiting on ${deviceName(approval.approverEnrollmentId)}`
                                    : "requested by this device's worker"}
                                </span>
                              ))}
                          </li>
                        ))}
                      </ul>
                    )}

                    {!JOB_TERMINAL.has(job.state) && (
                      <button
                        type="button"
                        onClick={() => void handleCancel(job.id)}
                        disabled={
                          busyKey === `cancel:${job.id}` || job.state === 'cancel-requested'
                        }
                        className="flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-xs text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-error disabled:opacity-50"
                      >
                        <Square size={10} className="fill-current" />
                        {job.state === 'cancel-requested'
                          ? 'Stop already requested'
                          : busyKey === `cancel:${job.id}`
                            ? 'Stopping…'
                            : 'Stop job'}
                      </button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
          {jobs.length >= JOB_LIST_LIMIT && (
            <p className="text-xs text-text-tertiary">
              Showing the {JOB_LIST_LIMIT} most recent executions.
            </p>
          )}
        </>
      )}

      {(handoffs.length > 0 || before !== undefined || page.before !== undefined) && (
        <div className="space-y-1.5">
          <p className="text-xs font-medium uppercase tracking-wide text-text-tertiary">
            Session handoffs
          </p>
          <ul className="space-y-1.5">
            {handoffs.map((handoff) => (
              <li key={handoff.id} className="rounded-md border border-border px-3 py-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="min-w-0 text-sm text-text-primary">
                    {deviceName(handoff.sourceEnrollmentId)} →{' '}
                    {deviceName(handoff.targetEnrollmentId)}
                  </p>
                  <span className="shrink-0 text-xs text-text-tertiary">
                    {handoffLabel(handoff.state, handoff.activationOutcome)}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-text-tertiary">
                  session {handoff.sessionId.slice(0, 8)}… · generation{' '}
                  {handoff.targetGeneration ?? handoff.sourceGeneration}
                  {handoff.checkpointInfo !== null &&
                    (handoff.checkpointInfo.sealed
                      ? ' · resumes via sealed checkpoint — no live process migrates'
                      : ` · resumes via ${handoff.checkpointInfo.provider} ${
                          handoff.checkpointInfo.hasMessages
                            ? 'checkpoint import'
                            : 'summary continuation'
                        } — no live process migrates`)}
                </p>
                {handoff.cancelReason !== null && (
                  <p className="mt-0.5 text-xs text-warning">
                    cancelled from {handoff.cancelledFrom}: {handoff.cancelReason}
                  </p>
                )}
              </li>
            ))}
          </ul>
          <div className="flex justify-between gap-2 text-xs text-text-secondary">
            {before !== undefined && (
              <button
                type="button"
                onClick={() => {
                  setPage({ handoffs: [] });
                  setCursors((values) => values.slice(0, -1));
                }}
              >
                Newer handoffs
              </button>
            )}
            {page.before !== undefined && (
              <button
                type="button"
                className="ml-auto"
                onClick={() => {
                  const cursor = page.before;
                  if (cursor === undefined) return;
                  setPage({ handoffs: [] });
                  setCursors((values) => [...values, cursor]);
                }}
              >
                Older handoffs
              </button>
            )}
          </div>
        </div>
      )}

      {(error ?? jobError ?? historyError) !== null && (
        <p role="alert" className="text-xs text-error">
          {error ?? jobError ?? historyError}
        </p>
      )}
    </div>
  );
}
