export interface GrokCloudAgent {
  id: string;
  name: string;
  status: string;
}

export interface GrokCloudRun {
  id: string;
  status: string;
  result?: string;
}

export interface GrokCloudAgentPage {
  agents: GrokCloudAgent[];
  nextCursor?: string;
}

export interface GrokCloudMessageReceipt {
  delivery: 'follow-up' | 'steered' | 'queued';
  runId?: string;
}

export interface GrokCloudStreamUpdate {
  watchId: string;
  text?: string;
  status?: string;
  error?: string;
  finished?: boolean;
}

export const activeGrokCloudRun = (status: string): boolean =>
  ['CREATING', 'RUNNING', 'WAITING_FOR_BACKGROUND_WORK'].includes(status);
