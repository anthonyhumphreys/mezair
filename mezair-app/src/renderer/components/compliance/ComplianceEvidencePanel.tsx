import { useEffect, useState } from 'react';
import type { ComplianceSuggestion } from '../../../shared/compliance-project';
import type { RepoInfo } from '../../../shared/types';
import { Button } from '../ui';
import { caption, inputStyle, labelStyle, sectionStyle, type ProjectProps } from './project-model';

export function ComplianceEvidencePanel({ workspaceId, project, busy, run }: ProjectProps) {
  const [sourceLabel, setSource] = useState('');
  const [fact, setFact] = useState('');
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [suggestions, setSuggestions] = useState<ComplianceSuggestion[]>([]);
  const [error, setError] = useState(false);
  const links = project.linkedRepoIds?.join(',');
  useEffect(() => {
    let live = true;
    setSuggestions([]);
    setError(false);
    if (links && !project.readOnly)
      void window.mezair.compliance
        .suggestions(workspaceId)
        .then((rows) => {
          if (live) setSuggestions(rows);
        })
        .catch(() => {
          if (live) setError(true);
        });
    return () => {
      live = false;
    };
  }, [workspaceId, links, project.readOnly]);

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      {!project.readOnly && (
        <div className="grid content-start gap-5">
          <form
            className={sectionStyle + ' grid gap-4'}
            onSubmit={async (e) => {
              e.preventDefault();
              const success = await run(
                () =>
                  window.mezair.compliance.evidence(workspaceId, {
                    projectId: project.id,
                    idempotencyKey: key,
                    sourceLabel: sourceLabel.trim(),
                    fact: fact.trim(),
                  }),
                'Evidence recorded. You can now link it to a pack revision.',
              );
              if (success) {
                setSource('');
                setFact('');
                setKey(crypto.randomUUID());
              }
            }}
          >
            <h2 className="text-sm font-semibold">Record a decision</h2>
            <label className={labelStyle}>
              Source
              <input
                className={inputStyle}
                placeholder="ADR 12 · Data retention"
                maxLength={300}
                value={sourceLabel}
                disabled={busy}
                onChange={(e) => {
                  setSource(e.target.value);
                  setKey(crypto.randomUUID());
                }}
              />
            </label>
            <label className={labelStyle}>
              Decision or observation
              <textarea
                className={inputStyle}
                rows={4}
                placeholder="What did the team decide?"
                maxLength={2000}
                value={fact}
                disabled={busy}
                onChange={(e) => {
                  setFact(e.target.value);
                  setKey(crypto.randomUUID());
                }}
              />
            </label>
            <p className={caption}>
              Only the two fields above will be appended to {project.name}. Leave out secrets,
              transcripts and code.
            </p>
            <Button
              type="submit"
              className="justify-self-start"
              disabled={busy || !sourceLabel.trim() || fact.trim().length < 3}
            >
              Append evidence
            </Button>
          </form>
          <section>
            <h2 className="text-sm font-semibold">Local suggestions</h2>
            <p className={caption}>
              {error
                ? 'Could not read local suggestions.'
                : !links
                  ? 'Link a repository to see its recent decisions, reviews and work items.'
                  : !suggestions.length
                    ? 'No saved decisions, reviews or matching work items yet.'
                    : 'Select a draft to edit it before sending.'}
            </p>
            {suggestions.map((row, i) => (
              <button
                key={row.repoId + ':' + i}
                disabled={busy}
                onClick={() => {
                  setSource(row.sourceLabel);
                  setFact(row.fact);
                  setKey(crypto.randomUUID());
                }}
                className="mt-2 grid w-full gap-1 rounded-lg border border-border px-3 py-2 text-left text-sm hover:bg-bg-secondary"
              >
                <span className={caption}>{row.sourceLabel}</span>
                {row.fact}
              </button>
            ))}
          </section>
        </div>
      )}
      <section>
        <h2 className="text-sm font-semibold">Recent evidence</h2>
        {!project.evidence.length && <p className={caption}>No evidence recorded yet.</p>}
        {project.evidence.map((row) => (
          <div className="border-b border-border py-3" key={row.id}>
            <p className="break-words text-sm">{row.sourceLabel}</p>
            <p className={caption}>
              {row.category} · {new Date(row.sourceTimestamp).toLocaleString()}
            </p>
          </div>
        ))}
      </section>
    </div>
  );
}

export function LinkedRepos({
  project,
  repos,
  run,
  workspaceId,
  busy,
}: ProjectProps & { repos: RepoInfo[] }) {
  const selected = project.linkedRepoIds ?? [];
  return (
    <section className="max-w-2xl">
      <h2 className="text-sm font-semibold">Repositories linked to {project.name}</h2>
      <p className="mt-2 text-sm leading-relaxed text-text-secondary">
        Link a repository to see local suggestions and let agents working in that repository check
        missing requirements and open audits. Each proposed finding or decision needs your approval
        before it’s sent. Linking keeps your files on this computer.
      </p>
      {!repos.length && (
        <p className={caption + ' mt-4'}>Add a repository to this workspace to link it.</p>
      )}
      {repos.map((repo) => (
        <label
          className="mt-3 flex cursor-pointer items-center gap-3 rounded-lg border border-border p-3"
          key={repo.id}
        >
          <input
            type="checkbox"
            checked={selected.includes(repo.id)}
            disabled={busy}
            onChange={(e) => {
              const next = e.target.checked
                ? [...selected, repo.id]
                : selected.filter((id) => id !== repo.id);
              void run(
                () =>
                  window.mezair.compliance.repos(
                    workspaceId,
                    next.filter((id) => repos.some((item) => item.id === id)),
                  ),
                'Repository links updated.',
              );
            }}
          />
          <span className="min-w-0">
            <span className="block text-sm font-medium">{repo.name}</span>
            <span className={caption + ' block truncate'}>{repo.path}</span>
          </span>
        </label>
      ))}
    </section>
  );
}
