import { describe, expect, it } from 'vitest';
import {
  defaultModelForProvider,
  parseThreadModelSelection,
  resolveThreadModelSelection,
} from '../model-selection';

const claudeDefault = { llmProvider: 'claude' as const, openaiModel: 'opus' };
const codexDefault = { llmProvider: 'codex' as const, openaiModel: 'gpt-6.3-astra' };

describe('model selection', () => {
  it('never lends the default model to a different provider', () => {
    expect(defaultModelForProvider('codex', claudeDefault)).toBe('gpt-6.3-astra');
    expect(defaultModelForProvider('claude', codexDefault)).toBe('auto');
    expect(defaultModelForProvider('llmgateway', codexDefault)).toBe('');
    expect(defaultModelForProvider('claude', claudeDefault)).toBe('opus');
    expect(defaultModelForProvider('openai', codexDefault)).toBe('gpt-6.3-astra');
  });

  it('keeps a thread on its own selection when the default differs', () => {
    const selection = { provider: 'codex' as const, model: 'gpt-6.3-astra' };
    expect(resolveThreadModelSelection(selection, claudeDefault, ['codex', 'claude'])).toEqual(
      selection,
    );
  });

  it('keeps the provider of an older thread that has no recorded model', () => {
    expect(
      resolveThreadModelSelection({ provider: 'codex' }, claudeDefault, ['codex', 'claude']),
    ).toEqual({ provider: 'codex', model: 'gpt-6.3-astra' });
  });

  it('uses the default for new threads and disabled providers', () => {
    const expected = { provider: 'claude', model: 'opus' };
    expect(resolveThreadModelSelection(undefined, claudeDefault, ['claude'])).toEqual(expected);
    expect(
      resolveThreadModelSelection({ provider: 'codex', model: 'gpt-5.5' }, claudeDefault, [
        'claude',
      ]),
    ).toEqual(expected);
  });

  it('rejects malformed stored selections', () => {
    expect(parseThreadModelSelection('{')).toBeUndefined();
    expect(parseThreadModelSelection('{"provider":"nope","model":"x"}')).toBeUndefined();
    expect(
      parseThreadModelSelection('{"provider":"codex","model":" gpt-5.5 ","reasoningEffort":"bad"}'),
    ).toEqual({ provider: 'codex', model: 'gpt-5.5' });
  });
});
