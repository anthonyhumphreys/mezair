import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowUpRight,
  CheckCircle2,
  ExternalLink,
  FileText,
  FolderGit2,
  ListChecks,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import type { ComplianceProject } from '../../../shared/compliance-project';
import type { RepoInfo } from '../../../shared/types';
import { useWorkspace } from '../../contexts/WorkspaceContext';
import { libraryPath } from '../../utils/sidebar-navigation';
import { Button } from '../ui';
import { InlineNotice, ViewHeader } from '../layout/ViewScaffold';
import { CompliancePackEditor } from './CompliancePackEditor';
import { ComplianceAudits } from './ComplianceAudits';
import { ComplianceEvidencePanel, LinkedRepos } from './ComplianceEvidencePanel';
import { caption, type ProjectProps, type ProjectTask } from './project-model';

const tabs = ['Packs', 'Evidence', 'Audits', 'Repositories'] as const;
const message = (error: unknown) =>
  error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    : 'Could not access Compliance.';

export function ComplianceProjectView() {
  const { activeWorkspace } = useWorkspace();
  return activeWorkspace ? (
    <ComplianceProjectPanel
      key={activeWorkspace.id}
      workspaceId={activeWorkspace.id}
      repos={activeWorkspace.repos}
    />
  ) : null;
}

