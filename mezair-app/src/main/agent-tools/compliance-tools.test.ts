import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentToolSessionContext } from './dispatch.js';
import { complianceToolProvider } from './compliance-tools.js';

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  read: vi.fn(),
  submit: vi.fn(),
  action: vi.fn(),
}));
vi.mock('electron', () => ({ dialog: { showMessageBox: mocks.confirm } }));
vi.mock('../services/compliance-project.service.js', () => ({
  scopedComplianceProject: mocks.read,
  submitComplianceEvidence: mocks.submit,
  complianceAction: mocks.action,
}));
const context: AgentToolSessionContext = {
  sessionId: 'session',
  appThreadId: 'thread',
  workspaceId: 'work',
  provider: 'codex',
  repoIds: ['app'],
  mode: 'on-request',
  features: ['compliance'],
};
const project = {
  id: 'id',
  name: 'Portal',
  workspace: 'Personal',
  readOnly: false,
  packs: [
    {
      name: 'DPIA',
      revision: 2,
      missingRequirements: [{ label: 'Retention' }],
      values: { secret: 'private text' },
    },
  ],
  audits: [{ id: 'open', status: 'running', name: 'Review' }],
};
const proposal = {
  repoId: 'app',
  fact: 'Retain tickets for 30 days',
  sourceLabel: 'ADR 3',
  extra: 'private text',
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.read.mockResolvedValue(project);
});
describe('project-scoped Compliance tools', () => {
  it('blocks out-of-scope reads and read-only or disallowed mutations', async () => {
    await expect(
      complianceToolProvider.call(context, 'compliance_status', { repoId: 'other' }),
    ).rejects.toThrow('scope');
    for (const ctx of [
      { ...context, mode: 'read-only' as const },
      { ...context, features: [] },
    ]) {
      await expect(
        complianceToolProvider.call(ctx, 'compliance_record_evidence', proposal),
      ).rejects.toThrow('unavailable');
    }
    expect(mocks.read).not.toHaveBeenCalled();
  });
  it('shares only status, never pack content, with the agent', async () => {
    const status = await complianceToolProvider.call(context, 'compliance_status', {
      repoId: 'app',
    });
    expect(JSON.stringify(status)).toContain('Retention');
    expect(JSON.stringify(status)).not.toContain('private text');
    expect(mocks.read).toHaveBeenCalledWith('work', 'app');
  });
  it('sends the exact preview after an explicit acceptance', async () => {
    mocks.confirm.mockResolvedValueOnce({ response: 0 }).mockResolvedValueOnce({ response: 1 });
    await complianceToolProvider.call(context, 'compliance_record_evidence', proposal);
    expect(mocks.submit).not.toHaveBeenCalled();
    await complianceToolProvider.call(context, 'compliance_record_evidence', proposal);
    expect(mocks.submit).toHaveBeenCalledWith(
      'work',
      {
        fact: proposal.fact,
        sourceLabel: proposal.sourceLabel,
        projectId: 'id',
        idempotencyKey: expect.any(String),
      },
      'app',
    );
    expect(mocks.confirm.mock.calls[0][0].detail).toContain(proposal.fact);
    expect(mocks.confirm.mock.calls[0][0].defaultId).toBe(0);
  });
  it('requires a running project audit and a human decision to submit a finding', async () => {
    const finding = {
      repoId: 'app',
      auditId: 'missing',
      category: 'Storage',
      summary: 'No expiry found',
      title: 'Retention',
      severity: 'medium',
      sourceLabel: 'ADR 7',
      evidenceExcerpt: 'Missing retention schedule',
      recommendation: 'Choose a deletion interval.',
    };
    await expect(
      complianceToolProvider.call(context, 'compliance_record_finding', finding),
    ).rejects.toThrow('running audit');
    mocks.confirm.mockResolvedValueOnce({ response: 1 });
    await complianceToolProvider.call(context, 'compliance_record_finding', {
      ...finding,
      auditId: 'open',
    });
    expect(mocks.action).toHaveBeenCalledWith(
      'work',
      expect.objectContaining({ action: 'finding', auditId: 'open', projectId: 'id' }),
      'app',
    );
  });
});
