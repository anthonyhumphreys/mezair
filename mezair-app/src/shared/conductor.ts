import type { WorkspaceActivityItem } from './types';

export interface Investigation {
  workspaceId: string;
  workspace: string;
  repoId: string;
  repo: string;
  task: string;
}

export interface Briefing {
  tool: 'report' | 'ask';
  text: string;
  sources: Array<
    Pick<WorkspaceActivityItem, 'workspaceId' | 'title' | 'route'> & { workspace: string }
  >;
  proposals: Investigation[];
}

export interface ConductorRequest {
  message: string;
  history: string[];
}
