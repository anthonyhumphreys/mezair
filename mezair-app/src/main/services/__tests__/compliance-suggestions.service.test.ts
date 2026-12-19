import { beforeEach, describe, expect, it, vi } from 'vitest';
import { complianceSuggestions } from '../compliance-suggestions.service';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  list: vi.fn(),
  work: vi.fn(),
  settings: vi.fn(),
  linked: vi.fn(),
}));

vi.mock('../../db/database.js', () => ({
  getDb: () => ({ prepare: () => ({ get: mocks.get }) }),
}));
vi.mock('../workspace.service.js', () => ({
  getWorkspace: () => ({
    repos: [
      { id: 'a', name: 'Portal', remoteUrl: 'git@example.test:team/portal.git' },
      { id: 'b', name: 'Other', remoteUrl: 'https://example.test/team/other' },
    ],
  }),
}));
vi.mock('../settings.service.js', () => ({ getSettings: mocks.settings }));
vi.mock('../library.service.js', () => ({ listLibraryItems: mocks.list }));
vi.mock('../workitem-context.service.js', () => ({ cachedWorkItemRows: mocks.work }));
vi.mock('../compliance-project.service.js', () => ({ linkedComplianceRepos: mocks.linked }));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.settings.mockReturnValue({ userRole: 'developer' });
  mocks.linked.mockReturnValue(['a']);
  mocks.list.mockResolvedValue([{ title: 'Encrypt backups', body: 'Private notes' }]);
  mocks.get.mockReturnValue({ date: '2026-04-02T12:00:00Z', count: 2, summary: 'Private review' });
  mocks.work.mockReturnValue([
    {
      id: 1,
      repo_url: 'https://example.test/team/portal/',
      title: 'Rotate keys',
      state: 'Done',
      description: 'Private data',
    },
    { id: 2, repo_url: 'https://example.test/team/other', title: 'Other repo' },
    { id: 3, repo_url: 'https://elsewhere.test/team/portal', title: 'Other provider' },
    { id: 4, repo_url: null, title: 'Unscoped work' },
  ]);
});

describe('Compliance evidence suggestions', () => {
  it('offers only the linked repository’s titles and aggregate findings', async () => {
    const items = await complianceSuggestions('workspace');
    expect(mocks.list).toHaveBeenCalledExactlyOnceWith('workspace', { repoId: 'a', kind: 'adr' });
    expect(mocks.work).toHaveBeenCalledExactlyOnceWith('workspace');
    expect(mocks.get.mock.calls).toEqual([['a'], ['a']]);
    expect(items).toEqual([
      { repoId: 'a', sourceLabel: 'Portal · ADR', fact: 'Encrypt backups' },
      {
        repoId: 'a',
        sourceLabel: 'Portal · Security audit',
        fact: 'Security audit completed 2026-04-02 with 2 non-dismissed findings.',
      },
      {
        repoId: 'a',
        sourceLabel: 'Portal · Code review',
        fact: 'Code review completed 2026-04-02 with 2 non-dismissed findings.',
      },
      { repoId: 'a', sourceLabel: 'Portal · Work item 1', fact: 'Rotate keys (Done)' },
    ]);
  });
  it('respects role visibility and rechecks links after awaiting local data', async () => {
    mocks.settings.mockReturnValue({ userRole: 'ba-brm' });
    expect(await complianceSuggestions('workspace')).toHaveLength(2);
    expect(mocks.get).not.toHaveBeenCalled();
    mocks.linked.mockReturnValueOnce(['a']).mockReturnValue([]);
    expect(await complianceSuggestions('workspace')).toEqual([]);
  });
  it('does not query sources when no repositories are linked', async () => {
    mocks.linked.mockReturnValue([]);
    expect(await complianceSuggestions('workspace')).toEqual([]);
    expect(mocks.get).not.toHaveBeenCalled();
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.work).not.toHaveBeenCalled();
  });
});
