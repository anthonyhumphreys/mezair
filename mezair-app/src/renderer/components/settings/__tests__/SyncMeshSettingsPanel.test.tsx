import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { SyncDevice } from '../../../../shared/sync-runtime';
import { useSyncMeshSetup } from '../../../hooks/useSyncMeshSetup';
import { SyncMeshSettingsPanel } from '../SyncMeshSettingsPanel';

vi.mock('../../../hooks/useSyncMeshSetup', () => ({ useSyncMeshSetup: vi.fn() }));
vi.mock('../../onboard/SyncConnectionSetup', () => ({ SyncConnectionSetup: () => null }));
vi.mock('../CloudAgentSettingsPanel', () => ({ CloudAgentSettingsPanel: () => null }));

function settings(
  hostAccess: SyncDevice['hostAccess'],
  sessionExpired = false,
  locked = false,
  rosterUnavailable = false,
) {
  vi.mocked(useSyncMeshSetup, { partial: true, deep: true }).mockReturnValue({
    runtime: {
      auth: { state: 'signed-in' },
      sessionExpired,
      syncEnabled: true,
      connectionState: 'live',
      meshWorker: { enabled: true, maxPermissionMode: 'on-request' },
      ...(locked ? { credentialIssue: 'locked' as const } : {}),
    },
    credentialStorage: { isReady: !locked },
    rosterUnavailable,
    conflicts: [],
    devices: [
      {
        enrollmentId: 'enr_0123456789abcdef',
        displayName: 'Mezair Mobile',
        installationId: 'installation',
        self: false,
        revoked: false,
        createdAt: '2026-01-01T00:00:00Z',
        accountTrustState: 'trusted',
        trustState: 'pending',
        hostAccess,
      },
    ],
  });
  return renderToStaticMarkup(
    <MemoryRouter>
      <SyncMeshSettingsPanel />
    </MemoryRouter>,
  );
}

describe('Sync & Mesh access requests', () => {
  it('prioritises a locked vault over a live socket and stale device data', () => {
    const output = settings('pending', false, true);
    expect(output).toContain('unlock the vault above');
    expect(output).not.toContain('live connection is up');
    expect(output).not.toContain('Review request');
    expect(output).not.toContain('Account, devices, and browser access');
  });

  it('distinguishes a failed refresh from having no enrolled devices', () => {
    const output = settings(null, false, false, true);
    expect(output).toContain('Device list unavailable');
    expect(output).not.toContain('0 devices');
  });

  it('links directly to the decision before the collapsed account section', () => {
    const visible = settings('pending').split('<details')[0];
    expect(visible).toContain('Mezair Mobile requested access to this computer.');
    expect(visible).toContain('enr_01234567');
    expect(visible).not.toContain('enr_0123456789abcdef');
    expect(visible).toContain('href="/settings/devices#account-device-access"');
    expect(visible).toContain('Review request');
  });

  it('does not turn pending Sync keys or a stale session into a new access request', () => {
    expect(settings(null)).not.toContain('Review request');
    expect(settings('pending', true)).not.toContain('Review request');
    expect(settings('steer')).not.toContain('Review request');
    expect(settings('steer')).toContain('Access to this computer · Control');
  });
});
