import { useCallback, useEffect, useRef, useState } from 'react';
import { QrCode } from 'lucide-react';
import type {
  MobileCompanionDevice,
  MobileCompanionStatus,
  MobilePairingTicket,
  RaycastCompanionToken,
} from '../../../../shared/types';
import { Button, ConfirmDialog } from '../../ui';
import { AccountDeviceAccess } from '../AccountDeviceAccess';
import { useSettingsContext } from '../SettingsContext';
import { Field, SettingsPanel } from '../settings-ui';

export function DevicesCategory() {
  const { draft } = useSettingsContext();
  return (
    <>
      <AccountDeviceAccess />
      <DirectPairing />
      <SettingsPanel
        panelId="general"
        title="Local repositories"
        saveKeys={['defaultRepoPath']}
        autosave
      >
        <Field
          label="Default repository folder"
          value={draft.settings.defaultRepoPath ?? ''}
          onChange={(v) => draft.update('defaultRepoPath', v)}
          placeholder="/Users/you/repos"
          saveKey="defaultRepoPath"
        />
      </SettingsPanel>
    </>
  );
}

const clientTypes: Record<MobileCompanionDevice['clientType'], string> = {
  raycast: 'Raycast',
  watch: 'Watch',
  widget: 'Widget',
  menubar: 'Menu bar',
  mobile: 'Mobile',
  siri: 'Siri',
  carplay: 'CarPlay',
};

