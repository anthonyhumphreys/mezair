import { randomUUID } from 'node:crypto';
import {
  providerRunActive,
  type ProviderCloudReview,
  type ProviderCloudRun,
  type ProviderCloudSession,
} from '../../shared/provider-cloud.js';
import { checkCli } from './provider-cloud/cli.js';
import { runCli } from './provider-cloud/turn.js';
import { disconnected } from './provider-cloud/devin.js';
import { requireProvider, validateTask } from './provider-cloud/validation.js';

const MAX_OUTPUT = 64 * 1024;
const MAX_RUNS = 24;
const MAX_ACTIVE = 4;

/** One service per webContents. No tasks, session ids, or outputs enter Sync,
 * local thread history, telemetry, or a different window. */
export class ProviderCloudService {
  private reviewEntry?: { value: ProviderCloudReview; expires: number; binding: string };
  private expiry?: ReturnType<typeof setTimeout>;
  private readonly runs: ProviderCloudRun[] = [];
  private readonly active = new Map<string, AbortController>();
  private listing?: AbortController;
  private disposed = false;
  private revision = 0;

  constructor(
    private readonly changed: (workspaceId: string) => void,
    private readonly checkCliLogin = checkCli,
    private readonly execute = runCli,
  ) {}

  async check(value: unknown) {
    const { ready, detail } = await this.checkCliLogin(requireProvider(value));
    return { ready, detail };
  }

  async listDevinSessions(): Promise<ProviderCloudSession[]> {
    if (this.listing) throw new Error('Already loading Devin sessions.');
    const controller = new AbortController();
    this.listing = controller;
    try {
      const login = await this.checkCliLogin('devin');
      if (!login.ready || !login.binding) throw new Error(login.detail);
      let sessions: ProviderCloudSession[] | undefined;
      const result = await this.execute(
        { provider: 'devin', prompt: '' },
        login.binding,
        controller.signal,
        () => {},
        (rows) => {
          sessions = rows;
        },
      );
      if (!sessions) throw new Error(result.detail || 'Could not load Devin sessions.');
      return sessions;
    } finally {
      this.listing = undefined;
    }
  }

  async review(workspaceId: string, raw: unknown): Promise<ProviderCloudReview> {
    const task = validateTask(raw);
    this.clearReview();
    const revision = this.revision;
    const login = await this.checkCliLogin(task.provider);
    if (this.disposed || revision !== this.revision)
      throw new Error('The review changed. Review your task again.');
    if (!login.ready || !login.binding) throw new Error(login.detail);
    const value = { ...task, workspaceId, reviewId: randomUUID() };
    this.reviewEntry = { value, binding: login.binding, expires: Date.now() + 300_000 };
    this.expiry = setTimeout(() => this.clearReview(), 300_000);
    this.expiry.unref();
    return { ...value };
  }

  discard(reviewId: unknown): void {
    if (this.reviewEntry && reviewId === this.reviewEntry.value.reviewId) this.clearReview();
  }

  private clearReview() {
    this.revision++;
    this.reviewEntry = undefined;
    clearTimeout(this.expiry);
  }

  confirm(workspaceId: string, reviewId: unknown): ProviderCloudRun {
    const entry = this.reviewEntry;
    if (
      !entry ||
      reviewId !== entry.value.reviewId ||
      workspaceId !== entry.value.workspaceId ||
      Date.now() >= entry.expires ||
      this.disposed
    )
      throw new Error('Review this task again before sending.');
    if (this.active.size >= MAX_ACTIVE)
      throw new Error('Wait for one of your cloud tasks to finish.');
    const { provider, sessionId, environmentId, prompt } = entry.value;
    if (
      sessionId &&
      this.runs.some(
        (run) =>
          run.provider === provider && run.sessionId === sessionId && providerRunActive(run.status),
      )
    )
      throw new Error('This cloud session already has a task in progress.');
    this.clearReview(); // consume synchronously before spawning or yielding
    const controller = new AbortController();
    const run: ProviderCloudRun = {
      id: randomUUID(),
      workspaceId,
      provider,
      sessionId,
      environmentId,
      startedAt: Date.now(),
      status: 'starting',
      output: '',
    };
    if (this.runs.length >= MAX_RUNS) {
      const index = this.runs.findLastIndex((item) => !providerRunActive(item.status));
      this.runs.splice(index, 1);
    }
    this.runs.unshift(run);
    this.active.set(run.id, controller);
    this.changed(workspaceId);
    void this.execute(
      { provider, sessionId, environmentId, prompt },
      entry.binding,
      controller.signal,
      (session, text) => {
        if (this.disposed || !this.active.has(run.id)) return;
        run.sessionId = session;
        if (!controller.signal.aborted) run.status = 'running';
        if (text) {
          run.output += text;
          if (run.output.length > MAX_OUTPUT) {
            run.output = run.output.slice(-MAX_OUTPUT);
            run.truncated = true;
          }
        }
        this.changed(workspaceId);
      },
    )
      .catch(() => disconnected)
      .then((outcome) => {
        run.status = outcome.status;
        run.detail = outcome.detail;
        this.active.delete(run.id);
        if (!this.disposed) this.changed(workspaceId);
      });
    return { ...run };
  }

  list(workspaceId: string): ProviderCloudRun[] {
    return this.runs.filter((run) => run.workspaceId === workspaceId).map((run) => ({ ...run }));
  }

  stop(workspaceId: string, runId: unknown): void {
    const run = this.runs.find((item) => item.workspaceId === workspaceId && item.id === runId);
    if (!run || run.provider === 'claude' || !this.active.has(run.id))
      throw new Error('This task cannot be interrupted.');
    run.status = 'stopping';
    this.active.get(run.id)?.abort();
    this.changed(workspaceId);
  }

  dispose(): void {
    this.disposed = true;
    this.clearReview();
    this.listing?.abort();
    for (const request of this.active.values()) request.abort();
    this.runs.length = 0;
  }
}
