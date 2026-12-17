import { useEffect, useState } from 'react';
import { ExternalLink, RefreshCw } from 'lucide-react';
import type { ComplianceProject } from '../../../shared/compliance-project';
import { Button } from '../ui';

const field = 'rounded-lg border border-border bg-bg-primary px-3 py-2 text-sm text-text-primary';
const message = (err: unknown) =>
  err instanceof Error ? err.message : 'Could not access Compliance.';

export function ComplianceProjectPanel({ workspaceId }: { workspaceId: string }) {
  const [project, setProject] = useState<ComplianceProject | null>(null);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [source, setSource] = useState('');
  const [fact, setFact] = useState('');
  const [saved, setSaved] = useState(false);
  const [key, setKey] = useState(() => crypto.randomUUID());
  const api = window.mezair.compliance;

  useEffect(() => {
    let live = true;
    api
      .project(workspaceId)
      .then((value) => {
        if (live) setProject(value);
      })
      .catch((err) => {
        if (live) setError(message(err));
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [workspaceId, api]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      await action();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="m-5 space-y-4 rounded-xl border border-border bg-bg-secondary p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs text-text-secondary">
            Mezair Compliance · Beta {project && ' · ' + project.workspace}
          </p>
          <h2 className="text-base font-semibold">
            {project?.name ?? 'Connect a compliance project'}
          </h2>
        </div>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void api.open('projects', project?.id)}
          >
            {project ? 'Review project' : 'Sign in and open projects'} <ExternalLink size={13} />
          </Button>
          <Button size="sm" variant="secondary" onClick={() => void api.open('billing')}>
            Billing
          </Button>
        </div>
      </div>
      {project ? (
        <>
          <p className="text-text-secondary">{project.purpose}</p>
          {project.packs.map((pack) => (
            <details key={pack.packId} className="rounded-lg border border-border p-3">
              <summary className="cursor-pointer">
                {pack.name} · Revision {pack.revision} · {pack.completeness.percentage}% complete ·{' '}
                {pack.missingRequirements.length} missing
              </summary>
              {pack.unresolvedHighRisk && <p>High residual risk needs review.</p>}
              {pack.unsupportedClaims && <p>Evidence needed for recorded claims.</p>}
              <ul className="list-inside list-disc pt-2 text-text-secondary">
                {pack.missingRequirements.map((item, i) => (
                  <li key={i}>{item.label}</li>
                ))}
              </ul>
            </details>
          ))}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => void run(async () => setProject(await api.project(workspaceId)))}
            >
              <RefreshCw size={13} /> Refresh
            </Button>
            <Button variant="secondary" size="sm" onClick={() => void api.open('audit')}>
              Audits <ExternalLink size={13} />
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await api.disconnect(workspaceId);
                  setProject(null);
                  setFact('');
                  setSource('');
                  setKey(crypto.randomUUID());
                })
              }
            >
              Disconnect locally
            </Button>
          </div>
          <details>
            <summary className="cursor-pointer font-medium">Record evidence</summary>
            <form
              className="mt-3 grid gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void run(async () => {
                  await api.evidence(workspaceId, {
                    projectId: project.id,
                    idempotencyKey: key,
                    sourceLabel: source,
                    fact,
                  });
                  setFact('');
                  setSource('');
                  setKey(crypto.randomUUID());
                  setSaved(true);
                });
              }}
            >
              <input
                className={field}
                aria-label="Evidence source"
                placeholder="Source, e.g. ADR 12"
                required
                disabled={busy}
                maxLength={300}
                value={source}
                onChange={(e) => {
                  setSource(e.target.value);
                  setKey(crypto.randomUUID());
                  setSaved(false);
                }}
              />
              <textarea
                className={field}
                aria-label="Decision"
                placeholder="What decision was made?"
                required
                disabled={busy}
                minLength={3}
                maxLength={2000}
                value={fact}
                onChange={(e) => {
                  setFact(e.target.value);
                  setKey(crypto.randomUUID());
                  setSaved(false);
                }}
              />
              <p className="text-xs text-text-secondary">
                This permanently appends the source and decision to {project.name}. Leave out code,
                secrets and transcripts.
              </p>
              <Button
                type="submit"
                size="sm"
                disabled={busy || !source.trim() || fact.trim().length < 3}
              >
                Append evidence
              </Button>
            </form>
          </details>
          {saved && <p role="status">Evidence recorded.</p>}
        </>
      ) : (
        <>
          <p className="text-text-secondary">
            Track framework requirements and record evidence from this workspace. Subscribe
            separately or use paid hosted Sync &amp; Mesh. Open a project and create a token under
            Agent connection.
          </p>
          <form
            className="flex flex-wrap gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void run(async () => {
                setToken('');
                setProject(await api.project(workspaceId, token.trim()));
              });
            }}
          >
            <input
              type="password"
              autoComplete="off"
              className={field + ' flex-1'}
              aria-label="Project token"
              placeholder="Project token"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
            <Button type="submit" disabled={busy || !token.trim()}>
              Connect
            </Button>
          </form>
        </>
      )}
      {busy && <p role="status">Contacting Compliance…</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
