export type RemoteCodexAccountAuthChoice = 'codex-host-auth' | 'codex-account';

import type { PermissionMode } from '../../cloud/contract/permissions.js';
import type { AgentProvider, ReasoningEffort } from './types.js';

export type RemoteCredentialChoice =
  | 'target-local'
  | 'codex-host-auth'
  | 'codex-account'
  | 'openai-api-key'
  | 'cloud-provider'
  | 'mezair-included'
  | 'claude-terminal';

export function sharesSourceCredential(choice: RemoteCredentialChoice): boolean {
  return choice === 'codex-host-auth' || choice === 'openai-api-key' || choice === 'cloud-provider';
}

export type RemoteChatState =
  | 'provisioning'
  | 'preparing'
  | 'checkpointing'
  | 'paused'
  | 'ending'
  | 'ended'
  | 'starting'
  | 'running'
  | 'awaiting-approval'
  | 'cancel-requested'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type RemoteChatTurnState =
  'queued' | 'running' | 'awaiting-approval' | 'completed' | 'failed' | 'cancelled';

export interface CloudCheck {
  runner: string;
  exitCode: number;
}
export interface CloudPatch {
  repositoryId: string;
  commit: string;
  files: number;
  partial: boolean;
  artifactId?: string;
}
export interface CloudTurnReview {
  patches: CloudPatch[];
  omitted: number;
  checks: CloudCheck[];
}
export interface CloudPatchRequest {
  chatId: string;
  turnId: string;
  repositoryId: string;
}

export interface RemoteChatTurn {
  review?: CloudTurnReview;
  /** A worker-generated ref from an encrypted device result. No device path. */
  worktreeBranch?: string;
  id: string;
  prompt: string;
  state: RemoteChatTurnState;
  response?: string;
  /** The host bounded this response before durable result delivery. */
  responseTruncated?: boolean;
  jobId?: string;
  error?: string;
  createdAt: string;
}

/** Guard a renderer selection against an account change between polling and submission. */
export interface RemoteChatSelection {
  expectedScope: import('./sync-mesh').SyncScope & { enrollmentId: string };
}

export interface CloudLaunchReview {
  digest: string;
  repositories: Array<{ name: string; commit: string }>;
  hasBootstrap: boolean;
}

export const OPEN_CLAUDE_TERMINAL = 'Open private Claude Code terminal';

export interface ReviewedRemoteChatSelection extends RemoteChatSelection {
  credentialChoice: RemoteCredentialChoice;
  grantApproved: boolean;
}

export interface CreateRemoteChatInput extends Partial<RemoteChatSelection> {
  workspaceId: string;
  reviewedPin?: string;
  reviewedTtlSeconds?: number;
  /** Omitted or `device` preserves the existing trusted-device flow. */
  target?: 'device' | 'mezair-hosted-cloud';
  targetEnrollmentId?: string;
  /** Existing local chat thread whose repo/workspace context is being used. */
  sourceThreadId?: string;
  provider: AgentProvider;
  model: string;
  reasoningEffort?: ReasoningEffort;
  permissionMode: PermissionMode;
  credentialChoice?: RemoteCredentialChoice;
  prompt: string;
  requestId?: string;
}

export interface SendRemoteChatInput extends Partial<RemoteChatSelection> {
  sessionId: string;
  requestId: string;
  prompt: string;
  /** Optional access-mode change for this follow-up turn. */
  permissionMode?: PermissionMode;
  reasoningEffort?: ReasoningEffort;
}

/** Renderer-safe remote chat state. Provider-native resume handles stay in main. */
export interface RemoteChatRecord {
  id: string;
  workspaceId: string;
  targetEnrollmentId: string;
  target?: 'device' | 'mezair-hosted-cloud';
  sourceThreadId?: string;
  environmentId?: string;
  provider: AgentProvider;
  model: string;
  reasoningEffort?: ReasoningEffort;
  permissionMode: PermissionMode;
  credentialChoice?: RemoteCredentialChoice;
  sourceSessionId?: string;
  handoffId?: string;
  state: RemoteChatState;
  turns: RemoteChatTurn[];
  prepareJobId?: string;
  jobId?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

// A local adapter must never fall through to the worker's Codex protocol.
export function localOnlyProvider(provider: string | null | undefined): string | null {
  if (provider === 'claude') return 'Claude Code';
  if (provider === 'agy') return 'Antigravity';
  if (provider === 'muse') return 'Muse Code';
  return null;
}

export function remoteLaunchError(
  provider: AgentProvider,
  mode: PermissionMode,
  choice?: RemoteCredentialChoice,
  cloud = false,
): string | null {
  if (cloud && mode !== 'read-only' && mode !== 'on-request')
    return 'Choose read-only or approval on request for cloud work.';
  if (provider === 'claude' && choice === 'claude-terminal')
    return mode === 'on-request'
      ? null
      : 'Choose approval on request for the interactive Claude Code terminal. Claude Code controls approvals.';
  if (provider === 'cursor' && choice === 'cloud-provider') return null;
  const local = localOnlyProvider(provider);
  if (local) return `Choose This device to run ${local}, or select another provider.`;
  if (mode === 'read-only' && (provider === 'cursor' || provider === 'devin')) {
    return 'This provider cannot enforce read-only access remotely. Choose a different provider to keep read-only access.';
  }
  return null;
}
