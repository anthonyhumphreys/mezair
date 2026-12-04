export interface ExternalAgentConnection {
  id: string;
  name: string;
  endpoint: string;
}

export interface ExternalAgentConnectionInput {
  name: string;
  endpoint: string;
  token?: string;
}

export interface ExternalAgentThreadStatus {
  busy: boolean;
  interrupts: Array<{
    id: string;
    question: string;
    kind: 'approval' | 'input';
    expiresAt?: string;
    responseSchema?: string;
  }>;
}

export type ExternalAgentAnswer = {
  id: string;
  answer?: unknown;
  cancelled?: boolean;
};
