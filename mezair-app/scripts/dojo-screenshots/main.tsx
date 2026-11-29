import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import type { MezairAPI } from '../../src/shared/ipc-api';
import { WorkspaceProvider } from '../../src/renderer/contexts/WorkspaceContext';
import { Sidebar } from '../../src/renderer/components/layout/Sidebar';
import { DojoView } from '../../src/renderer/components/dojo/DojoView';
import { workspace, config, analytics, followThrough, report } from './data';
import '../../src/renderer/styles/global.css';
import '../../src/renderer/components/chat/replay/dev-preview/preview.css';

const clone = <T,>(value: T): T => structuredClone(value);
const earlierReport = {
  ...report,
  id: 'synthetic-review-oct29',
  windowStart: '2026-10-01T00:00:00.000Z',
  windowEnd: '2026-10-29T18:00:00.000Z',
  startedAt: '2026-10-29T18:00:00.000Z',
  completedAt: '2026-10-29T18:02:00.000Z',
};
const dojo: MezairAPI['dojo'] = {
  getConfig: async () => clone(config),
  updateConfig: async (_id, input) => clone(Object.assign(config, input)),
  listReports: async () => clone([report, earlierReport]),
  getReport: async (id) => clone(id === earlierReport.id ? earlierReport : report),
  getAnalytics: async (_id, days) => clone(analytics(days)),
  setRecommendationState: async (_workspaceId, reportId, key, status) => {
    const next = {
      reportId,
      key,
      status,
      updatedAt: '2026-11-13T18:00:00.000Z',
      appliedAt: status === 'applied' ? '2026-11-13T18:00:00.000Z' : null,
    };
    const existing = followThrough.findIndex((s) => s.reportId === reportId && s.key === key);
    if (existing >= 0) followThrough[existing] = next;
    else followThrough.push(next);
    return clone(next);
  },
  // Keep demonstration actions local. Captures never invoke these controls.
  runNow: async () => clone(report),
  savePrice: async () => {
    throw new Error('Price changes are unavailable in this screenshot preview.');
  },
  setDelivery: async () => {
    throw new Error('Delivery changes are unavailable in this screenshot preview.');
  },
};
window.mezair = {
  dojo,
  workspace: {
    list: async () => [{ ...clone(workspace), repoCount: workspace.repos.length }],
    get: async () => clone(workspace),
    activityFeed: async () => [],
    bootstrapStatus: async () => ({ recipe: null, approved: false }),
  },
  settings: {
    get: async () => ({
      activeWorkspaceId: workspace.id,
      llmProvider: 'codex',
      enabledLlmProviders: ['codex'],
    }),
    update: async () => undefined,
  },
  run: { detectAllScripts: async () => ({}), onStarted: () => () => {}, onStopped: () => () => {} },
} as unknown as MezairAPI;

createRoot(document.getElementById('root')!).render(
  <MemoryRouter initialEntries={['/dojo']}>
    <WorkspaceProvider>
      <div className="flex h-screen overflow-hidden bg-bg-primary text-text-primary">
        <Sidebar
          userRole="developer"
          cloudFeaturesEnabled={true}
          reserveTitlebarSpace={false}
          onCreateWorkspace={() => {}}
        />
        <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-bg-primary">
          <DojoView />
        </main>
      </div>
    </WorkspaceProvider>
  </MemoryRouter>,
);