export function ComplianceProjectPanel({
  workspaceId,
  repos,
}: {
  workspaceId: string;
  repos: RepoInfo[];
}) {
  const navigate = useNavigate();
  const api = window.mezair.compliance;
  const [project, setProject] = useState<ComplianceProject | null>(null);
  const [tab, setTab] = useState<(typeof tabs)[number]>('Packs');
  const [busy, setBusy] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let live = true;
    void api
      .project(workspaceId)
      .then((result) => {
        if (live) setProject(result);
      })
      .catch((err) => {
        if (live) setError(message(err));
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
      void api.cancel(workspaceId);
    };
  }, [workspaceId, api]);

  const run: ProjectTask = async (job, success, reload = true) => {
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await job();
      if (reload) setProject(await api.project(workspaceId));
      setNotice(success ?? '');
      return true;
    } catch (err) {
      const failure = message(err);
      if (failure.includes('project access') || failure.includes('Connect a Compliance'))
        setProject(null);
      setError(failure);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const connect = async () => {
    setConnecting(true);
    try {
      await run(
        async () => {
          setProject(await api.connect(workspaceId));
          setTab('Packs');
        },
        'Project connected. Link repositories to enable local suggestions and agent tools.',
        false,
      );
    } finally {
      setConnecting(false);
    }
  };
  const disconnect = () =>
    void run(
      async () => {
        setProject(null);
        await api.disconnect(workspaceId);
      },
      'Project disconnected.',
      false,
    );
  const props: ProjectProps | null = project
    ? {
        workspaceId,
        project,
        busy,
        run,
        perform: (input, success) => run(() => api.action(workspaceId, input), success),
      }
    : null;
  const connectButton = (
    <Button disabled={busy} onClick={() => void connect()}>
      {project ? 'Switch project' : 'Connect project'} <ArrowUpRight size={15} />
    </Button>
  );
  return (
    <div className="flex h-full min-h-0 flex-col bg-bg-primary text-text-primary">
      <ViewHeader
        title="Compliance"
        icon={ShieldCheck}
        meta={<span className={caption}>Beta</span>}
        actions={
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => navigate(libraryPath({ kind: 'compliance', tool: true }))}
            >
              <FileText size={14} /> Local documents
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void api.open('billing')}>
              Billing <ExternalLink size={13} />
            </Button>
            {project && (
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => void run(async () => {}, 'Project refreshed.')}
              >
                <RefreshCw size={13} /> Refresh
              </Button>
            )}
          </>
        }
      />
      <main className="min-h-0 flex-1 overflow-auto">
        <div className="mx-auto grid max-w-6xl gap-5 px-5 py-6">
          {error && (
            <InlineNotice tone="error">
              {error}
              {!project && (
                <Button variant="ghost" size="sm" onClick={disconnect}>
                  Forget connection
                </Button>
              )}
            </InlineNotice>
          )}
          {connecting ? (
            <InlineNotice tone="info">
              Choose a project in your browser.{' '}
              <Button variant="ghost" size="sm" onClick={() => void api.cancel(workspaceId)}>
                Cancel
              </Button>
            </InlineNotice>
          ) : busy ? (
            <span role="status" className={caption}>
              Contacting Compliance…
            </span>
          ) : (
            notice && <InlineNotice tone="success">{notice}</InlineNotice>
          )}
          {!project && (!busy || connecting) && (
            <section className="mx-auto my-8 max-w-2xl">
              <p className="mb-3 text-xs font-medium text-accent">Mezair Compliance</p>
              <h2 className="text-2xl font-semibold tracking-tight">
                Build a compliance pack for this workspace
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-text-secondary">
                Sign in with Mezair to choose or create a project. Start with a data protection
                assessment or a security questionnaire, then keep the evidence alongside your work.
              </p>
              <div className="my-6 divide-y divide-border border-y border-border">
                {(
                  [
                    [
                      FolderGit2,
                      'Choose repositories',
                      'Connect only the repositories you want agents to use for this project.',
                    ],
                    [
                      ListChecks,
                      'Check what’s missing',
                      'Answer framework questions and link decisions, reviews and work items.',
                    ],
                    [
                      CheckCircle2,
                      'Review and export',
                      'Accept findings, record section reviews and download a revision as a PDF.',
                    ],
                  ] as const
                ).map(([Icon, title, copy]) => (
                  <div key={title} className="flex items-start gap-4 py-4">
                    <Icon size={18} className="mt-0.5 shrink-0 text-text-secondary" />
                    <div>
                      <h3 className="text-sm font-medium">{title}</h3>
                      <p className={caption}>{copy}</p>
                    </div>
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {connectButton}
                <Button variant="secondary" onClick={() => void api.open('billing')}>
                  View subscription options
                </Button>
              </div>
              <p className={caption + ' mt-4'}>
                Included with paid Sync &amp; Mesh or available separately for £5.99 per month or
                £59.90 per year. Local documents are available without a subscription.
              </p>
            </section>
          )}
          {project && props && (
            <div key={project.id}>
              <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className={caption}>{project.workspace} · Compliance project</div>
                  <h2 className="break-words text-xl font-semibold tracking-tight">
                    {project.name}
                  </h2>
                  <p className="mt-1 max-w-2xl break-words text-sm leading-relaxed text-text-secondary">
                    {project.purpose}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void api.open('projects', project.id)}
                  >
                    Open on web <ExternalLink size={13} />
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => void connect()}
                  >
                    Switch project
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={disconnect}>
                    Disconnect
                  </Button>
                </div>
              </div>
              {project.readOnly && (
                <InlineNotice tone="info" className="mb-4">
                  Read-only access. You can view projects and export PDFs for 30 days from expiry.
                  Renew in Billing to make changes.
                </InlineNotice>
              )}
              {project.legacy ? (
                <InlineNotice tone="info">
                  Choose Switch project to replace this MCP token with your Mezair sign-in.
                </InlineNotice>
              ) : (
                <>
                  <nav
                    aria-label="Compliance project"
                    className="mb-6 flex flex-wrap gap-5 border-b border-border"
                  >
                    {tabs.map((label) => (
                      <button
                        key={label}
                        aria-current={tab === label ? 'page' : undefined}
                        onClick={() => setTab(label)}
                        className={
                          'border-b-2 pb-2.5 text-sm font-medium ' +
                          (tab === label
                            ? 'border-accent text-text-primary'
                            : 'border-transparent text-text-secondary hover:text-text-primary')
                        }
                      >
                        {label}
                      </button>
                    ))}
                  </nav>
                  <div hidden={tab !== 'Packs'}>
                    <CompliancePackEditor {...props} />
                  </div>
                  <div hidden={tab !== 'Evidence'}>
                    <ComplianceEvidencePanel {...props} />
                  </div>
                  <div hidden={tab !== 'Audits'}>
                    <ComplianceAudits {...props} repos={repos} />
                  </div>
                  <div hidden={tab !== 'Repositories'}>
                    <LinkedRepos {...props} repos={repos} />
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
