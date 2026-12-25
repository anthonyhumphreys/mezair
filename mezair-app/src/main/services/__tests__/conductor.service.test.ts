import { describe, it, expect, vi } from 'vitest';
import {
  voiceBriefing,
  coordinate,
  interpretCall,
  launchInvestigation,
} from '../conductor.service';
import { callLlm } from '../llm.service';
import { startConductorRun } from '../workflow.service';

const repo = { workspaceId: 'w', workspace: 'Site', repoId: 'r', repo: 'api' };
const report = {
  tool: 'report',
  text: 'Check the API.',
  sources: [0],
  proposals: [{ destination: 0, task: 'Trace request' }],
};
vi.mock('../llm.service', () => ({ callLlm: vi.fn() }));
vi.mock('../workflow.service', () => ({ startConductorRun: vi.fn(() => ({ id: 'run' })) }));
vi.mock('../workspace.service', () => ({
  listWorkspaces: () => [
    { id: 'w', name: 'Site' },
    { id: 'other', name: 'Unrelated' },
  ],
}));
vi.mock('../workspace-activity.service', () => ({
  getThreadActivity: () => [
    {
      workspaceId: 'w',
      title: 'Review',
      status: 'warning',
      detail: 'Approval needed',
      route: '/chat?thread=t',
    },
  ],
}));
vi.mock('../../db/database', () => ({
  getDb: () => ({
    prepare: (sql: string) => ({
      all: () => (sql.includes('workspace_repos') ? [repo] : []),
    }),
  }),
}));

describe('Conductor', () => {
  it('resolves references locally and waits for an explicit launch', async () => {
    vi.mocked(callLlm).mockResolvedValueOnce(JSON.stringify(report));
    const reply = await coordinate({ message: 'Check API', history: ['User: Hello'] });
    const [prompt, , , , options] = vi.mocked(callLlm).mock.calls[0];
    expect(prompt).toContain('Approval needed');
    expect(prompt).not.toContain('/chat?thread');
    expect(options?.textOnly).toBe(true);
    expect(reply.sources[0].route).toBe('/chat?thread=t');
    expect(reply.proposals[0]).toEqual({ ...repo, task: 'Trace request' });
    expect(startConductorRun).not.toHaveBeenCalled();
    expect(launchInvestigation(reply.proposals[0])).toBe('run');
    expect(startConductorRun).toHaveBeenCalledWith('w', 'r', 'api', 'Trace request');
  });
  it('rejects stale or mismatched targets', () => {
    expect(() => launchInvestigation({ ...repo, workspaceId: 'other', task: 'Trace' })).toThrow();
    expect(() => launchInvestigation({ ...repo, repo: 'renamed', task: 'Trace' })).toThrow();
  });
  it.each([
    'private prose',
    ...[
      { ...report, tool: 'execute' },
      { ...report, tool: 'ask' },
      { ...report, sources: [2] },
      { ...report, proposals: [...report.proposals, ...report.proposals] },
      { ...report, proposals: [{ destination: '0', task: 'Trace' }] },
      { ...report, proposals: [{ destination: 1, task: 'Trace' }] },
    ].map((value) => JSON.stringify(value)),
  ])('rejects unverified calls %s', (raw) => {
    expect(() =>
      interpretCall(
        raw,
        [{ workspace: 'Site', workspaceId: 'w', title: 'Review', route: '/chat' }],
        [repo],
      ),
    ).toThrow();
  });
  it('accepts a decision without work', () => {
    const question = { tool: 'ask', text: 'Which repo?', sources: [], proposals: [] };
    expect(interpretCall(JSON.stringify(question), [], [])).toEqual(question);
  });
});

describe('voice scope', () => {
  const question = {
    target: 'workspace',
    workspaceId: 'w',
    message: 'What needs attention?',
    history: ['You: Help'],
  };
  it('limits context to a workspace and returns speech without executable proposals', async () => {
    vi.mocked(callLlm).mockResolvedValueOnce(JSON.stringify(report));
    const answer = await voiceBriefing(question);
    expect(answer).toEqual({ answer: report.text });
    const [prompt, , , , options] = vi.mocked(callLlm).mock.calls.at(-1)!;
    expect(prompt).not.toContain('Unrelated');
    expect(prompt).toContain('Approval needed');
    expect(options?.textOnly).toBe(true);
  });
  it('limits Conductor to the active grant, including sources and destinations', async () => {
    vi.mocked(callLlm).mockResolvedValueOnce(
      JSON.stringify({ tool: 'report', text: 'No updates.', sources: [], proposals: [] }),
    );
    await voiceBriefing({ target: 'conductor', message: 'Update', history: [] }, ['other']);
    const [prompt] = vi.mocked(callLlm).mock.calls.at(-1)!;
    expect(prompt).toContain('Unrelated');
    expect(prompt).not.toContain('Approval needed');
    expect(prompt).not.toContain('Site');
  });
  it('never broadens an expired, ambiguous or unauthorized destination', async () => {
    const before = vi.mocked(callLlm).mock.calls.length;
    await expect(voiceBriefing(question, ['other'])).rejects.toThrow();
    await expect(voiceBriefing({ ...question, workspaceId: 'gone' })).rejects.toThrow();
    await expect(voiceBriefing({ ...question, target: 'conductor' })).rejects.toThrow();
    await expect(voiceBriefing({ ...question, history: Array(7).fill('x') })).rejects.toThrow();
    expect(vi.mocked(callLlm).mock.calls.length).toBe(before);
  });
});
