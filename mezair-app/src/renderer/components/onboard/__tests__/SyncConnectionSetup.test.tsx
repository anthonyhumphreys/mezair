import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { SyncRuntimeStatus } from '../../../../shared/sync-runtime';
import type { SyncMeshSetupController } from '../../../hooks/useSyncMeshSetup';
import { SyncConnectionSetup } from '../SyncConnectionSetup';

describe('Sync session recovery', () => {
  it('shows the next step without enabling execution at sign-in', () => {
    const setup = {
      mode: 'local',
      signedIn: false,
      credentialStorage: {
        isReady: true,
        loading: false,
        status: { provider: 'keychain', state: 'ready' },
      },
      security: null,
      discovery: null,
      adoptionPreview: [],
      authModes: [],
      runtime: null,
    } as unknown as SyncMeshSetupController;
    const markup = renderToStaticMarkup(<SyncConnectionSetup setup={setup} />);
    expect(markup).toMatch(/aria-current="step"[^>]*>1 Sign in/);
    expect(markup).toContain('end-to-end encryption');
    expect(markup).toContain('Mesh jobs need separate permission');
    expect(markup).not.toContain('type="checkbox" checked');
  });

  it('offers sign-in again when a rejected session prevents loading device security', () => {
    const runtime: Pick<SyncRuntimeStatus, 'sessionExpired' | 'syncEnabled' | 'meshWorker'> = {
      sessionExpired: true,
      syncEnabled: true,
      meshWorker: {
        enabled: false,
        maxPermissionMode: 'on-request',
        connected: false,
        workerIncarnation: null,
        leaseExpiresAt: null,
        activeAttempts: 0,
        lastError: null,
      },
    };
    const setup = {
      mode: 'hosted',
      backendPinned: true,
      signedIn: true,
      credentialStorage: {
        isReady: true,
        loading: false,
        status: { provider: 'keychain', state: 'ready' },
      },
      security: null,
      discovery: null,
      adoptionPreview: [],
      authModes: ['workos-device'],
      runtime,
      setRecoveryCodePending: vi.fn(),
    } as unknown as SyncMeshSetupController;

    const markup = renderToStaticMarkup(<SyncConnectionSetup setup={setup} />);

    expect(markup).not.toContain('Device security, recovery, and new-device access');
    expect(markup).toContain('This device’s session expired.');
    expect(markup).toContain('>Sign in again</button>');

    const pending = renderToStaticMarkup(
      <SyncConnectionSetup
        setup={{ ...setup, recoveryCodePending: true }}
        securityCompact={false}
      />,
    );
    expect(pending).toContain('Save your recovery code below');
    expect(pending).toContain('Device security, recovery, and new-device access');
    expect(pending).toMatch(/<button[^>]*disabled[^>]*>Sign in again<\/button>/);
  });
});
