import { CloudDraftActions } from './CloudDraftActions';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Cloud, X } from 'lucide-react';
import type { AgentProvider } from '../../../shared/types';
import {
  MAX_PROVIDER_TASK,
  PROVIDER_CLOUD_NAMES,
  providerRunActive,
  type ProviderCloud,
  type ProviderCloudReview,
  type ProviderCloudRun,
  type ProviderCloudSession,
  type ProviderRunStatus,
} from '../../../shared/provider-cloud';
import { GrokCloudPanel } from '../settings/GrokCloudPanel';
import { Button } from '../ui';

const names = { ...PROVIDER_CLOUD_NAMES, grok: 'Grok Build Cloud' };
type Destination = keyof typeof names;
const field =
  'w-full rounded-lg border border-border bg-bg-primary px-3 py-2 text-sm text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70';
const statuses: Record<ProviderRunStatus, string> = {
  starting: 'Starting',
  running: 'Running',
  stopping: 'Requesting stop',
  completed: 'Completed',
  failed: 'Failed',
  unknown: 'Outcome unknown',
  cancelled: 'Cancelled',
  queued: 'Queued',
};

function describe(error: unknown): string {
  return error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    : 'Could not reach the cloud provider.';
}

interface Props {
  workspaceId: string;
  modelProvider: AgentProvider;
  draft: string;
  exchange?: import('./cloud-exchange').CloudExchange;
  onClose: () => void;
  appendReply?: (source: string, text: string) => void;
}

