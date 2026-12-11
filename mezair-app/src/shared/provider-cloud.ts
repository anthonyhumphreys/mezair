/** Native provider sessions are deliberately separate from Mezair Cloud worker grants. */
export const PROVIDER_CLOUD_NAMES = {
  codex: 'Codex Cloud',
  devin: 'Devin Cloud',
  claude: 'Claude Code on the web',
} as const;

export type ProviderCloud = keyof typeof PROVIDER_CLOUD_NAMES;
export const MAX_PROVIDER_TASK = 16_000;

export interface ProviderCloudTask {
  provider: ProviderCloud;
  prompt: string;
  sessionId?: string;
  environmentId?: string;
}

export interface ProviderCloudReview extends ProviderCloudTask {
  reviewId: string;
  workspaceId: string;
}

export type ProviderRunStatus =
  'starting' | 'running' | 'stopping' | 'completed' | 'queued' | 'cancelled' | 'failed' | 'unknown';

export function providerRunActive(status: ProviderRunStatus): boolean {
  return status === 'starting' || status === 'running' || status === 'stopping';
}

export interface ProviderCloudRun {
  id: string;
  workspaceId: string;
  provider: ProviderCloud;
  startedAt: number;
  sessionId?: string;
  environmentId?: string;
  status: ProviderRunStatus;
  detail?: string;
  output: string;
  truncated?: boolean;
}

export interface ProviderCloudSession {
  id: string;
  title: string;
}

export interface ProviderCloudAPI {
  check(provider: ProviderCloud): Promise<{ ready: boolean; detail: string }>;
  listDevinSessions(): Promise<ProviderCloudSession[]>;
  review(workspaceId: string, task: ProviderCloudTask): Promise<ProviderCloudReview>;
  discard(reviewId: string): Promise<void>;
  confirm(workspaceId: string, reviewId: string): Promise<ProviderCloudRun>;
  runs(workspaceId: string): Promise<ProviderCloudRun[]>;
  stop(workspaceId: string, runId: string): Promise<void>;
  onChange(listener: (workspaceId: string) => void): () => void;
}
