import { describe, it, expect } from 'vitest';
import {
  grantDescription,
  HOSTED_CHAT_TARGET,
  invalidateDestination,
  LOST_CHAT_TARGET,
  remoteDestinationError,
  workerCredential,
  workerProviderLabel,
} from '../remote-launch';

const base = {
  target: HOSTED_CHAT_TARGET,
  trusted: false,
  hostedEnabled: true,
  provider: 'codex',
  codexAuth: { hostLogin: true, savedApiKey: false },
  credential: 'codex-host-auth',
  retry: false,
  limits: { maxTtlSeconds: 1800, maxConcurrent: 1 },
} as const;
describe('chat destination checks', () => {
  it('never silently redirects a disconnected device or cloud thread to a local run', () => {
    expect(invalidateDestination('local')).toBe('local');
    for (const current of ['laptop', HOSTED_CHAT_TARGET, LOST_CHAT_TARGET]) {
      const target = invalidateDestination(current);
      expect(target).toBe(LOST_CHAT_TARGET);
      expect(remoteDestinationError({ ...base, target })).toMatch(/connection changed/);
    }
  });
  it('blocks new allocations when unavailable and supports older backends', () => {
    expect(remoteDestinationError({ ...base, hostedEnabled: false })).toMatch(/unavailable/);
    expect(remoteDestinationError({ ...base, limits: undefined })).toMatch(/Checking/);
    expect(remoteDestinationError({ ...base, limits: 'unavailable' })).toMatch(/verify/);
    const occupied = { ...base, limits: { ...base.limits, availableSlots: 0 } };
    expect(remoteDestinationError(occupied)).toMatch(/in use/);
    expect(remoteDestinationError({ ...occupied, retry: true })).toBeNull();
    expect(remoteDestinationError(base)).toBeNull();
  });
  it('checks the selected login method with no fallback', () => {
    expect(remoteDestinationError({ ...base, codexAuth: undefined })).toMatch(
      /cannot be transferred/,
    );
    expect(remoteDestinationError({ ...base, credential: 'openai-api-key' })).toMatch(
      /Save an OpenAI API key/,
    );
    expect(
      remoteDestinationError({ ...base, codexAuth: undefined, credential: 'codex-account' }),
    ).toBeNull();
    expect(remoteDestinationError({ ...base, target: 'laptop' })).toMatch(/trusted/);
    expect(
      remoteDestinationError({
        ...base,
        target: 'laptop',
        trusted: true,
        credential: 'target-local',
        codexAuth: undefined,
      }),
    ).toBeNull();
  });
  it('distinguishes interactive sign-in from sending a provider credential', () => {
    expect(grantDescription('codex-account', 'Codex')).toBeNull();
    expect(grantDescription('target-local', 'Codex')).toBeNull();
    expect(grantDescription('codex-host-auth', 'Codex')).toMatch(/this device/);
    expect(grantDescription('openai-api-key', 'Codex')).toMatch(/saved OpenAI/);
    expect(grantDescription('cloud-provider', 'Devin')).toMatch(/Devin/);
    for (const provider of ['openai', 'azure', 'llmgateway', 'devin', 'cursor'] as const) {
      expect(workerCredential(false, provider, 'codex-host-auth')).toBe('target-local');
      expect(workerCredential(true, provider, 'codex-host-auth')).toBe('cloud-provider');
    }
  });
});

it('names the actual saved credential even when the provider shares a CLI driver', () => {
  expect(workerProviderLabel('cursor', 'target-local')).toBe('Grok Build');
  for (const [id, label] of [
    ['cursor', 'Legacy Cursor SDK'],
    ['openai', 'OpenAI'],
    ['llmgateway', 'LLMGateway'],
    ['azure', 'Azure Foundry'],
  ] as const) {
    expect(grantDescription('cloud-provider', workerProviderLabel(id, 'cloud-provider'))).toBe(
      'the saved ' + label + ' credential',
    );
  }
});
