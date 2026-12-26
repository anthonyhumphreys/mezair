import { describe, expect, it } from 'vitest';
import { INITIAL_CHAT_MODEL_DEFAULTS, resolveChatModelState } from '../chat-model-state';

const claudeDefault = {
  ...INITIAL_CHAT_MODEL_DEFAULTS,
  provider: 'claude' as const,
  model: 'opus',
  enabledProviders: ['claude' as const, 'codex' as const],
};

describe('resolveChatModelState', () => {
  it('shows a Codex thread on its own model while the default is Claude', () => {
    const state = resolveChatModelState(
      { provider: 'codex', model: 'gpt-6.3-astra', reasoningEffort: 'high' },
      claudeDefault,
    );
    expect(state).toMatchObject({ provider: 'codex', model: 'gpt-6.3-astra' });
    expect(state.options).toContainEqual(
      expect.objectContaining({ provider: 'codex', id: 'gpt-6.3-astra' }),
    );
  });

  it('gives a new thread the default, whichever thread was open before', () => {
    expect(resolveChatModelState(undefined, claudeDefault)).toMatchObject({
      provider: 'claude',
      model: 'opus',
    });
  });

  it('keeps a retired thread model and effort without offering it in new chats', () => {
    const state = resolveChatModelState(
      { provider: 'codex', model: 'gpt-5.6-sol', reasoningEffort: 'high' },
      { ...claudeDefault, codexStatus: { installed: true, configuredForFoundry: false } },
    );
    expect(state).toMatchObject({
      model: 'gpt-5.6-sol',
      reasoningEffort: 'high',
      reasoningOptions: [],
    });
    expect(state.options.some((m) => m.id === state.model)).toBe(false);
  });

  it('replaces an effort the model does not support', () => {
    expect(
      resolveChatModelState(
        { provider: 'codex', model: 'gpt-6.3-astra', reasoningEffort: 'minimal' },
        { ...claudeDefault, codexStatus: { installed: true, configuredForFoundry: false } },
      ).reasoningEffort,
    ).toBe('medium');
  });

  it('keeps a saved effort until the model catalogue has loaded', () => {
    expect(
      resolveChatModelState(
        { provider: 'codex', model: 'my-deployment', reasoningEffort: 'persistent' },
        claudeDefault,
      ).reasoningEffort,
    ).toBe('persistent');
  });
});