export function ProviderCloudDialog({
  workspaceId,
  modelProvider,
  draft,
  exchange,
  onClose,
  appendReply,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [legacyConnected, setLegacyConnected] = useState(false);
  const [provider, setProvider] = useState<Destination>(
    modelProvider === 'cursor'
      ? 'grok'
      : modelProvider === 'devin' || modelProvider === 'claude'
        ? modelProvider
        : 'codex',
  );
  const [runs, setRuns] = useState<ProviderCloudRun[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [drafts, setDrafts] = useState<Partial<Record<ProviderCloud, string>>>({});
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    let disposed = false;
    void window.mezair.cloudAgentSettings.get().then(
      (snapshot) => {
        if (!disposed)
          setLegacyConnected(
            snapshot.providers.some((p) => p.provider === 'cursor' && p.connected),
          );
      },
      () => {}, // A separate Grok key remains usable.
    );
    const api = window.mezair.providerCloud;
    let request = 0;
    const refresh = (id: string) => {
      if (id !== workspaceId) return;
      const current = ++request;
      void api.runs(id).then(
        (rows) => {
          if (!disposed && request === current) {
            setRuns(rows);
            setLoadError(false);
          }
        },
        () => {
          if (!disposed && request === current) setLoadError(true);
        },
      );
    };
    const detach = api.onChange(refresh);
    refresh(workspaceId);
    return () => {
      disposed = true;
      detach();
      element.close();
    };
  }, [workspaceId]);
  return createPortal(
    <dialog
      ref={dialog}
      aria-labelledby="provider-cloud-title"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      className="m-auto max-h-[90vh] w-[min(94vw,42rem)] overflow-hidden rounded-xl bg-bg-secondary text-text-primary shadow-xl backdrop:bg-black/50"
    >
      <div className="flex max-h-[90vh] flex-col">
        <div className="shrink-0 border-b border-border-subtle px-5 pt-4">
          <div className="flex items-center justify-between gap-3">
            <h2
              id="provider-cloud-title"
              className="flex items-center gap-2 text-base font-semibold"
            >
              <Cloud size={18} aria-hidden="true" /> Provider cloud sessions
            </h2>
            <Button
              variant="ghost"
              size="sm"
              aria-label="Close cloud sessions"
              disabled={busy}
              onClick={onClose}
            >
              <X size={16} />
            </Button>
          </div>
          <p className="mt-1 max-w-prose text-xs leading-5 text-text-secondary">
            The provider runs the task under its own permissions and billing. Your chat, files and
            access settings stay here.
          </p>
          <div className="mt-3 flex flex-wrap gap-x-3" role="group" aria-label="Cloud provider">
            {(Object.keys(names) as Destination[]).map((key) => {
              const count = runs.filter(
                (run) => run.provider === key && providerRunActive(run.status),
              ).length;
              return (
                <button
                  key={key}
                  type="button"
                  disabled={busy}
                  aria-pressed={provider === key}
                  onClick={() => setProvider(key)}
                  className={
                    'border-b-2 px-1 py-2 text-xs font-medium focus-visible:outline-offset-2 ' +
                    (provider === key
                      ? 'border-accent text-text-primary'
                      : 'border-transparent text-text-secondary hover:text-text-primary')
                  }
                >
                  {names[key]}
                  {count > 0 && (
                    <span aria-label={count + ' active'} className="ml-1.5 text-info">
                      {count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
        <div key={provider} className="space-y-4 overflow-y-auto px-5 py-4 text-sm">
          {provider === 'grok' ? (
            <GrokCloudPanel
              legacyConnected={legacyConnected}
              onBusyChange={setBusy}
              appendReply={appendReply}
              draft={draft}
              exchange={exchange}
            />
          ) : (
            <>
              {loadError && (
                <p role="alert" className="text-xs text-error">
                  Could not refresh recent tasks. Reopen this window before sending again.
                </p>
              )}
              <CloudTask
                provider={provider}
                workspaceId={workspaceId}
                draft={draft}
                exchange={exchange}
                runs={runs.filter((run) => run.provider === provider)}
                prompt={drafts[provider] ?? ''}
                setPrompt={(prompt) =>
                  setDrafts((previous) => ({ ...previous, [provider]: prompt }))
                }
                busy={busy}
                setBusy={setBusy}
                appendReply={appendReply}
              />
            </>
          )}
        </div>
      </div>
    </dialog>,
    document.body,
  );
}

function CloudTask({
  provider,
  workspaceId,
  draft,
  exchange,
  runs,
  prompt,
  setPrompt,
  busy,
  setBusy,
  appendReply,
}: {
  provider: ProviderCloud;
  runs: ProviderCloudRun[];
  prompt: string;
  setPrompt: (value: string) => void;
  busy: boolean;
  setBusy: (value: boolean) => void;
} & Pick<Props, 'workspaceId' | 'draft' | 'exchange' | 'appendReply'>) {
  const api = window.mezair.providerCloud;
  const [connection, setConnection] = useState<{ ready: boolean; detail: string }>();
  const [reload, setReload] = useState(0);
  const [resume, setResume] = useState(provider === 'claude');
  const [sessionId, setSessionId] = useState('');
  const [environmentId, setEnvironmentId] = useState('');
  const [sessions, setSessions] = useState<ProviderCloudSession[]>();
  const [review, setReview] = useState<ProviderCloudReview>();
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<string>();
  const [confirmStop, setConfirmStop] = useState<string>();
  const input = useRef<HTMLTextAreaElement>(null);
  const [composing, setComposing] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const compose = (id?: string) => {
    setComposing(true);
    setResume(!!id || provider === 'claude');
    setSessionId(id ?? '');
    setEnvironmentId('');
    setError('');
    requestAnimationFrame(() => input.current?.focus());
  };
  const pending = useRef(false);
  const run = runs.find((row) => row.id === selected) ?? runs[0];
  useEffect(() => {
    let current = true;
    void api.check(provider).then(
      (value) => {
        if (current) setConnection(value);
      },
      () => {
        if (current) setConnection({ ready: false, detail: 'Could not check the local CLI.' });
      },
    );
    return () => {
      current = false;
    };
  }, [api, provider, reload]);
  useEffect(() => {
    if (!review) return;
    heading.current?.focus();
    return () => {
      void api.discard(review.reviewId).catch(() => {});
    };
  }, [api, review]);

  async function perform(action: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (cause) {
      setError(describe(cause));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  if (review) {
    return (
      <section aria-label="Review cloud task" className="space-y-3">
        <h3 ref={heading} tabIndex={-1} className="font-semibold outline-none">
          {review.sessionId ? 'Continue in ' : 'Start a task in '}
          {names[provider]}
        </h3>
        <p className="break-all text-xs text-text-secondary">
          {review.sessionId
            ? 'Session ' + review.sessionId
            : review.environmentId
              ? 'Saved environment ' + review.environmentId
              : 'New session in the provider’s default environment'}
        </p>
        <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-bg-primary p-3 font-sans text-sm leading-6">
          {review.prompt}
        </pre>
        <p className="text-xs leading-5 text-text-secondary">
          This text goes to the account signed in through the {provider} CLI, outside encrypted
          Sync. The agent may change files in its cloud environment. Check your CLI account and
          usage limits before sending.
        </p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => setReview(undefined)}
          >
            Edit task
          </Button>
          <Button
            size="sm"
            disabled={busy}
            onClick={() =>
              void perform(async () => {
                try {
                  const started = await api.confirm(workspaceId, review.reviewId);
                  setSelected(started.id);
                  setPrompt('');
                  setComposing(false);
                } finally {
                  setReview(undefined);
                }
              })
            }
          >
            {busy ? 'Sending…' : 'Send to ' + names[provider]}
          </Button>
        </div>
      </section>
    );
  }
  return (
    <>
      <div className="flex items-center justify-between gap-3 text-xs">
        <p role="status" className="text-text-secondary">
          {connection?.detail ?? 'Checking the local CLI…'}
        </p>
        {connection && (
          <Button
            variant="ghost"
            size="sm"
            className="shrink-0"
            disabled={busy}
            onClick={() => {
              setConnection(undefined);
              setSessions(undefined);
              setReload((n) => n + 1);
            }}
          >
            Check again
          </Button>
        )}
      </div>
      {runs.length > 0 && run && (
        <section className="space-y-2 border-b border-border-subtle pb-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex min-w-0 items-center gap-2">
              <span className="shrink-0 font-semibold">Recent tasks</span>
              <select
                className="min-w-0 max-w-72 rounded-md bg-bg-primary px-2 py-1.5"
                value={run.id}
                onChange={(event) => {
                  setSelected(event.target.value);
                  setConfirmStop(undefined);
                }}
              >
                {runs.map((row) => (
                  <option key={row.id} value={row.id}>
                    {new Date(row.startedAt).toLocaleTimeString()} ·{' '}
                    {row.sessionId?.slice(-8) ?? statuses[row.status]}
                  </option>
                ))}
              </select>
            </label>
            <span
              role="status"
              className={
                run.status === 'failed' || run.status === 'unknown'
                  ? 'text-warning'
                  : 'text-text-secondary'
              }
            >
              {statuses[run.status]}
            </span>
          </div>
          {run.sessionId && (
            <p className="select-text break-all font-mono text-text-secondary">{run.sessionId}</p>
          )}
          {run.detail && <p className="leading-5 text-text-secondary">{run.detail}</p>}
          {run.output && (
            <pre
              tabIndex={0}
              className="max-h-44 select-text overflow-auto whitespace-pre-wrap break-words rounded-lg bg-bg-primary p-3 font-sans text-sm leading-6"
            >
              {run.truncated ? 'Earlier output omitted.\n' : ''}
              {run.output}
            </pre>
          )}
          <div className="flex flex-wrap gap-1">
            {providerRunActive(run.status) &&
              provider !== 'claude' &&
              (confirmStop === run.id ? (
                <>
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={busy}
                    onClick={() =>
                      void perform(async () => {
                        await api.stop(workspaceId, run.id);
                        setConfirmStop(undefined);
                      })
                    }
                  >
                    Confirm stop request
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setConfirmStop(undefined)}>
                    Keep running
                  </Button>
                </>
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy || run.status === 'stopping'}
                  onClick={() => setConfirmStop(run.id)}
                >
                  Request stop
                </Button>
              ))}
            {connection?.ready && !composing && !prompt && (
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => compose()}>
                {provider === 'claude' ? 'Choose another session' : 'New task'}
              </Button>
            )}
            {connection?.ready && !providerRunActive(run.status) && run.sessionId && (
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => compose(run.sessionId)}
              >
                Follow up
              </Button>
            )}
            {appendReply && run.output && run.status === 'completed' && !run.truncated && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => appendReply(names[provider], run.output)}
              >
                Append reply to chat draft
              </Button>
            )}
          </div>
          <p className="text-text-tertiary">
            Recent tasks stay in this workspace window. Closing this dialog leaves them running.
          </p>
        </section>
      )}
      {error && (
        <p role="alert" className="text-xs text-error">
          {error}
        </p>
      )}
      {connection?.ready && (!run || composing || prompt) && (
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            void perform(async () =>
              setReview(
                await api.review(workspaceId, {
                  provider,
                  prompt,
                  sessionId: resume ? sessionId.trim() : undefined,
                  environmentId:
                    !resume && provider === 'codex' ? environmentId.trim() || undefined : undefined,
                }),
              ),
            );
          }}
        >
          {provider !== 'claude' ? (
            <label className="flex items-center gap-3 text-xs font-medium">
              Destination
              <select
                className="rounded-lg border border-border bg-bg-primary px-2 py-1.5"
                value={resume ? 'resume' : 'new'}
                disabled={busy}
                onChange={(event) => {
                  setResume(event.target.value === 'resume');
                  setError('');
                }}
              >
                <option value="new">New cloud session</option>
                <option value="resume">Existing cloud session</option>
              </select>
            </label>
          ) : (
            <p className="text-xs leading-5 text-text-secondary">
              Queue a message in an existing session. Start new sessions and follow their progress
              in Claude Code on the web.
            </p>
          )}
          {resume && (
            <>
              <label className="grid gap-1 text-xs font-medium">
                {provider === 'codex'
                  ? 'Cloud thread UUID'
                  : provider === 'claude'
                    ? 'Session ID (session_… or cse_…)'
                    : 'Devin session ID'}
                <input
                  required
                  className={field}
                  value={sessionId}
                  spellCheck={false}
                  autoComplete="off"
                  maxLength={160}
                  disabled={busy}
                  onChange={(event) => setSessionId(event.target.value)}
                />
              </label>
              {provider === 'devin' && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      void perform(async () => setSessions(await api.listDevinSessions()))
                    }
                  >
                    Load recent sessions
                  </Button>
                  {sessions &&
                    (sessions.length === 0 ? (
                      <span className="text-xs text-text-secondary">No sessions returned.</span>
                    ) : (
                      <select
                        aria-label="Recent Devin sessions"
                        className="max-w-full rounded-lg bg-bg-primary px-2 py-1.5 text-xs"
                        value={sessionId}
                        disabled={busy}
                        onChange={(event) => setSessionId(event.target.value)}
                      >
                        <option value="">Select a session</option>
                        {sessions.map((row) => (
                          <option key={row.id} value={row.id}>
                            {row.title || row.id}
                          </option>
                        ))}
                      </select>
                    ))}
                </div>
              )}
            </>
          )}
          {!resume && provider === 'codex' && (
            <label className="grid gap-1 text-xs font-medium">
              Saved environment ID (optional)
              <input
                className={field}
                value={environmentId}
                disabled={busy}
                placeholder="Provider default"
                spellCheck={false}
                autoComplete="off"
                maxLength={160}
                onChange={(event) => setEnvironmentId(event.target.value)}
              />
            </label>
          )}
          <div>
            <div className="mb-1 flex flex-wrap items-center justify-between">
              <label htmlFor="provider-task" className="text-xs font-medium">
                Task for {names[provider]}
              </label>
              <CloudDraftActions
                draft={draft}
                exchange={exchange}
                limit={MAX_PROVIDER_TASK}
                value={prompt}
                busy={busy}
                change={(text) => {
                  setPrompt(text);
                  input.current?.focus();
                }}
              />
            </div>
            <textarea
              id="provider-task"
              ref={input}
              className={field + ' min-h-24 resize-y'}
              required
              disabled={busy}
              maxLength={MAX_PROVIDER_TASK}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-text-secondary">Only the text you review is sent.</p>
            <Button
              size="sm"
              type="submit"
              disabled={busy || !prompt.trim() || (resume && !sessionId.trim())}
            >
              {busy ? 'Checking…' : 'Review task'}
            </Button>
          </div>
        </form>
      )}
    </>
  );
}
