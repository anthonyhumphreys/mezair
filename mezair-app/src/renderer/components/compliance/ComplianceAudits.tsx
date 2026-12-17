import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { MessageSquare } from 'lucide-react';
import type { RepoInfo } from '../../../shared/types';
import { Button } from '../ui';
import {
  auditPrompt,
  caption,
  inputStyle,
  labelStyle,
  sectionStyle,
  type ProjectProps,
} from './project-model';

export function ComplianceAudits({
  project,
  perform,
  busy,
  repos,
}: ProjectProps & { repos: RepoInfo[] }) {
  const [name, setName] = useState('');
  const [repoId, setRepoId] = useState('');
  const [key, setKey] = useState(() => crypto.randomUUID());
  const navigate = useNavigate();
  const linked = repos.filter((repo) => project.linkedRepoIds?.includes(repo.id));
  const repo = linked.find((item) => item.id === repoId) ?? linked[0];
  return (
    <div className="grid max-w-4xl gap-5">
      {!project.readOnly && (
        <section className={sectionStyle}>
          <h2 className="text-sm font-semibold">Start an audit</h2>
          <p className={caption}>
            Open an audit here, then review the linked repository with your agent. You decide which
            findings become evidence.
          </p>
          <form
            className="mt-4 flex flex-wrap items-end gap-3"
            onSubmit={async (e) => {
              e.preventDefault();
              if (
                await perform(
                  {
                    action: 'startAudit',
                    name: name.trim(),
                    projectId: project.id,
                    idempotencyKey: key,
                    sourceLabel: repo?.name ?? 'Mezair Desktop',
                  },
                  'Audit started.',
                )
              ) {
                setName('');
                setKey(crypto.randomUUID());
              }
            }}
          >
            <label className={labelStyle + ' min-w-52 flex-1'}>
              Audit name
              <input
                value={name}
                className={inputStyle}
                maxLength={200}
                placeholder="Quarterly access review"
                onChange={(e) => {
                  setName(e.target.value);
                  setKey(crypto.randomUUID());
                }}
              />
            </label>
            {repo && (
              <label className={labelStyle}>
                Repository
                <select
                  className={inputStyle}
                  value={repo.id}
                  onChange={(e) => {
                    setRepoId(e.target.value);
                    setKey(crypto.randomUUID());
                  }}
                >
                  {linked.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <Button type="submit" disabled={busy || !name.trim()}>
              Start audit
            </Button>
          </form>
          {!repo && (
            <p className={caption + ' mt-3'}>
              Link a repository in Repositories to use audit prompts in chat. External MCP clients
              can also submit findings.
            </p>
          )}
        </section>
      )}
      {!project.audits.length && <p className={caption}>No audits recorded.</p>}
      {project.audits.map((audit) => {
        const accepted = audit.findings.filter((row) => row.status === 'accepted');
        return (
          <section key={audit.id} className={sectionStyle}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold">{audit.name}</h2>
                <p className={caption}>
                  {audit.status} · {audit.findingCount} findings
                </p>
              </div>
              {!project.readOnly && (
                <div className="flex flex-wrap gap-2">
                  {audit.status === 'running' && (
                    <>
                      {repo && (
                        <Button
                          variant="secondary"
                          size="sm"
                          title="Opens chat with a prompt for you to review."
                          onClick={() =>
                            navigate(
                              '/chat?prompt=' + encodeURIComponent(auditPrompt(repo.id, audit.id)),
                            )
                          }
                        >
                          <MessageSquare size={14} />
                          Review {repo.name} in chat
                        </Button>
                      )}
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          void perform(
                            { action: 'completeAudit', auditId: audit.id, projectId: project.id },
                            'Audit closed to new findings.',
                          )
                        }
                      >
                        Finish audit
                      </Button>
                    </>
                  )}
                  {!!accepted.length && (
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void perform(
                          {
                            action: 'promote',
                            projectId: project.id,
                            auditId: audit.id,
                            findingIds: accepted.map((item) => item.id),
                          },
                          'Accepted findings added to project evidence.',
                        )
                      }
                    >
                      Add {accepted.length} to evidence
                    </Button>
                  )}
                </div>
              )}
            </div>
            {audit.findings.map((finding) => (
              <article
                className="mt-4 grid gap-2 border-t border-border pt-4 text-sm"
                key={finding.id}
              >
                <p className={caption}>
                  {finding.severity} severity · {finding.category} · {finding.status}
                </p>
                <h3 className="font-semibold">{finding.title}</h3>
                <p>{finding.summary}</p>
                <blockquote className="rounded-lg bg-bg-tertiary p-3 text-text-secondary">
                  {finding.evidenceExcerpt}
                  <footer className={caption + ' mt-2'}>
                    {finding.sourceLabel} {finding.sourceLocator}
                  </footer>
                </blockquote>
                <p>{finding.recommendation}</p>
                {!project.readOnly && (
                  <div className="flex gap-2">
                    {(['accepted', 'dismissed', 'open'] as const)
                      .filter((status) => status !== finding.status)
                      .map((status) => (
                        <Button
                          key={status}
                          disabled={busy}
                          variant="secondary"
                          size="sm"
                          onClick={() =>
                            void perform(
                              {
                                action: 'reviewFinding',
                                projectId: project.id,
                                auditId: audit.id,
                                findingId: finding.id,
                                status,
                              },
                              'Finding updated.',
                            )
                          }
                        >
                          {{ accepted: 'Accept', dismissed: 'Dismiss', open: 'Reopen' }[status]}
                        </Button>
                      ))}
                  </div>
                )}
              </article>
            ))}
            {audit.findingCount > audit.findings.length && (
              <p className={caption}>
                Showing recent findings. Open the project on the web for full history.
              </p>
            )}
          </section>
        );
      })}
    </div>
  );
}
