import { afterEach, describe, expect, it } from 'vitest';
import { oneTimeReview } from '../companion-approval.js';
import {
  mintAgentMcpToken,
  recordAgentMcpToolsListed,
  resetAgentMcpRegistryForTests,
  resolveAgentMcpToken,
} from '../agent-mcp/registry.js';
import type { AgentToolSessionContext } from '../../agent-tools/dispatch.js';
import type { CodexEvent } from '../../../shared/types.js';
import { buildApprovalPolicy } from '../../../shared/companion-policy.js';

const once = { kind: 'allow_once', optionId: 'once' };
const request: CodexEvent = {
  type: 'approval_request',
  approvalKind: 'permissions',
  approvalPermissions: { options: [once] },
};
const shell: CodexEvent = {
  ...request,
  approvalCommand: 'git status',
  approvalTool: { name: 'run_command', kind: 'execute' },
  toolInput: { CommandLine: 'git status', WaitMsBeforeAsync: 5000, toolSummary: 'Check the tree' },
};
const review = (event: CodexEvent) => oneTimeReview('agy', 's', '/repo', event);
afterEach(() => resetAgentMcpRegistryForTests());

describe('one-time Companion decisions', () => {
  it('requires complete native commands on the right checkout and a unique option', () => {
    const approved = review(shell);
    expect(approved.reviewId).toBeTruthy();
    expect(review(shell).reviewId).not.toBe(approved.reviewId);
    expect(
      oneTimeReview('muse', 's', '/repo', {
        ...shell,
        approvalTool: { name: 'bash', kind: 'execute' },
        toolInput: { command: 'git status', cwd: '/repo' },
      }).reviewId,
    ).toBeTruthy();
    const invalid: Partial<CodexEvent>[] = [
      { approvalTool: undefined, toolName: 'run_command' },
      { approvalTool: { name: 'other', kind: 'execute' } },
      { approvalTool: { name: 'run_command', kind: 'other' } },
      { approvalPermissions: { options: [once, { kind: 'reject_once', optionId: 'once' }] } },
      { approvalPermissions: { options: [{ kind: 'allow_always', optionId: 'always' }] } },
      { approvalGrantRoot: '/elsewhere' },
      { approvalCwd: '/elsewhere' },
      { toolInput: { ...shell.toolInput, Cwd: '/elsewhere' } },
      { toolInput: { ...shell.toolInput, action: 'delete' } },
      { toolInput: { ...shell.toolInput, CommandLine: 'git clean -fd' } },
    ];
    for (const fields of invalid) expect(review({ ...shell, ...fields }).reviewId).toBeUndefined();
  });

  it.each(['muse', 'agy'] as const)(
    'only lets %s present questions through the current Mezair tools connection',
    (provider) => {
      const call: CodexEvent = {
        ...request,
        approvalTool: {
          kind: 'other',
          name: provider === 'agy' ? 'mcp_mezair_question_ask' : 'mcp__mezair__question_ask',
        },
        toolInput: {
          questions: [{ kind: 'yes_no', id: 'q', question: 'Proceed?' }],
          ...(provider === 'agy' ? { toolSummary: 'Ask' } : {}),
        },
      };
      const check = (fields: Partial<CodexEvent> = {}) =>
        oneTimeReview(provider, 's', '/repo', { ...call, ...fields });
      const issue = () =>
        mintAgentMcpToken(
          's',
          () => ({ sessionId: 's', mode: 'on-request' }) as AgentToolSessionContext,
        );
      const token = issue();
      expect(check().reviewId).toBeUndefined();
      recordAgentMcpToolsListed(resolveAgentMcpToken(token)!.context);
      const oneTime = check();
      expect(oneTime).toMatchObject({ purpose: 'question', reviewId: expect.any(String) });
      const policy = buildApprovalPolicy({
        sessionId: 's',
        requestId: 'rpc',
        requestKey: 'r',
        kind: 'permissions',
        oneTime,
        createdAt: 'now',
      });
      expect(policy.requiresFullReview).toBe(false);
      expect(policy.allowedSurfaces).toEqual(['desktop', 'mobile']);
      expect(
        check({ toolInput: { ...call.toolInput, command: 'hidden' } }).reviewId,
      ).toBeUndefined();
      expect(
        check({
          toolInput: { questions: [{ kind: 'free_text', sensitive: true, question: 'secret' }] },
        }).reviewId,
      ).toBeUndefined();
      expect(
        check({ approvalTool: undefined, toolName: call.approvalTool!.name }).reviewId,
      ).toBeUndefined();
      expect(check({ approvalCommand: 'git status' }).reviewId).toBeUndefined();
      issue();
      expect(check().reviewId).toBeUndefined();
    },
  );
});
