import { describe, expect, it } from 'vitest';
import {
  providerReasoning,
  codexChatDefault,
  visibleCodexModels,
  getCodexModelReasoningOptions,
  resolveCodexReasoningEffort,
} from '../codex-models';

describe('Codex model reasoning options', () => {
  it('uses the documented model catalog when CLI metadata is unavailable', () => {
    expect(getCodexModelReasoningOptions('gpt-6.2-sol')).toEqual({
      defaultReasoningEffort: 'low',
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    });
  });

  it('uses a visible default and never revives retired or hidden choices', () => {
    const models = [
      'codex-auto-review',
      'gpt-reserve',
      'gpt-5.6-luna',
      'gpt-5x',
      'gpt-6.2-sol',
      'gpt-6.3-astra',
    ].map((id) => ({ id }));
    expect(visibleCodexModels(models).map((m) => m.id)).toEqual(['gpt-6.3-astra', 'gpt-6.2-sol']);
    expect(codexChatDefault('gpt-5.6-luna', models)).toBe('gpt-6.3-astra');
    expect(codexChatDefault('gpt-6.2-sol', models)).toBe('gpt-6.2-sol');
    expect(codexChatDefault('gpt-6.3-astra', models.slice(0, -1))).toBe('gpt-6.2-sol');
    expect(codexChatDefault('private', [{ id: 'private', hidden: true }])).toBe('');
  });

  it('keeps Persistent scoped to the correct provider and model', () => {
    const model = {
      supportedReasoningEfforts: ['medium', 'persistent'] as ('medium' | 'persistent')[],
      defaultReasoningEffort: 'persistent' as const,
    };
    expect(providerReasoning('codex', model).defaultReasoningEffort).toBe('persistent');
    expect(providerReasoning('openai', model)).toEqual({
      supportedReasoningEfforts: ['medium'],
      defaultReasoningEffort: 'medium',
    });
    expect(providerReasoning('azure', model).supportedReasoningEfforts).toEqual(['medium']);
  });

  it('prefers detected CLI metadata for the selected model', () => {
    expect(
      getCodexModelReasoningOptions('custom-model', [
        {
          id: 'custom-model',
          displayName: 'Custom model',
          supportedReasoningEfforts: ['minimal', 'low'],
          defaultReasoningEffort: 'minimal',
          serviceTiers: [],
        },
      ]),
    ).toEqual({
      defaultReasoningEffort: 'minimal',
      supportedReasoningEfforts: ['minimal', 'low'],
    });
  });

  it('falls back to the model default when the saved effort is unsupported', () => {
    expect(resolveCodexReasoningEffort('gpt-6.2-sol', 'persistent')).toBe('low');
  });
});
