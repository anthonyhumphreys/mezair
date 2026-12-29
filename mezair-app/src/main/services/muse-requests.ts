import { randomUUID } from 'node:crypto';
import type { ApprovalHandler, MuseClient, Session } from '@muse-code/sdk';
import { withinQuestionLimits } from '../../shared/agent-ui-intents.js';
import { museInput, record } from './muse-events.js';
import { MuseError, museResponse } from './muse-bridge.service.js';

type Json = Record<string, unknown>;
type Question = ReturnType<Session['fold']['pendingUserInputs']>[number]['questions'][number];
type Answer = Parameters<Session['answerUserInput']>[1][number];

function questionLimits({ selection, options }: Question) {
  return {
    minSelections: selection.minSelections ?? 1,
    maxSelections: selection.mode === 'multiple' ? (selection.maxSelections ?? options.length) : 1,
    maxTextLength: 500,
  };
}

export function museAnswer(question: Question, response: unknown): Answer | undefined {
  const { answers } = record(response);
  if (
    !Array.isArray(answers) ||
    !answers.length ||
    !answers.every((a) => typeof a === 'string' && a.trim())
  )
    return;
  const questionId = question.id;
  const limits = questionLimits(question);
  if (!answers.every((a) => question.options.some((o) => o.label === a))) {
    if (answers.length !== 1 || answers[0].length > limits.maxTextLength)
      throw new MuseError('Muse Code accepts one custom answer of up to 500 characters.');
    return { questionId, freeText: answers[0] };
  }
  if (!withinQuestionLimits(answers, limits))
    throw new MuseError('The selection is outside the limits for this Muse Code question.');
  return question.selection.mode === 'multiple'
    ? { questionId, selectedLabels: answers }
    : { questionId, selectedLabel: answers[0] };
}

/** Correlate each human decision with one presentation, including revised requests. */
export class MuseRequests {
  // Muse can replay the server request after the matching notification, even
  // between answer acknowledgement and userInput/settled. Present it once per turn.
  private readonly presentedQuestions = new Set<string>();
  private readonly pending = new Map<string, { id: string; resolve: (reply?: Json) => void }>();
  constructor(
    private readonly send: (message: Json) => void,
    private readonly assertActive: (sessionId: string) => void,
    private readonly fail: (error: MuseError) => void,
  ) {}

  reply(id: string | number, result: Json): void {
    for (const [key, p] of this.pending) {
      if (p.id !== id) continue;
      this.dismiss(key, result);
      return;
    }
  }

  dismiss(key: string, result?: Json): void {
    const request = this.pending.get(key);
    if (!request) return;
    this.pending.delete(key);
    request.resolve(result);
    this.send({ method: 'serverRequest/resolved', params: { requestId: request.id } });
  }

  clear(): void {
    this.presentedQuestions.clear();
    for (const key of this.pending.keys()) this.dismiss(key);
  }

  private ask(key: string, method: string, params: Json): Promise<Json | undefined> {
    this.dismiss(key);
    const id = randomUUID();
    return new Promise((resolve) => {
      this.pending.set(key, { id, resolve });
      this.send({ id, method, params });
    });
  }

  readonly approve: ApprovalHandler = async (request) => {
    const choices = request.availableChoices.filter((c) => c.scope === 'once');
    const allow = choices.find((c) => c.decision === 'approved' && c.choiceId === 'allow_once');
    const deny = choices.find((c) => c.decision === 'abort' || c.decision === 'denied');
    // Never synthesize a choice, grant persistence, or authorize a request replayed on resume.
    if (!deny) throw new MuseError('Muse Code did not offer a one-time rejection.');
    if (!allow) return { choiceId: deny.choiceId };
    this.assertActive(request.sessionId);
    const { subject, toolName, toolCallId } = request;
    const rawInput = museInput(request.rawArgs);
    const target = subject.host ?? subject.path ?? subject.target;
    // Name only a tool whose complete request can be reviewed on a paired phone.
    // Do not give a nested, redirected or broader permission the identity of a simple call.
    const question =
      subject.kind === 'tool' &&
      toolName === 'mcp__mezair__question_ask' &&
      subject.toolName === toolName &&
      Object.keys(subject).every((key) => ['kind', 'toolName'].includes(key));
    const shell =
      subject.kind === 'shell' &&
      toolName === 'bash' &&
      subject.command &&
      subject.command === rawInput.command &&
      (!rawInput.cwd || rawInput.cwd === subject.workspaceRoot) &&
      Object.keys(subject).every((key) => ['kind', 'command', 'workspaceRoot'].includes(key));
    const named = !request.subagentOrigin && !request.reviewerReason && (question || shell);
    const result = await this.ask(request.approvalId, 'session/request_permission', {
      sessionId: request.sessionId,
      toolCall: {
        toolCallId,
        title: toolName,
        ...(named ? { name: toolName } : {}),
        kind: subject.command ? 'execute' : 'other',
        rawInput: {
          ...rawInput,
          ...(subject.command ? { command: subject.command } : {}),
          ...(subject.workspaceRoot ? { cwd: subject.workspaceRoot } : {}),
        },
      },
      _meta: {
        permission: {
          description:
            [
              request.subagentOrigin ? 'Subagent request' : undefined,
              request.reviewerReason,
              target ? [subject.access ?? subject.kind, target].join(' ') : undefined,
            ]
              .filter(Boolean)
              .join(' · ') || undefined,
        },
      },
      options: [
        { optionId: allow.choiceId, name: 'Allow once', kind: 'allow_once' },
        { optionId: deny.choiceId, name: 'Reject', kind: 'reject_once' },
      ],
    });
    const outcome = record(result?.outcome);
    if (outcome.outcome !== 'selected' || outcome.optionId !== allow.choiceId)
      return { choiceId: deny.choiceId };
    this.assertActive(request.sessionId);
    return { choiceId: allow.choiceId };
  };

  questions(client: MuseClient, session: Session): void {
    for (const request of session.fold.pendingUserInputs()) {
      const { userInputId, sessionId, questions } = request;
      if (this.presentedQuestions.has(userInputId)) continue;
      this.assertActive(sessionId);
      this.presentedQuestions.add(userInputId);
      void this.ask(userInputId, 'item/tool/requestUserInput', {
        threadId: sessionId,
        questions: questions.map((q) => ({
          id: q.id,
          header: q.header,
          question: q.question,
          options: q.options.map(({ label, description }) => ({
            label,
            description: description ?? '',
          })),
          allowMultiple: q.selection.mode === 'multiple',
          isOther: q.selection.mode === 'single',
          limits: questionLimits(q),
        })),
      })
        .then(async (result) => {
          if (
            !result ||
            !session.fold.pendingUserInputs().some((q) => q.userInputId === userInputId)
          )
            return;
          this.assertActive(sessionId);
          const values = record(result.answers);
          const answers = questions.map((q) => museAnswer(q, values[q.id]));
          const ack = answers.every((a): a is Answer => a !== undefined)
            ? await museResponse(session.answerUserInput(userInputId, answers))
            : await museResponse(client.command('userInput/cancel', { sessionId, userInputId }));
          if (ack.status !== 'accepted')
            throw new MuseError('Muse Code did not accept the answer. Reopen the chat.');
        })
        .catch((error: unknown) =>
          this.fail(
            error instanceof MuseError
              ? error
              : new MuseError('Muse Code could not accept the answer.'),
          ),
        );
    }
  }
}
