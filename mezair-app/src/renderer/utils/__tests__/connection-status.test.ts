import { describe, expect, it, vi } from 'vitest';
import type { AppSettings } from '../../../shared/types';
import { checkConfiguredConnections } from '../connection-status';

function client() {
  return {
    checkProviderSetup: vi.fn().mockResolvedValue('installed'),
    testFoundryConnection: vi.fn(),
    testWorkItemProviderConnection: vi.fn().mockResolvedValue({ ok: true }),
    testDocsProviderConnection: vi.fn().mockResolvedValue({ ok: true }),
  };
}

describe('background connection health', () => {
  it('never spends a prompt or tests an unconfigured integration', async () => {
    const api = client();
    const status = await checkConfiguredConnections(
      { llmProvider: 'cursor', workItemProvider: 'ado', docsProvider: 'confluence' } as AppSettings,
      api,
    );
    expect(status).toEqual([
      expect.objectContaining({ label: 'Grok Build', summary: 'Installed', issue: null }),
    ]);
    expect(api.checkProviderSetup).toHaveBeenCalledWith('cursor');
    expect(api.testFoundryConnection).not.toHaveBeenCalled();
    expect(api.testWorkItemProviderConnection).not.toHaveBeenCalled();
    expect(api.testDocsProviderConnection).not.toHaveBeenCalled();
  });

  it('names each failure, retains successes, and gives the correct repair destination', async () => {
    const api = client();
    api.checkProviderSetup.mockResolvedValue('locked');
    api.testDocsProviderConnection.mockRejectedValue(new Error('private response'));
    const status = await checkConfiguredConnections(
      {
        llmProvider: 'openai',
        workItemProvider: 'ado',
        adoOrganizationUrl: 'https://example.test',
        adoPat: '••••••••',
        docsProvider: 'confluence',
        confluenceBaseUrl: 'https://example.test',
        confluencePat: '••••••••',
      } as AppSettings,
      api,
    );
    expect(status).toMatchObject([
      {
        label: 'OpenAI',
        settingsTarget: 'privacy#credential-storage',
        issue: expect.stringContaining('Unlock'),
      },
      { label: 'Azure DevOps', settingsTarget: 'delivery#work-items', issue: null },
      {
        label: 'Confluence',
        settingsTarget: 'delivery#docs',
        issue: expect.stringContaining('URL'),
      },
    ]);
    expect(JSON.stringify(status)).not.toContain('private');
    expect(api.testFoundryConnection).not.toHaveBeenCalled();
  });

  it('respects the active work-item connection and treats a failed check as unknown', async () => {
    const api = client();
    api.checkProviderSetup.mockRejectedValue(new Error('private login details'));
    const status = await checkConfiguredConnections(
      {
        workItemProvider: 'ado',
        adoOrganizationUrl: 'https://example.test',
        adoPat: '••••••••',
        workItemConnections: [{ id: 'active', provider: 'linear' }],
        activeWorkItemConnectionId: 'active',
      } as AppSettings,
      api,
    );
    expect(status).toMatchObject([
      { label: 'Codex CLI', issue: expect.stringContaining('Could not check setup') },
    ]);
    expect(api.testWorkItemProviderConnection).not.toHaveBeenCalled();
  });
});
