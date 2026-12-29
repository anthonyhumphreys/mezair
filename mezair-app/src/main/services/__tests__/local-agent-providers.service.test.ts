import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  settings: vi.fn(),
  codex: vi.fn(),
  cursor: vi.fn(),
  claude: vi.fn(),
  devin: vi.fn(),
  gateway: vi.fn(),
  emit: vi.fn(),
}));
vi.mock('../settings.service.js', () => ({ getSettings: mocks.settings }));
vi.mock('../codex-bridge.service.js', () => ({ detectCodexCli: mocks.codex }));
vi.mock('../cursor-bridge.service.js', () => ({ detectCursorCli: mocks.cursor }));
vi.mock('../claude-bridge.service.js', () => ({ getClaudeCliStatus: mocks.claude }));
vi.mock('../devin-bridge.service.js', () => ({ detectDevinCli: mocks.devin }));
vi.mock('../llm-gateway.service.js', () => ({ getLlmGatewayStatus: mocks.gateway }));
vi.mock('../companion-events.service.js', () => ({ emitCompanionEvent: mocks.emit }));

type Service = typeof import('../local-agent-providers.service.js');
let service: Service;

beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  mocks.settings.mockReturnValue({
    llmProvider: 'codex',
    enabledLlmProviders: ['codex', 'claude', 'cursor', 'agy', 'muse'],
    openaiModel: 'gpt-6.3-astra',
    openaiApiKey: 'secret-do-not-return',
  });
  mocks.codex.mockResolvedValue({
    installed: true,
    models: [
      {
        id: 'gpt-6.3-astra',
        displayName: 'Astra',
        supportedReasoningEfforts: ['medium', 'persistent'],
        defaultReasoningEffort: 'medium',
      },
    ],
  });
  mocks.claude.mockResolvedValue({ installed: true, authenticated: false, models: [] });
  mocks.cursor.mockResolvedValue({
    installed: true,
    models: Array.from({ length: 90 }, (_, i) => ({ id: `m${i}`, label: `Model ${i}` })),
  });
  service = await import('../local-agent-providers.service.js');
});

