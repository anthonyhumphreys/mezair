import Database from 'better-sqlite3';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SCHEMA_SQL } from '../../db/schema';
import type { ModelPickerPreferences } from '../../../shared/model-picker';
import { normalizeCustomTheme } from '../../../shared/themes';

const db = new Database(':memory:');
db.exec(SCHEMA_SQL);
vi.mock('../../db/database.js', () => ({ getDb: () => db }));
vi.mock('../auth.service.js', () => ({
  decryptSecret: () => undefined,
  readStoredSecret: () => ({ state: 'not-configured' }),
  encryptSecret: (value: string) => Buffer.from(value),
}));
import { getSettings, resetOnboardingState, updateSettings } from '../settings.service';

beforeEach(() => {
  db.exec('DELETE FROM settings; INSERT INTO settings (id) VALUES (1)');
});
afterAll(() => db.close());

it('resumes onboarding without a workspace and resets the role and tool visibility together', () => {
  expect(getSettings()).toMatchObject({ onboardingStep: 'welcome', showAllTools: false });
  updateSettings({ userRole: 'developer', onboardingStep: 'workspace' });
  updateSettings({ showAllTools: true });
  expect(getSettings()).toMatchObject({
    userRole: 'developer',
    onboardingStep: 'workspace',
    showAllTools: true,
  });
  updateSettings({ onboardingStep: 'done' });
  expect(getSettings().onboardingStep).toBe('done');
  resetOnboardingState();
  expect(getSettings()).toMatchObject({ onboardingStep: 'welcome', showAllTools: false });
  expect(getSettings().userRole).toBeUndefined();
});

it('replaces an obsolete Codex default without rewriting user configuration', () => {
  updateSettings({ llmProvider: 'codex', openaiModel: 'gpt-5.6-terra' });
  expect(getSettings().openaiModel).toBe('gpt-6.3-astra');
  expect(db.prepare('SELECT openai_model FROM settings WHERE id = 1').get()).toEqual({
    openai_model: 'gpt-5.6-terra',
  });
});

describe.each(['agy', 'muse'] as const)('persisted %s settings', (provider) => {
  it('enables the additional provider without changing the configured primary provider or model', () => {
    updateSettings({
      llmProvider: 'codex',
      enabledLlmProviders: ['codex', provider],
      openaiModel: 'gpt-6.1-terra',
    });
    expect(() => updateSettings({ llmProvider: provider, openaiModel: 'auto' })).toThrow(
      'as an additional provider',
    );
    expect(getSettings()).toMatchObject({
      llmProvider: 'codex',
      enabledLlmProviders: ['codex', provider],
      openaiModel: 'gpt-6.1-terra',
    });
  });
});

describe('persisted model picker preferences', () => {
  it('preserves Persistent in the active selection and saved presets', () => {
    const model = 'gpt-6.3-astra';
    updateSettings({
      llmProvider: 'codex',
      openaiModel: model,
      reasoningLevel: 'persistent',
      modelPicker: {
        style: 'dropdown',
        presets: [
          {
            id: 'long',
            label: 'Long task',
            provider: 'codex',
            model,
            reasoningEffort: 'persistent',
          },
        ],
      },
    });
    expect(getSettings()).toMatchObject({
      openaiModel: model,
      reasoningLevel: 'persistent',
      modelPicker: { presets: [{ reasoningEffort: 'persistent' }] },
    });
  });

  it('round-trips cross-provider presets without changing the current model', () => {
    const preferences: ModelPickerPreferences = {
      style: 'slider',
      presets: [
        { id: 'quick', label: 'Quick', provider: 'cursor', model: 'auto' },
        {
          id: 'deep',
          label: 'Deep work',
          provider: 'llmgateway',
          model: 'vendor/model',
          reasoningEffort: 'high',
        },
      ],
    };
    const original = getSettings();
    updateSettings({ modelPicker: preferences });
    expect(getSettings().modelPicker).toEqual(preferences);
    expect(getSettings().openaiModel).toBe(original.openaiModel);
    updateSettings({ modelPicker: { ...preferences, style: 'dropdown' } });
    expect(getSettings().modelPicker).toEqual({ ...preferences, style: 'dropdown' });
  });

  it('recovers from corrupt persisted settings', () => {
    db.prepare('UPDATE settings SET model_picker = ?').run('{invalid');
    expect(getSettings().modelPicker).toEqual({ style: 'dropdown', presets: [] });
  });
});

describe('persisted custom themes', () => {
  const customTheme = () =>
    normalizeCustomTheme({
      id: 'quiet-light',
      name: 'Quiet Light',
      appearance: 'light',
      colors: { accent: '#4f46e5' },
      source: 'generated',
    });

  it('round-trips validated palettes and selected custom theme ids', () => {
    const theme = customTheme();
    updateSettings({ customThemes: [theme], theme: `custom:${theme.id}` });

    expect(getSettings().customThemes).toEqual([theme]);
    expect(getSettings().theme).toBe(`custom:${theme.id}`);
  });

  it('validates the entire settings patch before writing any field', () => {
    updateSettings({ theme: 'light' });
    expect(() =>
      updateSettings({
        theme: 'dark',
        customThemes: [
          {
            id: 'invalid',
            name: 'Invalid',
            appearance: 'dark',
            colors: { 'bg-primary': 'url(https://example.com)' },
          } as never,
        ],
      }),
    ).toThrow('must be a hex color');

    expect(getSettings().theme).toBe('light');
    expect(getSettings().customThemes).toEqual([]);
  });

  it('falls back when a locally stored custom theme is removed but preserves an unknown synced id on read', () => {
    const theme = customTheme();
    updateSettings({ customThemes: [theme], theme: `custom:${theme.id}` });
    updateSettings({ customThemes: [] });
    expect(getSettings().theme).toBe('dark');

    db.prepare('UPDATE settings SET theme = ?, custom_themes = ? WHERE id = 1').run(
      'custom:from-another-device',
      '[]',
    );
    expect(getSettings().theme).toBe('custom:from-another-device');
    expect(getSettings().customThemes).toEqual([]);
  });
});

it('never reuses a stored Azure key on a different origin, even with an unreadable secret', () => {
  const first = 'https://one.openai.azure.com';
  const second = 'https://two.openai.azure.com/openai/v1';
  updateSettings({ foundryEndpoint: first, foundryApiKey: 'synthetic' });
  updateSettings({ foundryEndpoint: first + '/openai/v1' });
  expect(() => updateSettings({ foundryEndpoint: second })).toThrow(/key again/);
  expect(getSettings().foundryEndpoint).toBe(first + '/openai/v1');
  expect(() =>
    updateSettings({ foundryEndpoint: first + '?q=data', foundryApiKey: 'changed' }),
  ).toThrow(/HTTPS/);
  updateSettings({ foundryEndpoint: second, foundryApiKey: '' });
  expect(getSettings().foundryEndpoint).toBe(second);
});
