import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { SyncRuntimeStatus } from '../../../../shared/sync-runtime';
import type { SyncMeshSetupController } from '../../../hooks/useSyncMeshSetup';
import { SyncConnectionSetup } from '../SyncConnectionSetup';

describe('Sync session recovery', () => {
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

    expect(markup).toContain('This device’s session expired.');
    expect(markup).toContain('>Sign in again</button>');
  });
});
