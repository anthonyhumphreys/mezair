import type {
  CompanionApprovalPolicy,
  CompanionApprovalRisk,
  CompanionSurface,
  MobileApprovalRequest,
} from './types';

const DESTRUCTIVE_TERMS = [
  ' rm ',
  'rm -',
  'rmdir',
  'delete',
  'drop database',
  'drop table',
  'truncate',
  'destroy',
  'terraform apply',
  'pulumi up',
  'kubectl delete',
  'helm uninstall',
  'git reset --hard',
  'git clean',
  'git push --force',
  'npm publish',
  'pnpm publish',
  'yarn publish',
];

const HIGH_RISK_TERMS = [
  'deploy',
  'production',
  'prod',
  'secret',
  'token',
  'password',
  'iam',
  'permission',
  'migration',
  'migrate',
  'chmod',
  'chown',
  'sudo',
  'brew install',
  'npm install',
  'pnpm install',
  'yarn add',
  'pip install',
  'cargo install',
];

const LOW_RISK_COMMAND_PATTERNS = [
  /^git status\b/,
  /^pnpm (test|lint|typecheck|build)\b/,
  /^npm (test|run test|run lint|run typecheck|run build)\b/,
  /^yarn (test|lint|typecheck|build)\b/,
  /^npx (vitest|jest|tsc|eslint)\b/,
  /^vitest\b/,
  /^jest\b/,
  /^tsc\b/,
  /^eslint\b/,
  /^go test\b/,
  /^cargo test\b/,
  /^swift test\b/,
];

// Match the entire native command, including case and arguments. Additional arguments
// or a different script with the same prefix require review on Desktop.
const ONE_TIME_CHECKS = [
  /^git status(?: -s| -sb| --short| --porcelain)?$/,
  /^(?:pnpm|yarn) (?:test|lint|typecheck|build)$/,
  /^npm (?:test|run (?:test|lint|typecheck|build))$/,
  /^(?:vitest(?: run)?|jest|tsc(?: --noEmit)?|eslint(?: \.)?)$/,
  /^(?:go|cargo|swift) test$/,
];

export type CarPlayApprovalAction =
  'approve' | 'decline' | 'pause' | 'mark-for-later' | 'prepare-handover';

export function buildApprovalPolicy(request: MobileApprovalRequest): CompanionApprovalPolicy {
  const requestedAction = describeRequestedAction(request);
  const risk = classifyApprovalRisk(request);
  const requiresFullReview =
    risk !== 'low' || (request.oneTime ? !request.oneTime.reviewId : request.kind !== 'command');
  const allowedSurfaces: CompanionSurface[] =
    risk === 'low' && !requiresFullReview && !request.oneTime
      ? ['desktop', 'mobile', 'carplay', 'siri']
      : ['desktop', 'mobile'];

  return {
    risk,
    requiresFullReview,
    allowedSurfaces,
    requestedAction,
    summary: summarizeApproval(request, risk),
    blockedReason: risk === 'low' && !requiresFullReview ? undefined : 'Requires desktop review',
  };
}

export function isCarPlayApprovable(
  request: Pick<CompanionApprovalPolicy, 'allowedSurfaces' | 'risk' | 'requiresFullReview'>,
): boolean {
  return (
    request.allowedSurfaces.includes('carplay') &&
    request.risk === 'low' &&
    !request.requiresFullReview
  );
}

export function isCarPlayActionAllowed(
  request: Pick<CompanionApprovalPolicy, 'allowedSurfaces' | 'risk' | 'requiresFullReview'>,
  action: CarPlayApprovalAction,
): boolean {
  if (action === 'approve') return isCarPlayApprovable(request);
  return action === 'decline' || action === 'pause' || action === 'mark-for-later';
}

export function classifyApprovalRisk(request: MobileApprovalRequest): CompanionApprovalRisk {
  if (request.kind !== 'command' && !request.oneTime?.reviewId) return 'medium';
  if (request.oneTime?.purpose === 'question')
    return request.kind === 'permissions' &&
      request.oneTime.reviewId &&
      !request.command &&
      !request.grantRoot
      ? 'low'
      : 'high';
  if (request.oneTime)
    return ONE_TIME_CHECKS.some((pattern) => pattern.test(request.command ?? '')) ? 'low' : 'high';

  const command = normalizeCommand(request.command);
  if (!command) return 'high';
  const padded = ` ${command} `;

  if (DESTRUCTIVE_TERMS.some((term) => padded.includes(term))) return 'destructive';
  if (HIGH_RISK_TERMS.some((term) => padded.includes(term))) return 'high';
  if (LOW_RISK_COMMAND_PATTERNS.some((pattern) => pattern.test(command))) return 'low';
  return 'high';
}

function normalizeCommand(command: string | undefined): string {
  return command?.trim().replace(/\s+/g, ' ').toLowerCase() ?? '';
}

function describeRequestedAction(request: MobileApprovalRequest): string {
  if (request.oneTime?.purpose === 'question') return 'Ask a question';
  if (request.kind === 'file_change') return request.grantRoot ?? 'File change';
  return request.command?.trim() || 'Command approval';
}

function summarizeApproval(request: MobileApprovalRequest, risk: CompanionApprovalRisk): string {
  if (request.oneTime?.purpose === 'question' && risk === 'low')
    return 'Allow the agent to ask a question in Mezair. You can review it before answering.';
  if (request.oneTime)
    return risk === 'low'
      ? 'Review this command and approve once.'
      : 'Review this tool request on your computer.';
  if (request.kind === 'file_change') {
    return 'File changes need review on the desktop before approval.';
  }
  if (risk === 'low') {
    return 'Low-risk check requested by an active agent.';
  }
  if (risk === 'destructive') {
    return 'Destructive or irreversible command requested.';
  }
  return 'Command needs full desktop context before approval.';
}
