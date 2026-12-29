import { randomUUID } from 'node:crypto';
import type { CodexEvent, MobileApprovalRequest } from '../../shared/types.js';
import { hasListedAgentMcpTools } from './agent-mcp/registry.js';

type Review = NonNullable<MobileApprovalRequest['oneTime']>;

/** Only a complete native request may get a review ID. A display title is never sufficient. */
export function oneTimeReview(
  provider: Review['provider'],
  sessionId: string,
  cwd: string,
  event: CodexEvent,
): Review {
  const review: Review = { provider, tool: event.toolName };
  const options = event.approvalPermissions?.options;
  const input = event.toolInput;
  const tool = event.approvalTool;
  if (
    !Array.isArray(options) ||
    !input ||
    !tool ||
    event.approvalGrantRoot ||
    event.approvalKind !== 'permissions'
  )
    return review;
  const once = options.filter((option) => option?.kind === 'allow_once');
  if (
    once.length !== 1 ||
    typeof once[0].optionId !== 'string' ||
    !once[0].optionId ||
    options.filter((o) => o?.optionId === once[0].optionId).length !== 1
  )
    return review;

  // A grant to present a question is separate from the later decision to answer it.
  const ask = provider === 'muse' ? 'mcp__mezair__question_ask' : 'mcp_mezair_question_ask';
  const summary = provider === 'agy' && typeof input.toolSummary === 'string';
  if (
    tool.kind === 'other' &&
    tool.name === ask &&
    !event.approvalCommand &&
    !event.approvalCwd &&
    hasListedAgentMcpTools(sessionId) &&
    Object.keys(input).every(
      (k) => k === 'questions' || k === 'title' || (summary && k === 'toolSummary'),
    ) &&
    Array.isArray(input.questions) &&
    input.questions.length > 0 &&
    input.questions.length <= 4 &&
    input.questions.every(
      (q) =>
        q &&
        typeof q.question === 'string' &&
        !q.sensitive &&
        ['yes_no', 'free_text', 'single_choice', 'multiple_choice'].includes(q.kind),
    ) &&
    Buffer.byteLength(JSON.stringify(input)) <= 16_384
  )
    return { ...review, purpose: 'question', reviewId: randomUUID() };

  const command = event.approvalCommand;
  if (
    tool.kind !== 'execute' ||
    !command ||
    (event.approvalCwd !== undefined && event.approvalCwd !== cwd)
  )
    return review;
  const complete =
    provider === 'agy'
      ? tool.name === 'run_command' &&
        input.CommandLine === command &&
        Object.keys(input).every(
          (key) =>
            key === 'CommandLine' ||
            (key === 'Cwd' && input.Cwd === cwd) ||
            (key === 'WaitMsBeforeAsync' && Number.isSafeInteger(input.WaitMsBeforeAsync)) ||
            (key === 'toolSummary' && summary),
        )
      : tool.name === 'bash' &&
        input.command === command &&
        Object.keys(input).every(
          (key) => key === 'command' || (key === 'cwd' && input.cwd === cwd),
        );
  return complete ? { ...review, reviewId: randomUUID() } : review;
}