function DirectPairing() {
  const [status, setStatus] = useState<MobileCompanionStatus | null>(null);
  const [devices, setDevices] = useState<MobileCompanionDevice[]>([]);
  const [ticket, setTicket] = useState<MobilePairingTicket | null>(null);
  const [raycast, setRaycast] = useState<RaycastCompanionToken | null>(null);
  const [revoke, setRevoke] = useState<MobileCompanionDevice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);

  // Direct pairings are independent. A local server failure must never hide an account request.
  const refresh = useCallback(async () => {
    const request = ++sequence.current;
    try {
      const [next, paired] = await Promise.all([
        window.mezair.mobileCompanion.getStatus(),
        window.mezair.mobileCompanion.listDevices(),
      ]);
      if (request !== sequence.current) return;
      setStatus(next);
      setDevices(paired);
      if (!next.enabled) {
        setTicket(null);
        setRaycast(null);
      }
      setError(null);
    } catch {
      if (request === sequence.current) setError('Could not load direct pairings.');
    }
  }, []);

  useEffect(() => {
    void refresh();
    const unsubscribe = window.mezair.mobileCompanion.onEvent((event) => {
      if (event.type === 'settings') void refresh();
    });
    return () => {
      sequence.current++;
      unsubscribe();
    };
  }, [refresh]);

  const perform = async (change: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await change();
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update direct pairings.');
    } finally {
      setBusy(false);
      setRevoke(null);
    }
  };

  const active = devices.filter((device) => !device.revokedAt);
  const revoked = devices.filter((device) => device.revokedAt);
  const pairingRow = (device: MobileCompanionDevice) => (
    <div key={device.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
      <div className="min-w-0">
        <p className="break-words text-sm font-medium text-text-primary">{device.name}</p>
        <p className="text-xs text-text-tertiary">
          {clientTypes[device.clientType]} ·{' '}
          {device.revokedAt ? 'Revoked' : device.lastSeenAt ? 'Last seen' : 'Paired'}{' '}
          {new Date(device.revokedAt ?? device.lastSeenAt ?? device.createdAt).toLocaleString()}
        </p>
      </div>
      {!device.revokedAt && (
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => setRevoke(device)}
          aria-label={`Revoke direct pairing for ${device.name}`}
        >
          Revoke…
        </Button>
      )}
    </div>
  );

  return (
    <SettingsPanel
      panelId="mobile"
      title="Mobile Companion"
      description="Pair directly over your local network or Tailscale. Signed-in phones can use account access above without a QR code."
    >
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-error">
          {error}
          <Button variant="secondary" size="sm" onClick={() => void refresh()}>
            Reload
          </Button>
        </div>
      )}
      {!status && !error && (
        <p role="status" className="text-sm text-text-secondary">
          Checking direct pairings…
        </p>
      )}
      {status && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="flex cursor-pointer items-center gap-2.5 text-sm font-medium text-text-primary">
            <input
              type="checkbox"
              role="switch"
              checked={status.enabled}
              disabled={busy}
              onChange={() =>
                void perform(async () => {
                  const next = await window.mezair.mobileCompanion.setEnabled(!status.enabled);
                  setStatus(next);
                  if (!next.enabled) {
                    setTicket(null);
                    setRaycast(null);
                  }
                })
              }
              className="h-4 w-4 accent-accent"
            />
            Allow direct connections
          </label>
          {status.enabled && (
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() =>
                void perform(async () =>
                  setTicket(await window.mezair.mobileCompanion.createPairingTicket()),
                )
              }
            >
              <QrCode size={15} aria-hidden="true" />
              {ticket ? 'Refresh QR code' : 'Create QR code'}
            </Button>
          )}
        </div>
      )}

      {status?.enabled && (
        <>
          {ticket && (
            <div className="flex flex-wrap items-start gap-4">
              <div className="max-w-full rounded-lg bg-white p-3">
                <div
                  className="aspect-square w-48 max-w-full"
                  dangerouslySetInnerHTML={{ __html: ticket.qrSvg }}
                />
              </div>
              <div className="min-w-0 flex-1 basis-48 space-y-2">
                <p className="text-sm text-text-secondary">
                  In Mezair on your phone, open Settings. If signed in, expand Pair directly by QR
                  code. Tap Scan QR Code. This code expires at{' '}
                  {new Date(ticket.expiresAt).toLocaleTimeString()}.
                </p>
                <details className="text-xs text-text-secondary">
                  <summary className="cursor-pointer">Show pairing data</summary>
                  <p className="mt-1 select-text break-all font-mono">{ticket.pairingUrl}</p>
                </details>
                <Button variant="ghost" size="sm" onClick={() => setTicket(null)}>
                  Hide QR code
                </Button>
              </div>
            </div>
          )}

          <div>
            <h4 className="text-sm font-medium text-text-primary">Direct pairings</h4>
            {active.length ? (
              <div className="divide-y divide-border-subtle">{active.map(pairingRow)}</div>
            ) : (
              <p className="mt-1 text-sm text-text-tertiary">No active direct pairings.</p>
            )}
            {revoked.length > 0 && (
              <details className="mt-2 text-sm text-text-secondary">
                <summary className="cursor-pointer hover:text-text-primary">
                  Revoked pairings ({revoked.length})
                </summary>
                {revoked.map(pairingRow)}
              </details>
            )}
          </div>
          {(status.baseUrl || status.advertisedAddresses.length > 0) && (
            <details className="text-sm text-text-secondary">
              <summary className="cursor-pointer hover:text-text-primary">
                Network addresses
              </summary>
              {status.baseUrl && (
                <p className="mt-2 select-text break-all font-mono text-xs">{status.baseUrl}</p>
              )}
              {status.advertisedAddresses.map((address) => (
                <div
                  key={address.url}
                  className="mt-2 flex flex-wrap items-center justify-between gap-2"
                >
                  <span>{address.label}</span>
                  <span className="select-text break-all font-mono text-xs">{address.url}</span>
                </div>
              ))}
            </details>
          )}
          <details className="text-sm text-text-secondary">
            <summary className="cursor-pointer hover:text-text-primary">Raycast access</summary>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
              <span>Copy the token into Raycast preferences. It is shown only once.</span>
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() =>
                  void perform(async () =>
                    setRaycast(await window.mezair.mobileCompanion.createRaycastToken()),
                  )
                }
              >
                Create Raycast token
              </Button>
            </div>
            {raycast && (
              <div className="mt-2 space-y-2">
                <p className="select-text break-all font-mono text-xs">
                  Base URL: {raycast.baseUrl}
                </p>
                <p className="select-text break-all font-mono text-xs">Token: {raycast.token}</p>
                <Button size="sm" variant="ghost" onClick={() => setRaycast(null)}>
                  Hide token
                </Button>
              </div>
            )}
          </details>
        </>
      )}
      <ConfirmDialog
        open={revoke !== null}
        title="Revoke this direct pairing?"
        description={`${revoke?.name} will need to pair again for a direct connection. Account device access stays unchanged.`}
        tone="danger"
        confirmLabel="Revoke pairing"
        loading={busy}
        onConfirm={() =>
          revoke && void perform(() => window.mezair.mobileCompanion.revokeDevice(revoke.id))
        }
        onCancel={() => setRevoke(null)}
      />
    </SettingsPanel>
  );
}
