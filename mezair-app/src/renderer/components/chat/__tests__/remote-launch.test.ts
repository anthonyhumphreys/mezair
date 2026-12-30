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
  credential: 'codex-account',
  retry: false,
  limits: { maxTtlSeconds: 1800, maxConcurrent: 1, routes: ['codex-account', 'openai-api'] },
} as const;
describe('chat destination checks', () => {
  it('explains worker status without turning an ambiguous submission into a new job', () => {
    const remote = { ...base, target: 'mac', trusted: true, credential: 'target-local' as const };
    expect(remoteDestinationError(remote)).toBeNull();
    expect(remoteDestinationError({ ...remote, worker: { state: 'disabled' } })).toContain(
      'allow this device',
    );
    expect(remoteDestinationError({ ...remote, worker: { state: 'offline' } })).toContain(
      'offline',
    );
    expect(
      remoteDestinationError({ ...remote, worker: { state: 'offline' }, retry: true }),
    ).toBeNull();
    expect(
      remoteDestinationError({
        ...remote,
        worker: { state: 'ready', capabilities: ['start-session'] },
      }),
    ).toBeNull();
    expect(
      remoteDestinationError({
        ...remote,
        worker: { state: 'ready', capabilities: ['workflow-node'] },
      }),
    ).toContain('cannot run chats');
  });
  it('never silently redirects a disconnected device or cloud thread to a local run', () => {
    expect(invalidateDestination('local')).toBe('local');
    for (const current of ['laptop', HOSTED_CHAT_TARGET, LOST_CHAT_TARGET]) {
      const target = invalidateDestination(current);
      expect(target).toBe(LOST_CHAT_TARGET);
      expect(remoteDestinationError({ ...base, target })).toMatch(/connection changed/);
    }
  });
  it('blocks new allocations without an eligible route or available slots', () => {
    expect(remoteDestinationError({ ...base, hostedEnabled: false })).toMatch(/unavailable/);
    expect(remoteDestinationError({ ...base, limits: undefined })).toMatch(/Checking/);
    expect(remoteDestinationError({ ...base, limits: 'unavailable' })).toMatch(/verify/);
    const occupied = { ...base, limits: { ...base.limits, availableSlots: 0 } };
    expect(remoteDestinationError(occupied)).toMatch(/in use/);
    expect(remoteDestinationError({ ...occupied, retry: true })).toBeNull();
    expect(remoteDestinationError(base)).toBeNull();
  });
  it('checks the selected login method with no fallback', () => {
    expect(
      remoteDestinationError({ ...base, limits: { maxConcurrent: 1, maxTtlSeconds: 1800 } }),
    ).toMatch(/unavailable/);
    expect(remoteDestinationError({ ...base, credential: 'codex-host-auth' })).toMatch(
      /unavailable/,
    );
    expect(
      remoteDestinationError({
        ...base,
        target: 'my-device',
        trusted: true,
        credential: 'codex-host-auth',
        codexAuth: undefined,
      }),
    ).toMatch(/cannot be transferred/);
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
  it('only offers included inference on the explicitly configured managed route and model', () => {
    const allowance = {
      includedModel: 'selected',
      includedRequestsRemaining: 2,
      computeSecondsRemaining: 300,
      resetsAt: '2027-01-01',
    };
    const input = {
      ...base,
      model: 'selected',
      credential: 'mezair-included',
      limits: { ...base.limits, allowance, routes: ['mezair-included'] },
    } as const;
    expect(remoteDestinationError(input)).toBeNull();
    expect(remoteDestinationError({ ...input, model: 'other' })).toMatch(/Choose selected/);
    expect(remoteDestinationError({ ...input, target: 'my-device', trusted: true })).toMatch(
      /requires/,
    );
    expect(
      remoteDestinationError({ ...input, limits: { ...input.limits, maxTtlSeconds: 0 } }),
    ).toMatch(/minute/);
    expect(
      remoteDestinationError({
        ...input,
        limits: { ...input.limits, allowance: { ...allowance, includedRequestsRemaining: 0 } },
      }),
    ).toMatch(/No included/);
    expect(workerCredential(true, 'claude', 'target-local')).toBe('claude-terminal');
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
    ['cursor', 'Grok Build SDK'],
    ['openai', 'OpenAI'],
    ['llmgateway', 'LLMGateway'],
    ['azure', 'Azure Foundry'],
  ] as const) {
    expect(grantDescription('cloud-provider', workerProviderLabel(id, 'cloud-provider'))).toBe(
      'the saved ' + label + ' credential',
    );
  }
});
