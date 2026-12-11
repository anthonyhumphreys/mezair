import { CloudDraftActions } from '../chat/CloudDraftActions';
import { useEffect, useRef, useState } from 'react';
import { activeGrokCloudRun } from '../../../shared/grok-cloud';
import type { GrokCloudAgent, GrokCloudRun } from '../../../shared/grok-cloud';

export function GrokCloudPanel({
  legacyConnected,
  onBusyChange,
  draft,
  exchange,
  appendReply,
}: {
  legacyConnected: boolean;
  draft?: string;
  exchange?: import('../chat/cloud-exchange').CloudExchange;
  appendReply?: (source: string, text: string) => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [key, setKey] = useState('');
  const [hasKey, setHasKey] = useState(false);
  const [agents, setAgents] = useState<GrokCloudAgent[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState<GrokCloudAgent>();
  const [runs, setRuns] = useState<GrokCloudRun[]>([]);
  const [prompt, setPrompt] = useState('');
  const [repository, setRepository] = useState('');
  const [launchTask, setLaunchTask] = useState('');
  const [launchConfirmation, setLaunchConfirmation] = useState(false);
  const launchRequest = useRef<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const operation = useRef(false);
  const currentWatch = useRef<string | undefined>(undefined);
  const [watching, setWatching] = useState(false);
  const [liveText, setLiveText] = useState('');
  const [liveStatus, setLiveStatus] = useState('');
  const [problem, setProblem] = useState('');
  const [notice, setNotice] = useState('');
  const [stopConfirmation, setStopConfirmation] = useState<string>();
  const api = window.mezair.grokCloud;
  const latest = runs[0];
  const active = latest ? activeGrokCloudRun(liveStatus || latest.status) : false;

  useEffect(() => {
    let mounted = true;
    void api
      .hasKey()
      .then((saved) => {
        if (mounted) setHasKey(saved);
      })
      .catch(() => {
        if (mounted) setProblem('Could not load Grok Build Cloud settings.');
      });
    return () => {
      mounted = false;
    };
  }, [api]);

  useEffect(() => {
    const detach = api.onUpdate((update) => {
      if (currentWatch.current !== update.watchId) return;
      if (update.text !== undefined) setLiveText(update.text);
      if (update.status !== undefined) setLiveStatus(update.status);
      if (update.error) setProblem(update.error);
      if (update.finished) {
        currentWatch.current = undefined;
        setWatching(false);
      }
    });
    return () => {
      detach();
      const id = currentWatch.current;
      currentWatch.current = undefined;
      if (id) void api.unwatch(id).catch(() => undefined);
    };
  }, [api]);

  function stopWatch(clear = false) {
    const id = currentWatch.current;
    currentWatch.current = undefined;
    setWatching(false);
    if (clear) {
      setLiveStatus('');
      setLiveText('');
    }
    if (id) void api.unwatch(id).catch(() => undefined);
  }

  async function perform(action: () => Promise<void>) {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    onBusyChange?.(true);
    setProblem('');
    setNotice('');
    try {
      await action();
    } catch (error) {
      setProblem(
        error instanceof Error
          ? error.message
          : 'Grok Build Cloud could not complete this request.',
      );
    } finally {
      operation.current = false;
      setBusy(false);
      onBusyChange?.(false);
    }
  }

  function reset() {
    stopWatch(true);
    setAgents([]);
    setCursor(undefined);
    setSelected(undefined);
    setRuns([]);
    setLoaded(false);
    setStopConfirmation(undefined);
    setPrompt('');
    setLaunchConfirmation(false);
  }

  function refreshAgents(next?: string) {
    void perform(async () => {
      if (!next) reset();
      const page = await api.list(next);
      setAgents((previous) =>
        next
          ? [...new Map([...previous, ...page.agents].map((agent) => [agent.id, agent])).values()]
          : page.agents,
      );
      setCursor(page.nextCursor);
      setLoaded(true);
    });
  }

  return (
    <section className="space-y-3" aria-labelledby="grok-build-cloud-title">
      <div>
        <h4 id="grok-build-cloud-title" className="text-sm font-medium text-text-primary">
          Grok Build Cloud
        </h4>
        <p className="text-xs text-text-secondary">
          Open agents managed by Grok Build without starting a Mezair worker. Messages may use your
          Grok Build allowance and change the agent’s repository.
        </p>
      </div>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void perform(async () => {
            await api.saveKey(key);
            setKey('');
            setHasKey(true);
            reset();
            setNotice('Cloud key saved. Load agents to check access.');
          });
        }}
      >
        <label className="grid gap-1 text-xs text-text-secondary">
          Grok Build Cloud key (Run agents)
          <input
            className="rounded border border-border bg-bg-primary p-1"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={key}
            maxLength={4096}
            onChange={(event) => setKey(event.target.value)}
            disabled={busy}
          />
        </label>
        <button
          type="submit"
          disabled={busy || !key.trim()}
          className="rounded border border-border px-2 py-1 text-xs disabled:opacity-50"
        >
          {hasKey ? 'Replace saved Cloud key' : 'Save Cloud key'}
        </button>
        {hasKey && (
          <button
            type="button"
            disabled={busy}
            className="rounded border border-border px-2 py-1 text-xs disabled:opacity-50"
            onClick={() =>
              void perform(async () => {
                await api.clearKey();
                setHasKey(false);
                setKey('');
                reset();
                setNotice(
                  'Cloud key removed from Mezair. Existing Grok Build runs were not stopped.',
                );
              })
            }
          >
            Remove saved Cloud key
          </button>
        )}
      </form>
      {legacyConnected && !hasKey && (
        <p className="text-xs text-text-secondary">
          You can try the existing Cursor SDK connection. If it lacks Run agents permission, save a
          separate Cloud key above. This does not replace your worker credential.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy || (!hasKey && !legacyConnected)}
          className="rounded border border-border px-2 py-1 text-xs disabled:opacity-50"
          onClick={() => refreshAgents()}
        >
          Load Grok Build agents
        </button>
        {loaded && agents.length === 0 && (
          <span className="text-xs text-text-secondary">No agents found for this account.</span>
        )}
        {agents.length > 0 && (
          <label className="flex items-center gap-2 text-xs text-text-secondary">
            Agent
            <select
              value={selected?.id ?? ''}
              disabled={busy}
              className="max-w-64 rounded border border-border bg-bg-primary p-1"
              onChange={(event) => {
                const agent = agents.find(({ id }) => id === event.target.value);
                stopWatch(true);
                setSelected(agent);
                setRuns([]);
                setPrompt('');
                setStopConfirmation(undefined);
                if (agent) void perform(async () => setRuns(await api.runs(agent.id)));
              }}
            >
              <option value="">Choose an existing agent</option>
              {agents.map((agent) => (
                <option value={agent.id} key={agent.id}>
                  {agent.name} ({agent.status})
                </option>
              ))}
            </select>
          </label>
        )}
        {cursor && (
          <button
            type="button"
            disabled={busy}
            className="rounded border border-border px-2 py-1 text-xs disabled:opacity-50"
            onClick={() => refreshAgents(cursor)}
          >
            Load more agents
          </button>
        )}
        {selected && (
          <button
            type="button"
            disabled={busy}
            className="rounded border border-border px-2 py-1 text-xs disabled:opacity-50"
            onClick={() =>
              void perform(async () => {
                stopWatch(true);
                setStopConfirmation(undefined);
                setRuns(await api.runs(selected.id));
              })
            }
          >
            Refresh runs
          </button>
        )}
      </div>
      {loaded && (
        <details className="rounded border border-border p-2 text-xs text-text-secondary">
          <summary>Start a new GitHub run</summary>
          <div className="mt-2 grid gap-2">
            <label className="grid gap-1">
              Repository URL
              <input
                className="rounded border border-border bg-bg-primary p-1"
                type="url"
                autoComplete="off"
                value={repository}
                disabled={busy}
                maxLength={300}
                onChange={(event) => {
                  setRepository(event.target.value);
                  setLaunchConfirmation(false);
                  launchRequest.current = undefined;
                }}
              />
            </label>
            <label className="grid gap-1">
              Task
              <textarea
                className="min-h-16 rounded border border-border bg-bg-primary p-1"
                value={launchTask}
                disabled={busy}
                maxLength={8000}
                onChange={(event) => {
                  setLaunchTask(event.target.value);
                  setLaunchConfirmation(false);
                  launchRequest.current = undefined;
                }}
              />
            </label>
            <CloudDraftActions
              draft={draft}
              exchange={exchange}
              limit={8000}
              value={launchTask}
              busy={busy}
              change={(text) => {
                setLaunchTask(text);
                setLaunchConfirmation(false);
                launchRequest.current = undefined;
              }}
            />
            <p>
              Check the billing account and execution settings in the Grok Build dashboard. Mezair
              does not choose an execution target. The run can push a new branch. Mezair does not
              request a pull request or a push to the default branch.
            </p>
            {!launchConfirmation ? (
              <button
                type="button"
                disabled={busy || !repository.trim() || !launchTask.trim()}
                className="w-fit rounded border border-border px-2 py-1 disabled:opacity-50"
                onClick={() => setLaunchConfirmation(true)}
              >
                Review launch…
              </button>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  className="rounded border border-border px-2 py-1 disabled:opacity-50"
                  onClick={() =>
                    void perform(async () => {
                      setLaunchConfirmation(false);
                      launchRequest.current ??= crypto.randomUUID();
                      const result = await api.launch(
                        repository.trim(),
                        launchTask,
                        launchRequest.current,
                      );
                      const agent = {
                        id: result.agentId,
                        name: repository.trim().split('/').filter(Boolean).at(-1) ?? 'New agent',
                        status: 'ACTIVE',
                      };
                      stopWatch(true);
                      setAgents((previous) => [
                        agent,
                        ...previous.filter(({ id }) => id !== agent.id),
                      ]);
                      setSelected(agent);
                      setRuns([{ id: result.runId, status: 'CREATING' }]);
                      setLaunchTask('');
                      launchRequest.current = undefined;
                      setNotice('Grok Build accepted the new run.');
                    })
                  }
                >
                  Confirm Grok Build launch
                </button>
                <button type="button" disabled={busy} onClick={() => setLaunchConfirmation(false)}>
                  Go back
                </button>
              </div>
            )}
          </div>
        </details>
      )}
      {selected && latest && (
        <div className="space-y-2">
          <p className="text-xs text-text-primary">
            Latest run: <strong>{liveStatus || latest.status}</strong>
          </p>
          {(liveText || latest.result) && (
            <p className="max-h-52 overflow-auto whitespace-pre-wrap break-words rounded border border-border p-2 text-xs text-text-secondary">
              {liveText || latest.result}
            </p>
          )}
          {appendReply &&
            latest.status === 'FINISHED' &&
            latest.result &&
            latest.result.length < 65536 && (
              <button
                type="button"
                disabled={busy}
                className="rounded px-2 py-1 text-xs hover:bg-bg-tertiary"
                onClick={() => appendReply('Grok Build Cloud', latest.result!)}
              >
                Append reply to chat draft
              </button>
            )}
          <button
            type="button"
            disabled={busy}
            className="rounded border border-border px-2 py-1 text-xs disabled:opacity-50"
            onClick={() => {
              if (watching) {
                stopWatch();
                return;
              }
              const id = crypto.randomUUID();
              currentWatch.current = id;
              setLiveText('');
              setLiveStatus('');
              setWatching(true);
              setProblem('');
              void api.watch(selected.id, latest.id, id).catch(() => {
                if (currentWatch.current !== id) return;
                stopWatch();
                setProblem('Could not start live output. Refresh the run first.');
              });
            }}
          >
            {watching ? 'Stop watching (keep run going)' : 'Watch run output'}
          </button>
          {runs.length > 1 && (
            <details className="text-xs text-text-secondary">
              <summary>Earlier runs</summary>
              <ul className="mt-1 space-y-1">
                {runs.slice(1).map((run) => (
                  <li key={run.id}>
                    {run.status} ({run.id})
                  </li>
                ))}
              </ul>
            </details>
          )}
          <label className="grid gap-1 text-xs text-text-secondary">
            Message to {selected.name}
            <textarea
              className="min-h-16 rounded border border-border bg-bg-primary p-1"
              value={prompt}
              disabled={busy}
              maxLength={8000}
              onChange={(event) => setPrompt(event.target.value)}
            />
          </label>
          <button
            type="button"
            disabled={
              busy || !prompt.trim() || (selected.status !== 'ACTIVE' && selected.status !== 'IDLE')
            }
            className="mr-2 rounded border border-border px-2 py-1 text-xs disabled:opacity-50"
            onClick={() =>
              void perform(async () => {
                setStopConfirmation(undefined);
                const result = await api.send(selected.id, prompt, active ? 'steer' : 'follow-up');
                stopWatch(true);
                setPrompt('');
                setNotice(
                  result.delivery === 'queued'
                    ? 'Queued for the next run.'
                    : result.delivery === 'steered'
                      ? 'Sent to the running agent.'
                      : 'Follow-up accepted.',
                );
                try {
                  setRuns(await api.runs(selected.id));
                } catch {
                  setProblem(
                    'Grok Build accepted the message, but runs could not refresh. Do not resend it.',
                  );
                }
              })
            }
          >
            {active ? 'Steer run (may queue)' : 'Send follow-up'}
          </button>
          {active && stopConfirmation !== latest.id && (
            <button
              type="button"
              disabled={busy}
              className="rounded border border-border px-2 py-1 text-xs disabled:opacity-50"
              onClick={() => setStopConfirmation(latest.id)}
            >
              Stop this run…
            </button>
          )}
          {active && stopConfirmation === latest.id && (
            <span className="inline-flex flex-wrap items-center gap-2 text-xs text-text-secondary">
              Stopping will not undo any changes.
              <button
                type="button"
                disabled={busy}
                className="rounded border border-border px-2 py-1 disabled:opacity-50"
                onClick={() =>
                  void perform(async () => {
                    setStopConfirmation(undefined);
                    await api.cancel(selected.id, latest.id);
                    setNotice('Grok Build accepted the stop request.');
                    try {
                      setRuns(await api.runs(selected.id));
                    } catch {
                      setProblem('Stop was accepted, but runs could not refresh.');
                    }
                  })
                }
              >
                Confirm stop run
              </button>
              <button type="button" disabled={busy} onClick={() => setStopConfirmation(undefined)}>
                Keep running
              </button>
            </span>
          )}
        </div>
      )}
      {selected && !latest && !busy && !problem && (
        <p className="text-xs text-text-secondary">No recent runs.</p>
      )}
      {busy && (
        <p role="status" className="text-xs text-text-secondary">
          Checking Grok Build Cloud…
        </p>
      )}
      {notice && (
        <p role="status" className="text-xs text-text-secondary">
          {notice}
        </p>
      )}
      {problem && (
        <p role="alert" className="text-xs text-error">
          {problem}
        </p>
      )}
    </section>
  );
}
