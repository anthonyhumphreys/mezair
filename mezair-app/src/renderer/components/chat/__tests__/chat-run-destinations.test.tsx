import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { localOnlyProvider, remoteLaunchError } from '../../../../shared/remote-chat';
import { ChatRunTargetSelect } from '../ChatRunTargetSelect';

describe('remote launch boundaries', () => {
  it('labels worker eligibility independently of the direct link in the themed picker', () => {
    const html = renderToStaticMarkup(
      <ChatRunTargetSelect
        disabled={false}
        run={{
          localOnly: null,
          hostedAgentsEnabled: false,
          target: 'local',
          hosted: false,
          devices: [
            {
              enrollmentId: 'target',
              displayName: 'MacBook Air',
              installationId: 'installation',
              createdAt: '2026-01-01T00:00:00Z',
              revoked: false,
              self: false,
              worker: { state: 'ready', os: 'darwin', capabilities: ['start-session'] },
            },
          ],
          meshHosts: [
            { enrollmentId: 'target', state: 'degraded', route: 'private', capabilities: [] },
          ],
          busy: false,
          setTarget: vi.fn(),
          record: undefined,
        }}
      />,
    );
    expect(html).toContain('MacBook Air · Ready · macOS');
    expect(html).not.toContain('degraded');
    expect(html).toContain('chat-run-target');
    expect(html).toContain('For a single job');
  });

  it('keeps a trusted device selectable when Mesh connectivity is unknown', () => {
    const html = renderToStaticMarkup(
      <ChatRunTargetSelect
        disabled={false}
        run={{
          localOnly: null,
          hostedAgentsEnabled: false,
          target: 'target',
          hosted: false,
          devices: [
            {
              enrollmentId: 'target',
              displayName: 'omarchy',
              installationId: 'installation',
              createdAt: '2026-01-01T00:00:00Z',
              revoked: false,
              self: false,
            },
          ],
          meshHosts: [],
          busy: false,
          setTarget: vi.fn(),
          record: undefined,
        }}
      />,
    );
    expect(html).toMatch(/<option(?![^>]*disabled)[^>]*selected[^>]*>omarchy · status unknown/);
  });
  it.each(['claude', 'agy', 'muse'] as const)('keeps %s on this device', (provider) => {
    const html = renderToStaticMarkup(
      <ChatRunTargetSelect
        disabled={false}
        run={{
          localOnly: localOnlyProvider(provider),
          hostedAgentsEnabled: true,
          target: 'local',
          hosted: false,
          devices: [],
          meshHosts: [],
          busy: false,
          setTarget: vi.fn(),
          record: undefined,
        }}
      />,
    );
    expect(html).toContain('This device only');
    expect(html).toMatch(/<option[^>]*disabled[^>]*>Mezair Cloud Agents/);
    expect(remoteLaunchError(provider, 'on-request')).toContain('This device');
  });
  it.each(['cursor', 'devin'] as const)('preserves read-only intent for %s', (provider) => {
    expect(remoteLaunchError(provider, 'read-only')).toContain('read-only');
    expect(remoteLaunchError(provider, 'on-request')).toBeNull();
  });
  it('allows read-only Codex', () => {
    expect(remoteLaunchError('codex', 'read-only')).toBeNull();
  });
});