describe('companion providers', () => {
  it('lists enabled providers immediately, then reports what is really available', async () => {
    const first = service.listCompanionProviders();
    expect(first.map((p) => p.id)).toEqual(['codex', 'claude', 'cursor']);
    expect(first.every((p) => !p.available && !p.models.length)).toBe(true);

    await vi.waitFor(() => expect(mocks.emit).toHaveBeenCalledWith('sessions'));
    const [codex, claude, cursor] = service.listCompanionProviders();
    expect(codex).toMatchObject({ available: true, defaultModel: 'gpt-6.3-astra' });
    expect(claude).toMatchObject({ available: false, label: 'Claude Code', reasoningEfforts: [] });
    expect(claude?.unavailableReason).toContain('sign in');
    expect(cursor?.models.length).toBeLessThanOrEqual(41);
    expect(cursor?.models[0]).toEqual({ id: 'auto', label: 'Use CLI default' });
    expect(JSON.stringify(service.listCompanionProviders())).not.toContain('secret');
    expect(mocks.codex).toHaveBeenCalledTimes(1);
  });

  it('preserves a custom default when Codex discovery has no model data', async () => {
    mocks.settings.mockReturnValue({ ...mocks.settings(), openaiModel: 'custom-codex' });
    mocks.codex.mockResolvedValue({ installed: true, models: [] });
    await service.refreshCompanionProviders();
    const [provider] = service.listCompanionProviders();
    expect(provider.defaultModel).toBe('custom-codex');
    expect(provider.models[0]).toMatchObject({ id: 'custom-codex' });
  });

  it('does not advertise a Codex provider with only retired or hidden models', async () => {
    mocks.codex.mockResolvedValue({
      installed: true,
      models: [{ id: 'gpt-5.6-sol' }, { id: 'private', hidden: true }],
    });
    await service.refreshCompanionProviders();
    expect(service.listCompanionProviders()[0]).toMatchObject({
      available: false,
      existingThreadsOnly: true,
      models: [],
      defaultModel: '',
      unavailableReason: expect.stringContaining('No current Codex models'),
    });
  });

  it('keeps desktop preferences separate from individual model capabilities', async () => {
    mocks.settings.mockReturnValue({
      ...mocks.settings(),
      openaiModel: 'gpt-5.6-sol',
      reasoningLevel: 'high',
    });
    mocks.codex.mockResolvedValue({
      installed: true,
      models: [
        { id: 'gpt-5.6-sol', displayName: 'Old' },
        { id: 'private', hidden: true },
        { id: 'gpt-6.2-sol', displayName: 'Sol', supportedReasoningEfforts: ['low'] },
        {
          id: 'gpt-6.3-astra',
          displayName: 'Astra',
          supportedReasoningEfforts: ['high', 'persistent'],
          defaultReasoningEffort: 'high',
        },
      ],
    });
    await service.refreshCompanionProviders();
    const [codex] = service.listCompanionProviders();
    expect(codex).toMatchObject({
      defaultModel: 'gpt-6.3-astra',
      defaultReasoningEffort: 'high',
      models: [
        { id: 'gpt-6.3-astra', supportedReasoningEfforts: ['high', 'persistent'] },
        { id: 'gpt-6.2-sol', supportedReasoningEfforts: ['low'] },
      ],
    });
  });

  it('refreshes sign-in and models on demand, sharing concurrent probes', async () => {
    await service.refreshCompanionProviders();
    expect(service.listCompanionProviders()[1]?.models).toEqual([]);
    const models = [{ id: 'opus', label: 'Opus' }];
    mocks.claude.mockResolvedValue({ installed: true, authenticated: true, models });
    await Promise.all([service.refreshCompanionProviders(), service.refreshCompanionProviders()]);
    expect(mocks.claude).toHaveBeenCalledTimes(2);
    expect(mocks.claude).toHaveBeenLastCalledWith(true);
    expect(service.listCompanionProviders()[1]).toMatchObject({
      available: true,
      models: expect.arrayContaining(models),
    });
  });

  it('does not restore hidden models from the configured default or bundled list', async () => {
    mocks.codex.mockResolvedValue({
      installed: true,
      models: [
        {
          id: 'gpt-6.3-astra',
          displayName: 'Astra',
          supportedReasoningEfforts: ['medium', 'persistent'],
          defaultReasoningEffort: 'medium',
          hidden: true,
        },
      ],
    });
    await service.refreshCompanionProviders();
    expect(service.listCompanionProviders()[0]?.models).toEqual([]);
  });

  it('re-probes when the enabled providers change', async () => {
    service.listCompanionProviders();
    await vi.waitFor(() => expect(mocks.emit).toHaveBeenCalledTimes(1));
    mocks.settings.mockReturnValue({ llmProvider: 'claude', enabledLlmProviders: ['claude'] });
    expect(service.listCompanionProviders().map((p) => p.id)).toEqual(['claude']);
    await vi.waitFor(() => expect(mocks.claude).toHaveBeenCalledTimes(2));
  });

  it('rejects unknown, disabled, unavailable and Desktop-only providers', async () => {
    expect(() => service.resolveCompanionProvider('nope')).toThrow('supported provider');
    expect(() => service.resolveCompanionProvider('devin')).toThrow('Devin is not enabled');
    expect(() => service.resolveCompanionProvider('muse')).toThrow('Desktop chat only');
    expect(() => service.resolveCompanionProvider('agy')).toThrow('Desktop chat only');
    service.listCompanionProviders();
    await vi.waitFor(() => expect(mocks.emit).toHaveBeenCalled());
    expect(() => service.resolveCompanionProvider('claude')).toThrow('Claude Code is not ready');
    expect(service.resolveCompanionProvider('cursor')).toBe('cursor');
  });

  it('falls back to another enabled provider when Antigravity is the default', () => {
    mocks.settings.mockReturnValue({ llmProvider: 'agy', enabledLlmProviders: ['agy', 'claude'] });
    expect(service.resolveCompanionProvider()).toBe('claude');
    mocks.settings.mockReturnValue({ llmProvider: 'agy', enabledLlmProviders: ['agy'] });
    expect(() => service.resolveCompanionProvider()).toThrow('Enable another provider');
  });
});
