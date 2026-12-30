import { describe, expect, it } from 'vitest';
import type {
  CodexCliStatus,
  CursorCliStatus,
  DevinCliStatus,
  LlmGatewayStatus,
} from '../../../shared/types';
import { resolveModelReasoningEffort } from '../../../shared/codex-models';
import { buildChatModelOptions } from '../chat-model-options';

describe('buildChatModelOptions', () => {
  it('offers the Antigravity default without inventing models when discovery is unavailable', () => {
    const options = buildChatModelOptions(['codex', 'agy'], 'agy', 'stale-model', null, null);
    expect(options.filter((option) => option.provider === 'agy')).toEqual([
      expect.objectContaining({
        id: 'auto',
        label: 'Auto (Antigravity default)',
        supportedReasoningEfforts: [],
        serviceTiers: [],
      }),
    ]);
  });
  it('offers Claude CLI default and all available models without Codex reasoning controls', () => {
    const options = buildChatModelOptions(
      ['codex', 'claude'],
      'claude',
      'haiku',
      null,
      null,
      null,
      null,
      {
        installed: true,
        authenticated: true,
        models: [
          { id: 'auto', label: 'Use CLI default' },
          { id: 'haiku', label: 'Haiku' },
          { id: 'sonnet', label: 'Sonnet' },
          { id: 'opus', label: 'Opus' },
        ],
      },
    );
    const claude = options.filter((option) => option.provider === 'claude');
    expect(claude.map((option) => option.id)).toEqual(['auto', 'haiku', 'sonnet', 'opus']);
    expect(
      claude.every(
        (option) =>
          option.supportedReasoningEfforts.length === 0 && option.serviceTiers.length === 0,
      ),
    ).toBe(true);
  });
  it('does not invent gateway models or reasoning capabilities when its catalog is unavailable', () => {
    const options = buildChatModelOptions(
      ['llmgateway'],
      'llmgateway',
      'selected-gateway-model',
      null,
      null,
      null,
    );
    expect(options).toEqual([
      expect.objectContaining({
        provider: 'llmgateway',
        id: 'selected-gateway-model',
        supportedReasoningEfforts: [],
      }),
    ]);
    expect(buildChatModelOptions(['llmgateway'], 'llmgateway', '', null, null)).toEqual([]);
  });
  it('uses bundled Codex models when the local catalog is unavailable', () => {
    const options = buildChatModelOptions(['codex'], 'codex', 'gpt-6.3-astra', null, null);

    expect(options[0]).toMatchObject({
      provider: 'codex',
      id: 'gpt-6.3-astra',
      label: 'GPT-6.3 Astra',
      defaultReasoningEffort: 'medium',
    });
    expect(options[0].supportedReasoningEfforts).toContain('ultra');
    expect(options[0].supportedReasoningEfforts).toContain('persistent');
    expect(options[0].supportedReasoningEfforts).not.toContain('minimal');
  });

  it.each([
    ['legacy', 'Cursor'],
    ['unified', 'Grok Build'],
  ] as const)(
    'uses the %s catalog without pretending reasoning is independent',
    (runtime, label) => {
      const cursorStatus: CursorCliStatus = {
        installed: true,
        runtime,
        models: [
          { id: 'auto', label: 'Auto (current, default)' },
          {
            id: 'claude-fable-5-thinking-high',
            label: 'Fable 5 1M Thinking High',
          },
        ],
      };

      expect(
        buildChatModelOptions(
          ['cursor'],
          'cursor',
          'claude-fable-5-thinking-high',
          null,
          cursorStatus,
        ),
      ).toEqual([
        expect.objectContaining({
          provider: 'cursor',
          id: 'auto',
          label: `Auto (${label} default)`,
        }),
        {
          provider: 'cursor',
          id: 'claude-fable-5-thinking-high',
          label: 'Fable 5 1M Thinking High',
          description: `Detected from the local ${label} CLI model catalog.`,
          supportedReasoningEfforts: [],
          defaultReasoningEffort: 'medium',
          serviceTiers: [],
        },
      ]);
    },
  );

  it('keeps Cursor selectable as a secondary provider when its catalog is unavailable', () => {
    const options = buildChatModelOptions(['codex', 'cursor'], 'codex', 'gpt-6.3-astra', null, {
      installed: true,
      models: [],
      error: 'Cursor models unavailable',
    });

    expect(options).toContainEqual(
      expect.objectContaining({
        provider: 'cursor',
        id: 'auto',
        label: 'Auto (Grok Build default)',
      }),
    );
  });

  it('keeps a custom configured model visible when it is absent from the catalog', () => {
    const codexStatus: CodexCliStatus = {
      installed: true,
      configuredForFoundry: false,
      models: [],
    };

    const options = buildChatModelOptions(
      ['azure'],
      'azure',
      'deployment-review',
      codexStatus,
      null,
    );

    expect(options[0]).toMatchObject({
      id: 'deployment-review',
      label: 'deployment-review',
      description: 'Custom model or deployment selected under Settings → Providers & models.',
    });
    expect(options.some((option) => option.id === 'gpt-6.3-astra')).toBe(true);
  });

  it('carries provider-advertised service tiers into the chat model capability', () => {
    const codexStatus: CodexCliStatus = {
      installed: true,
      configuredForFoundry: false,
      models: [
        {
          id: 'gpt-6.3-astra',
          displayName: 'GPT-6.3 Astra',
          hidden: false,
          supportedReasoningEfforts: ['low', 'medium', 'high'],
          serviceTiers: [{ id: 'priority', name: 'Fast', description: 'Faster provider service.' }],
        },
      ],
    };

    expect(
      buildChatModelOptions(['codex'], 'codex', 'gpt-6.3-astra', codexStatus, null)[0].serviceTiers,
    ).toEqual([{ id: 'priority', name: 'Fast', description: 'Faster provider service.' }]);
  });

  it('combines models from every enabled provider without assigning models to the wrong driver', () => {
    const cursorStatus: CursorCliStatus = {
      installed: true,
      models: [{ id: 'cursor-auto', label: 'Cursor Auto' }],
    };

    const options = buildChatModelOptions(
      ['codex', 'cursor'],
      'codex',
      'gpt-6.3-astra',
      null,
      cursorStatus,
    );

    expect(
      options.some((option) => option.provider === 'codex' && option.id === 'gpt-6.3-astra'),
    ).toBe(true);
    expect(
      options.some((option) => option.provider === 'cursor' && option.id === 'cursor-auto'),
    ).toBe(true);
    expect(
      options.some((option) => option.provider === 'cursor' && option.id === 'gpt-6.3-astra'),
    ).toBe(false);
  });

  it('uses the local Devin catalog with an auto option pinned to the detected default', () => {
    const devinStatus: DevinCliStatus = {
      installed: true,
      models: [
        { id: 'swe-2-max', label: 'SWE-2 Max' },
        { id: 'claude-opus-5-high', label: 'Claude Opus 5 High' },
      ],
      defaultModel: 'swe-2-max',
    };

    expect(
      buildChatModelOptions(['devin'], 'devin', 'swe-2-max', null, null, null, devinStatus),
    ).toEqual([
      expect.objectContaining({
        provider: 'devin',
        id: 'auto',
        label: 'Auto (swe-2-max default)',
      }),
      {
        provider: 'devin',
        id: 'swe-2-max',
        label: 'SWE-2 Max',
        description: 'Detected from the local Devin CLI model catalog.',
        supportedReasoningEfforts: [],
        defaultReasoningEffort: 'medium',
        serviceTiers: [],
      },
      {
        provider: 'devin',
        id: 'claude-opus-5-high',
        label: 'Claude Opus 5 High',
        description: 'Detected from the local Devin CLI model catalog.',
        supportedReasoningEfforts: [],
        defaultReasoningEffort: 'medium',
        serviceTiers: [],
      },
    ]);
  });

  it('keeps Devin selectable when its catalog is unavailable', () => {
    const options = buildChatModelOptions(
      ['codex', 'devin'],
      'codex',
      'gpt-6.3-astra',
      null,
      null,
      null,
      {
        installed: false,
        models: [],
      },
    );

    expect(options).toContainEqual(
      expect.objectContaining({
        provider: 'devin',
        id: 'auto',
        label: 'Auto (Devin default)',
      }),
    );
  });

  it('scopes reasoning to the provider when model IDs overlap', () => {
    const model = { id: 'shared', displayName: 'Shared', serviceTiers: [] };
    const options = buildChatModelOptions(
      ['codex', 'llmgateway'],
      'llmgateway',
      model.id,
      {
        installed: true,
        configuredForFoundry: false,
        models: [{ ...model, supportedReasoningEfforts: ['medium', 'persistent'] }],
      },
      null,
      {
        connected: true,
        credentialStatus: 'valid',
        billingMode: 'devpass',
        models: [
          { ...model, supportedReasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'high' },
          { ...model, id: 'gpt-5.6-sol', supportedReasoningEfforts: [] },
        ],
      },
    );
    const codex = options.find((entry) => entry.provider === 'codex');
    const gateway = options.find(
      (entry) => entry.provider === 'llmgateway' && entry.id === model.id,
    );
    expect(codex?.supportedReasoningEfforts).toEqual(['medium', 'persistent']);
    expect(resolveModelReasoningEffort(codex, 'persistent')).toBe('persistent');
    expect(gateway?.supportedReasoningEfforts).toEqual(['low', 'high']);
    expect(resolveModelReasoningEffort(gateway, 'persistent')).toBe('high');
    expect(options.find((entry) => entry.id === 'gpt-5.6-sol')?.supportedReasoningEfforts).toEqual(
      [],
    );
  });

  it('uses LLMGateway models only for the gateway provider', () => {
    const llmGatewayStatus: LlmGatewayStatus = {
      connected: true,
      credentialStatus: 'valid',
      billingMode: 'devpass',
      models: [
        {
          id: 'claude-sonnet-4-6',
          displayName: 'Claude Sonnet 4.6',
          supportedReasoningEfforts: ['low', 'medium', 'high'],
          defaultReasoningEffort: 'medium',
          serviceTiers: [],
        },
      ],
    };

    const options = buildChatModelOptions(
      ['llmgateway'],
      'llmgateway',
      'claude-sonnet-4-6',
      null,
      null,
      llmGatewayStatus,
    );

    expect(options).toEqual([
      expect.objectContaining({
        provider: 'llmgateway',
        id: 'claude-sonnet-4-6',
        label: 'Claude Sonnet 4.6',
      }),
    ]);
  });
});
