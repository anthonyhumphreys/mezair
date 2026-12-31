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
      deviceName: 'Studio Mac',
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
    expect(markup).toContain('Device name on your account (optional)');
    expect(markup).toContain('value="Studio Mac"');
    expect(markup).toContain('end-to-end encryption');
    expect(markup).toContain('Mesh jobs need separate permission');
    expect(markup).not.toContain('type="checkbox" checked');
  });

  it('offers sign-in again when a rejected session prevents loading device security', () => {
    const runtime: Pick<
      SyncRuntimeStatus,
      'auth' | 'sessionExpired' | 'syncEnabled' | 'meshWorker'
    > = {
      auth: {
        state: 'signed-in',
        accountId: 'test-account',
        enrollmentId: 'test-device',
        expiresAt: null,
      },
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
        setup={{
          ...setup,
          recoveryCodePending: true,
          status: { ...setup.status!, state: 'active', backendId: 'backend' },
        }}
        securityCompact={false}
      />,
    );
    expect(pending).toMatch(/<button[^>]* disabled=""[^>]*>Disconnect<\/button>/);
    expect(pending).toContain('Save your recovery code below');
    expect(pending).toContain('Device security, recovery, and new-device access');
    expect(pending).toMatch(/<button[^>]*disabled[^>]*>Sign in again<\/button>/);
  });
});

it('puts the vault before sign-in and separates the passphrase from Sync recovery', () => {
  const setup = {
    mode: 'local',
    busy: null,
    signedIn: false,
    credentialStorage: {
      isReady: false,
      loading: false,
      status: { provider: 'vault', state: 'unavailable', vault: { configured: false } },
    },
    security: null,
    discovery: null,
    adoptionPreview: [],
    authModes: [],
    runtime: null,
  } as unknown as SyncMeshSetupController;
  const markup = renderToStaticMarkup(<SyncConnectionSetup setup={setup} />);
  expect(markup).toMatch(/aria-current="step"[^>]*>1 Device vault/);
  expect(markup).toContain('2 Sign in');
  expect(markup).toContain('Your Sync recovery code is separate.');
  expect(markup).toMatch(
    /id="([^"]+-hint)"[^>]*>\(at least 12 characters\)[\s\S]*aria-describedby="\1"/,
  );
  expect(markup).not.toContain('type="checkbox" checked');
});
