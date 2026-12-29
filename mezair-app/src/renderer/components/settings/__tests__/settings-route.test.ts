import { describe, expect, it } from 'vitest';
import { buildSettingsPath, parseSettingsLocation } from '../settings-route';
import { searchSettings } from '../settings-search';
import { SETTINGS_CATEGORIES, SETTINGS_GROUPS } from '../settings-registry';

describe('parseSettingsLocation', () => {
  it('parses /settings/:category#panel', () => {
    expect(parseSettingsLocation('/settings/delivery', '', '#git')).toEqual({
      category: 'delivery',
      panel: 'git',
    });
  });

  it('falls back to ?category= for the pre-param route', () => {
    expect(parseSettingsLocation('/settings', '?category=privacy', '')).toEqual({
      category: 'privacy',
      panel: undefined,
    });
  });

  it('resolves the pre-split "ai" alias to providers', () => {
    expect(parseSettingsLocation('/settings/ai', '', '').category).toBe('providers');
  });

  it.each([
    ['/settings/providers', '#model-picker', 'chat', 'model-picker'],
    ['/settings/providers', '#thread-assist', 'chat', 'thread-assist'],
    ['/settings/agents', '#codex-usage', 'usage', 'usage'],
    ['/settings/danger', '#reset', 'privacy', 'reset'],
  ])('sends the old address %s%s to %s', (path, hash, category, panel) => {
    expect(parseSettingsLocation(path, '', hash)).toEqual({ category, panel });
  });

  it('ignores unknown categories', () => {
    expect(parseSettingsLocation('/settings/nope', '', '').category).toBeUndefined();
  });
});

describe('buildSettingsPath', () => {
  it('builds /settings/:category#panel', () => {
    expect(buildSettingsPath('delivery', 'git')).toBe('/settings/delivery#git');
    expect(buildSettingsPath('profile')).toBe('/settings/profile');
  });
});

describe('searchSettings (ST7)', () => {
  it('returns nothing for a blank query', () => {
    expect(searchSettings('')).toEqual([]);
    expect(searchSettings('   ')).toEqual([]);
  });

  it('matches panel titles', () => {
    const results = searchSettings('git provider');
    expect(results.some((r) => r.panel?.id === 'git' && r.category.id === 'delivery')).toBe(true);
  });

  it.each([
    'Account device access',
    'iPhone',
    'Mezair Mobile',
    'access request',
    'phone',
    'device',
    'devices',
    'approve iPhone',
    'phone  pending',
    'access device',
  ])('routes %s to the host approval panel', (query) => {
    expect(searchSettings(query)[0]).toMatchObject({
      category: { id: 'devices' },
      panel: { id: 'account-device-access' },
    });
  });

  it('distinguishes pairing, the signed-in request and Sync', () => {
    expect(searchSettings('QR code')[0]?.panel?.id).toBe('mobile');
    expect(searchSettings('Sync & Mesh')[0]?.panel?.id).toBe('sync-mesh');
    expect(searchSettings('device')[0]?.panel?.id).not.toBe('keyboard-shortcuts');
    expect(searchSettings('provider git')[0]?.panel?.id).toBe('git');
    expect(searchSettings('phone nobody')).toEqual([]);
  });

  it('routes field labels and aliases to the owning panel', () => {
    expect(searchSettings('ollama url')[0]).toMatchObject({
      panel: { id: 'local-model' },
      field: { key: 'ollamaEndpoint' },
    });
    expect(searchSettings('deployment name')[0]?.field?.key).toBe('foundryDeploymentName');
    expect(searchSettings('repo path')[0]).toMatchObject({
      category: { id: 'devices' },
      panel: { id: 'general' },
      field: { key: 'defaultRepoPath' },
    });
  });

  it('matches keywords case-insensitively', () => {
    const results = searchSettings('OLLAMA');
    expect(results.some((r) => r.panel?.id === 'local-model')).toBe(true);
  });

  it('matches a category with no panel hit as a category-level result', () => {
    const results = searchSettings('crash report');
    expect(results.some((r) => r.category.id === 'privacy')).toBe(true);
  });
});

describe('settings registry', () => {
  it('lists every category once, in group order', () => {
    expect(SETTINGS_GROUPS.flatMap((group) => group.categories)).toEqual(SETTINGS_CATEGORIES);
  });

  it('finds usage and moved panels by their old names', () => {
    expect(searchSettings('codex usage')[0]?.category.id).toBe('usage');
    expect(searchSettings('thread assistance')[0]?.panel?.id).toBe('thread-assist');
    expect(searchSettings('reset onboarding')[0]?.category.id).toBe('privacy');
    expect(searchSettings('codex registry')[0]?.panel?.id).toBe('codex-registry');
  });

  it('has unique category ids and unique panel ids within a category', () => {
    const ids = SETTINGS_CATEGORIES.map((category) => category.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const category of SETTINGS_CATEGORIES) {
      const panelIds = category.panels.map((panel) => panel.id);
      expect(new Set(panelIds).size).toBe(panelIds.length);
    }
  });

  it('splits the old "ai" category into providers and agents', () => {
    expect(SETTINGS_CATEGORIES.some((category) => category.id === 'providers')).toBe(true);
    expect(SETTINGS_CATEGORIES.some((category) => category.id === 'agents')).toBe(true);
    expect(SETTINGS_CATEGORIES.some((category) => category.id === 'ai')).toBe(false);
  });
});
