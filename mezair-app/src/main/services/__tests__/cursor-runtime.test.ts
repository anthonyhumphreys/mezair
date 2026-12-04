import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  classifyCursorRuntime,
  cursorAcpAuthentication,
  cursorRuntimeEnv,
} from '../cursor-runtime.js';

describe('Grok Build runtime compatibility', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('detects the legacy binary and unified aliases by their version output', () => {
    expect(classifyCursorRuntime('cursor-agent', '2026.09.10-fd3934a')).toBe('legacy');
    expect(
      classifyCursorRuntime('grok', 'grok 2.0.9 (a43f92cc35ed, public 1.0.100) [unified]'),
    ).toBe('unified');
    expect(classifyCursorRuntime('cursor-agent', 'grok 2.0.9 (a43f92cc35ed)')).toBe('unified');
    expect(classifyCursorRuntime('grok', 'grok 1.0.100')).toBeUndefined();
  });

  it('keeps Grok authentication headless and selects only usable advertised credentials', () => {
    const result = {
      authMethods: [{ id: 'grok.com' }, { id: 'xai.api_key' }, { id: 'cached_token' }],
    };
    expect(cursorAcpAuthentication('unified', result, false)).toEqual({
      methodId: 'cached_token',
      _meta: { headless: true },
    });
    expect(cursorAcpAuthentication('unified', result, true)?.methodId).toBe('xai.api_key');
    expect(
      cursorAcpAuthentication('unified', { authMethods: [{ id: 'grok.com' }] }, false),
    ).toBeUndefined();
    expect(cursorAcpAuthentication('legacy', {}, false)?.methodId).toBe('cursor_login');
  });

  it('keeps Cursor SDK and Grok API keys scoped to the selected CLI', () => {
    vi.stubEnv('CURSOR_API_KEY', 'cursor-test-key');
    vi.stubEnv('XAI_API_KEY', 'grok-test-key');
    expect(cursorRuntimeEnv('unified').CURSOR_API_KEY).toBeUndefined();
    expect(cursorRuntimeEnv('unified').XAI_API_KEY).toBe('grok-test-key');
    expect(cursorRuntimeEnv('legacy').CURSOR_API_KEY).toBe('cursor-test-key');
    expect(cursorRuntimeEnv('legacy').XAI_API_KEY).toBeUndefined();
    expect(cursorRuntimeEnv('unified', { XAI_API_KEY: 'attempt-key' }).XAI_API_KEY).toBe(
      'attempt-key',
    );
    expect(cursorRuntimeEnv('unified', { XAI_API_KEY: undefined }).XAI_API_KEY).toBeUndefined();
  });
});
