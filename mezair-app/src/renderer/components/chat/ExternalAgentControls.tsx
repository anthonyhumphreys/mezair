import { useEffect, useState } from 'react';
import { Plug } from 'lucide-react';
import type {
  ExternalAgentAnswer,
  ExternalAgentConnection,
  ExternalAgentThreadStatus,
} from '../../../shared/ag-ui';
import { Button, Dialog } from '../ui';

const fieldClass =
  'w-full rounded-lg border border-border bg-bg-primary px-3 py-2 text-sm text-text-primary';

export function ExternalAgentLauncher({
  onOpenThread,
}: {
  onOpenThread: (connectionId: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        aria-label="Connect AG-UI agent"
        title="Connect AG-UI agent"
        onClick={() => setOpen(true)}
      >
        <Plug size={14} aria-hidden="true" />
        <span className="hidden @min-[74rem]/thread:inline">Connect AG-UI agent</span>
      </Button>
      {open && <ConnectionForm onClose={() => setOpen(false)} onOpenThread={onOpenThread} />}
    </>
  );
}

function ConnectionForm({
  onClose,
  onOpenThread,
}: {
  onClose: () => void;
  onOpenThread: (connectionId: string) => Promise<void>;
}) {
  const [connections, setConnections] = useState<ExternalAgentConnection[]>([]);
  const [connectionId, setConnectionId] = useState('');
  const [name, setName] = useState('');
  const [endpoint, setEndpoint] = useState('');
  const [token, setToken] = useState('');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let current = true;
    void window.mezair.externalAgent
      .list()
      .then((rows) => {
        if (current) setConnections(rows);
      })
      .catch(() => {
        if (current) setError('Could not load external agents.');
      });
    return () => {
      current = false;
    };
  }, []);

  async function start() {
    setWorking(true);
    setError(undefined);
    try {
      const connection =
        connectionId ||
        (
          await window.mezair.externalAgent.add({
            name,
            endpoint,
            token: token || undefined,
          })
        ).id;
      await onOpenThread(connection);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not start the external agent chat.');
      setWorking(false);
    }
  }

  return (
    <Dialog
      open
      onClose={working ? () => {} : onClose}
      title="Connect an AG-UI agent"
      description="The configured endpoint receives the messages in this thread. Repository files, workspace context, and Mezair tools are excluded."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={working}>
            Cancel
          </Button>
          <Button
            disabled={working || (!connectionId && (!name.trim() || !endpoint.trim()))}
            onClick={() => void start()}
          >
            Start chat
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {connections.length > 0 && (
          <label className="block text-sm">
            Connection
            <select
              className={fieldClass}
              value={connectionId}
              onChange={(event) => setConnectionId(event.target.value)}
            >
              <option value="">Add an agent</option>
              {connections.map(({ id, name, endpoint }) => (
                <option key={id} value={id}>
                  {name} · {endpoint}
                </option>
              ))}
            </select>
          </label>
        )}
        {!connectionId && (
          <>
            <label className="block text-sm">
              Name
              <input
                className={fieldClass}
                value={name}
                maxLength={100}
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <label className="block text-sm">
              AG-UI endpoint
              <input
                className={fieldClass}
                type="url"
                placeholder="https://agent.example.com/run"
                value={endpoint}
                onChange={(event) => setEndpoint(event.target.value)}
              />
            </label>
            <label className="block text-sm">
              Bearer token (optional)
              <input
                className={fieldClass}
                type="password"
                autoComplete="off"
                value={token}
                onChange={(event) => setToken(event.target.value)}
              />
            </label>
          </>
        )}
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}

export function ExternalAgentInterrupts({
  interrupts,
  busy,
  onAnswer,
}: {
  interrupts: ExternalAgentThreadStatus['interrupts'];
  busy: boolean;
  onAnswer: (answers: ExternalAgentAnswer[]) => Promise<void>;
}) {
  const [values, setValues] = useState(() => new Map<string, string>());
  const updateValue = (id: string, value: string) => {
    setValues((previous) => new Map(previous).set(id, value));
  };
  const [error, setError] = useState<string>();

  function submit() {
    setError(undefined);
    try {
      const answers = interrupts.map(({ id, kind }) => {
        const value = values.get(id);
        if (value === undefined) throw new Error('A response is required.');
        if (value === 'cancelled') return { id, cancelled: true };
        return { id, answer: kind === 'approval' ? value === 'approve' : JSON.parse(value) };
      });
      void onAnswer(answers);
    } catch {
      setError('Enter a valid JSON response for each question.');
    }
  }

  if (!interrupts.length) return null;
  return (
    <form
      className="mx-auto mb-3 w-full max-w-3xl space-y-2 rounded-xl border border-border bg-bg-secondary p-3"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <p className="text-sm font-medium">External agent requests</p>
      {interrupts.map(({ id, question, kind, expiresAt, responseSchema }) => (
        <fieldset key={id} disabled={busy} className="space-y-1">
          <legend className="text-sm text-text-secondary">{question}</legend>
          {responseSchema && (
            <details className="text-xs text-text-secondary">
              <summary>Expected JSON response</summary>
              <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all py-2">
                {responseSchema}
              </pre>
            </details>
          )}
          {(expiresAt && Date.parse(expiresAt) <= Date.now()) || kind === 'approval' ? (
            <select
              aria-label="Decision"
              className={fieldClass}
              value={values.get(id) || ''}
              onChange={(event) => updateValue(id, event.target.value)}
            >
              <option value="">Choose a decision</option>
              {(!expiresAt || Date.parse(expiresAt) > Date.now()) && (
                <>
                  <option value="approve">Approve</option>
                  <option value="reject">Reject</option>
                </>
              )}
              <option value="cancelled">Dismiss request</option>
            </select>
          ) : (
            <div className="flex gap-2">
              <input
                placeholder="JSON response"
                aria-label="JSON response"
                className={fieldClass}
                value={values.get(id) === 'cancelled' ? '' : values.get(id) || ''}
                onChange={(event) => updateValue(id, event.target.value)}
              />
              <Button
                type="button"
                variant="secondary"
                onClick={() => updateValue(id, 'cancelled')}
              >
                {values.get(id) === 'cancelled' ? 'Dismissed' : 'Dismiss'}
              </Button>
            </div>
          )}
        </fieldset>
      ))}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <Button
        type="submit"
        size="sm"
        disabled={busy || !interrupts.every(({ id }) => values.get(id)?.trim())}
      >
        Send responses
      </Button>
    </form>
  );
}
