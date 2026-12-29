import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/mezair-mesh-scope-test', isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] },
  safeStorage: {},
  powerMonitor: { on: vi.fn() },
}));

import { assertMobileThreadScope } from '../sync-runtime.service.js';

const scoped = { scope: { workspaceIds: ['ws-1'], repositoryIds: ['repo-1'] } } as Parameters<
  typeof assertMobileThreadScope
>[0];

describe('Mesh thread continuation scope', () => {
  it('allows a thread wholly inside the grant', () => {
    expect(() =>
      assertMobileThreadScope(
        scoped,
        { workspaceId: 'ws-1' },
        { workspaceId: 'ws-1', repoIds: ['repo-1'] },
      ),
    ).not.toThrow();
  });

  it('uses the thread workspace when the phone does not name one', () => {
    const workflow: Parameters<typeof assertMobileThreadScope>[1] = { threadId: 'thread-1' };
    const several = {
      scope: { workspaceIds: ['ws-1', 'ws-2'], repositoryIds: [] },
    } as unknown as typeof scoped;
    assertMobileThreadScope(several, workflow, { workspaceId: 'ws-2', repoIds: ['repo-9'] });
    expect(workflow.workspaceId).toBe('ws-2');
  });

  it.each([
    ['another workspace', { workspaceId: 'ws-2', repoIds: ['repo-1'] }],
    ['no workspace', { repoIds: ['repo-1'] }],
    ['unknown repositories', { workspaceId: 'ws-1', repoIds: [] }],
    ['another repository', { workspaceId: 'ws-1', repoIds: ['repo-1', 'repo-2'] }],
  ])('checks the thread itself, not the payload (%s)', (_label, thread) => {
    expect(() => assertMobileThreadScope(scoped, {}, thread)).toThrow('outside the Mesh scope');
  });

  it('rejects a missing thread and a mismatched payload workspace', () => {
    expect(() => assertMobileThreadScope(scoped, {}, null)).toThrow('no longer available');
    expect(() =>
      assertMobileThreadScope(
        scoped,
        { workspaceId: 'ws-1' },
        { workspaceId: 'ws-2', repoIds: [] },
      ),
    ).toThrow('different workspace');
  });
});
