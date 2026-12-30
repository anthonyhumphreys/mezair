import { describe, expect, it } from 'vitest';
import { INITIAL_CHAT_MODEL_DEFAULTS, resolveChatModelState } from '../chat-model-state';

const claudeDefault = {
  ...INITIAL_CHAT_MODEL_DEFAULTS,
  provider: 'claude' as const,
  model: 'opus',
  enabledProviders: ['claude' as const, 'codex' as const],
};

describe('resolveChatModelState', () => {
  it('keeps an Antigravity thread on its CLI variant while discovery refreshes', () => {
    const selection = { provider: 'agy' as const, model: 'gemini-4-hydrogen-low' };
    const defaults = {
      ...INITIAL_CHAT_MODEL_DEFAULTS,
      enabledProviders: ['codex' as const, 'agy' as const],
    };
    const model = { id: selection.model, label: 'Gemini Hydrogen (Low)' };
    const state = resolveChatModelState(selection, {
      ...defaults,
      agyStatus: { installed: true, models: [model] },
    });
    expect(state).toMatchObject({ ...selection, reasoningOptions: [] });
    expect(state.options.filter((m) => m.provider === 'agy')).toMatchObject([
      { id: 'auto' },
      model,
    ]);
    expect(resolveChatModelState(selection, defaults)).toMatchObject(selection);
    expect(resolveChatModelState({ provider: 'agy' }, defaults).model).toBe('auto');
    const disabled = resolveChatModelState(selection, INITIAL_CHAT_MODEL_DEFAULTS);
    expect(disabled).toMatchObject(selection);
    expect(disabled.options.some((option) => option.provider === 'agy')).toBe(false);
  });

  it('offers only Muse Code models and reasoning tiers from the local catalogue', () => {
    const defaults = {
      ...INITIAL_CHAT_MODEL_DEFAULTS,
      enabledProviders: ['codex' as const, 'muse' as const],
      museStatus: {
        state: 'ready' as const,
        models: [
          {
            id: 'muse-fixture',
            label: 'Fixture',
            supportedReasoningEfforts: ['low' as const, 'max' as const],
            defaultReasoningEffort: 'max' as const,
          },
        ],
      },
    };
    const state = resolveChatModelState(
      { provider: 'muse', model: 'muse-fixture', reasoningEffort: 'persistent' },
      defaults,
    );
    expect(state.options.filter((m) => m.provider === 'muse').map((m) => m.id)).toEqual([
      'auto',
      'muse-fixture',
    ]);
    expect(state.reasoningEffort).toBe('max');
    expect(state.reasoningOptions).toEqual(['low', 'max']);
    const auto = resolveChatModelState({ provider: 'muse' }, defaults);
    expect(auto).toMatchObject({ provider: 'muse', model: 'auto', reasoningOptions: [] });
    const missing = resolveChatModelState({ provider: 'muse', model: 'unknown' }, defaults);
    expect(missing.options.some((m) => m.id === 'unknown')).toBe(false);
  });

  it('does not silently move a disabled Muse conversation to a different provider', () => {
    const state = resolveChatModelState(
      { provider: 'muse', model: 'muse-fixture' },
      INITIAL_CHAT_MODEL_DEFAULTS,
    );
    expect(state).toMatchObject({ provider: 'muse', model: 'muse-fixture' });
    expect(state.options.some((item) => item.provider === 'muse')).toBe(false);
    expect(state.options.some((item) => item.provider === 'codex')).toBe(true);
  });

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
