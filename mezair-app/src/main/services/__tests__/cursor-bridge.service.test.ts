import { describe, expect, it } from 'vitest';
import { parseCursorAcpModels, parseCursorModels } from '../cursor-bridge.service';

describe('parseCursorModels', () => {
  it('parses the Cursor CLI model catalog', () => {
    expect(
      parseCursorModels(`Available models

auto - Auto (current, default)
gpt-5.6-sol-high - GPT-5.6 Sol 1M High
claude-fable-5-thinking-high - Fable 5 1M Thinking (NO ZDR)
cursor-grok-4.5-medium - Cursor Grok 4.5 Medium
`),
    ).toEqual([
      { id: 'auto', label: 'Auto (current, default)' },
      { id: 'gpt-5.6-sol-high', label: 'GPT-5.6 Sol 1M High' },
      {
        id: 'claude-fable-5-thinking-high',
        label: 'Fable 5 1M Thinking (NO ZDR)',
      },
      { id: 'cursor-grok-4.5-medium', label: 'Cursor Grok 4.5 Medium' },
    ]);
  });

  it('ignores noise and duplicate model ids', () => {
    expect(parseCursorModels('warning\nmodel-a - Model A\nmodel-a - Again\n')).toEqual([
      { id: 'model-a', label: 'Model A' },
    ]);
  });

  it('reads grouped model config options when the ACP model list is absent', () => {
    const result = {
      configOptions: [
        { id: 'mode', options: [{ value: 'agent' }] },
        {
          id: 'model',
          category: 'model',
          options: [
            { group: 'local', name: 'Local', options: [{ value: 'v2', name: 'Model Two' }] },
            { value: 'v2', name: 'Duplicate' },
            { value: 'v3' },
          ],
        },
      ],
    };
    expect(parseCursorAcpModels(JSON.stringify({ result }))).toEqual([
      { id: 'v2', label: 'Model Two' },
      { id: 'v3', label: 'v3' },
    ]);
  });

  it('prefers concrete ACP model IDs over family names and respects legacy modelState', () => {
    const result = {
      _meta: {
        modelState: { availableModels: [{ modelId: 'm[reasoning=low]', name: 'Model Low' }] },
      },
      configOptions: [{ id: 'model', options: [{ value: 'm' }] }],
    };
    expect(parseCursorAcpModels(JSON.stringify({ result }))).toEqual([
      { id: 'm[reasoning=low]', label: 'Model Low' },
    ]);
  });

  it('parses the Cursor ACP session model catalog', () => {
    expect(
      parseCursorAcpModels(
        [
          JSON.stringify({ method: 'session/update', params: {} }),
          JSON.stringify({
            id: 3,
            result: {
              models: {
                availableModels: [
                  { modelId: 'default[]', name: 'Auto' },
                  { modelId: 'gpt-5.6-sol[reasoning=medium]', name: 'gpt-5.6-sol' },
                  { modelId: 'default[]', name: 'Duplicate auto' },
                  { modelId: '  ', name: 'Blank' },
                ],
              },
            },
          }),
        ].join('\n'),
      ),
    ).toEqual([
      { id: 'default[]', label: 'Auto' },
      { id: 'gpt-5.6-sol[reasoning=medium]', label: 'gpt-5.6-sol' },
    ]);
  });
});
