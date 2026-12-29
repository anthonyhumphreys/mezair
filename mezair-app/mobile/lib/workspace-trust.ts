import type { MobileStartChatInput, MobileWorkspaceChallenge } from '../../src/shared/types';

// Desktop allows 20 s to start the provider, then configures the model before acknowledging.
export const CHAT_START_TIMEOUT_MS = 60_000;

export class WorkspaceTrustCancelled extends Error {
  constructor() {
    super('Cancelled before starting the chat.');
  }
}

export type ConfirmWorkspace = (request: MobileWorkspaceChallenge) => Promise<boolean>;

/** Retry exactly once and only for a checkout challenge, never for an ambiguous send failure. */
export async function startWithWorkspaceTrust(
  input: MobileStartChatInput,
  submit: (input: MobileStartChatInput) => Promise<unknown>,
  confirm?: ConfirmWorkspace,
): Promise<unknown> {
  const request: MobileStartChatInput = {
    ...input,
    workspaceTrust: confirm ? { version: 1 } : undefined,
  };
  const result = await submit(request);
  if (!result || typeof result !== 'object' || !('workspaceTrustRequired' in result)) return result;
  const challenge = result.workspaceTrustRequired as MobileWorkspaceChallenge;
  if (
    !confirm ||
    !challenge ||
    typeof challenge.token !== 'string' ||
    !challenge.token ||
    typeof challenge.repoId !== 'string' ||
    !challenge.repoId ||
    typeof challenge.checkout !== 'string' ||
    !challenge.checkout ||
    (challenge.project !== undefined && typeof challenge.project !== 'string') ||
    !['muse', 'codex', 'openai', 'azure', 'llmgateway'].includes(challenge.provider) ||
    (input.provider && input.provider !== challenge.provider) ||
    (input.repoIds?.length && input.repoIds[0] !== challenge.repoId) ||
    'thread' in result ||
    'session' in result
  ) {
    throw new Error('Could not verify the checkout. Refresh and try again.');
  }
  if (!(await confirm(challenge))) throw new WorkspaceTrustCancelled();
  const started = await submit({
    ...request,
    provider: challenge.provider,
    workspaceTrust: { version: 1, token: challenge.token },
  });
  if (started && typeof started === 'object' && 'workspaceTrustRequired' in started)
    throw new Error('The checkout changed. Review it and send again.');
  return started;
}
