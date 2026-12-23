import type { useChatRunTarget } from './useChatRunTarget';
import type { PermissionMode } from '../../../../cloud/contract/permissions';

const workerNames: Record<string, string> = {
  'aws-lambda-microvm': 'AWS',
  'cloudflare-sandbox': 'Cloudflare',
  'vercel-sandbox': 'Vercel',
};

const actions: Record<PermissionMode, string> = {
  'read-only': 'Read only',
  'on-request': 'Ask before restricted actions',
  'workspace-auto': 'Automatic workspace changes',
  'full-access': 'Full worker access',
};

export function CloudLaunchConsent({
  run,
  destination,
  agent,
  mode,
  grant,
}: {
  run: ReturnType<typeof useChatRunTarget>;
  destination: string;
  agent: string;
  mode: PermissionMode;
  grant: string | null;
}) {
  const included = run.credential === 'mezair-included';
  const reset = run.allowance?.resetsAt;
  const worker = run.selectedWorker;
  const limit = run.sessionLimitSeconds ?? 0;
  const duration =
    Math.floor(limit / 60) + ' min' + (limit % 60 ? ' ' + (limit % 60) + ' sec' : '');
  const grok = run.credential === 'cloud-provider' && agent === 'Grok Build SDK';
  return (
    <div className="space-y-2 rounded-xl border border-border bg-bg-secondary px-4 py-3 text-xs leading-5 text-text-secondary">
      <p className="font-medium text-text-primary">
        {agent} · {destination}
      </p>
      {run.review && (
        <>
          <ul className="max-h-20 overflow-auto" aria-label="Pinned checkout">
            {run.review.repositories.map((repo, index) => (
              <li key={index} className="break-all">
                {repo.name} <code title={repo.commit}>{repo.commit.slice(0, 12)}</code>
              </li>
            ))}
          </ul>
          {run.cloud && (
            <p>
              Keep this desktop online through setup. It sends each listed commit and all tracked
              files, including any committed secrets, over an encrypted connection. Git logins,
              earlier commits and uncommitted changes stay here.
            </p>
          )}
          {run.review.hasBootstrap && (
            <p>
              Workspace setup commands will run after sign-in, subject to the worker’s permissions.
            </p>
          )}
        </>
      )}
      <p>
        {run.hosted
          ? 'Mezair reserves compute at startup, including sign-in time. Up to ' +
            duration +
            ' this session.'
          : worker?.workerExpiresAt
            ? 'Your ' +
              (workerNames[worker.provider ?? ''] ?? 'cloud') +
              ' account pays for this worker. It expires at ' +
              new Date(worker.workerExpiresAt).toLocaleString() +
              '.'
            : 'Your trusted device runs this session.'}{' '}
        {run.terminal
          ? 'Interactive shell with Claude Code approvals.'
          : grok
            ? (mode === 'read-only' ? 'Read-only file tools.' : 'You approve each write.') +
              ' No shell or subagents.'
            : run.cloud && mode === 'on-request'
              ? 'The agent can edit the checkout. Restricted actions require your approval.'
              : actions[mode] + '.'}
      </p>
      {included ? (
        <p>
          Mezair sends model requests to its OpenAI API project and can read model inputs and
          outputs. {run.allowance?.includedRequestsRemaining} requests remain
          {reset ? ' until ' + new Date(reset).toLocaleString() : ''}. A turn can use several
          requests. The session stops at the limit with no automatic overage.
        </p>
      ) : (
        <p>
          {run.terminal
            ? 'Sign in directly inside Claude Code. Type prompts and approve actions there.'
            : run.credential === 'codex-account'
              ? 'Sign in with OpenAI on the worker. The account is unknown until sign-in.'
              : grant
                ? 'The worker receives ' +
                  grant +
                  ' through an encrypted grant. The provider account may be unknown.'
                : ''}{' '}
          Your provider account covers inference.
          {run.credential === 'codex-host-auth' &&
            ' Use a dedicated login on a trusted worker. Other copies can still access your account.'}
        </p>
      )}
      <label className="flex cursor-pointer items-start gap-2">
        <input
          type="checkbox"
          checked={run.grantApproved}
          disabled={run.sending}
          className="mt-1 accent-accent"
          onChange={(event) => run.approveGrant(event.target.checked)}
        />
        <span>
          {included
            ? 'Use my included requests and allow Mezair to process model traffic.'
            : run.credential === 'codex-host-auth'
              ? 'Copy my reusable Codex login to this destination.'
              : grant
                ? 'Allow this worker to use the selected credential for this session.'
                : 'Start this private worker with the access shown above.'}
        </span>
      </label>
    </div>
  );
}
