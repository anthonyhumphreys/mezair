import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import type { SyncDevice } from '../../../../shared/sync-runtime';
import { useSyncMeshSetup } from '../../../hooks/useSyncMeshSetup';
import { SyncMeshSettingsPanel } from '../SyncMeshSettingsPanel';

vi.mock('../../../hooks/useSyncMeshSetup', () => ({ useSyncMeshSetup: vi.fn() }));
vi.mock('../../onboard/SyncConnectionSetup', () => ({ SyncConnectionSetup: () => null }));
vi.mock('../CloudAgentSettingsPanel', () => ({ CloudAgentSettingsPanel: () => null }));

function settings(hostAccess: SyncDevice['hostAccess'], sessionExpired = false) {
  vi.mocked(useSyncMeshSetup, { partial: true, deep: true }).mockReturnValue({
    runtime: { auth: { state: 'signed-in' }, sessionExpired },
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
