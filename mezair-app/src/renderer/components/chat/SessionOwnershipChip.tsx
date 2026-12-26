import { CloudSessionLive } from './CloudSessionLive';
import type { RemoteCodexAccountAuthChoice } from '../../../shared/remote-chat';
import type { AgentProvider } from '../../../shared/types';
import type { CloudAgentProviderStatus } from '../../../shared/cloud-agent';
import { SettingsLink } from '../shared/SettingsLink';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { pollWhileVisible } from '../../utils/visible-polling';
import type { ReactNode } from 'react';
import { ArrowRightLeft, Laptop, Loader2 } from 'lucide-react';
import type {
  HandoffRecord,
  HandoffState,
  SessionMeshState,
  SyncDevice,
  SyncHandoffBlocker,
} from '../../../shared/sync-runtime';

const HANDOFF_TERMINAL: ReadonlySet<HandoffState> = new Set(['completed', 'cancelled', 'failed']);

const POLL_MS = 10_000;
/** The device list rarely changes once there is somewhere to move a session. */
const DEVICES_MAX_AGE_MS = 60_000;

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const rowClass = 'flex min-h-6 items-center justify-between gap-2';
const containerClass = 'shrink-0 border-t border-border-subtle px-3 py-2';

function PendingOwnership() {
  return (
    <div className={containerClass} aria-busy="true">
      <div className={rowClass}>
        <p className="flex items-center gap-1.5 text-xs text-text-tertiary">
          <Laptop size={11} /> Session on …
        </p>
      </div>
    </div>
  );
}

export function SessionOwnershipChip({
  sessionId,
  provider,
}: {
  sessionId?: string;
  provider?: AgentProvider;
}): ReactNode {
  // Only carry visibility across threads. The keyed child owns every read and control.
  const [visible, setVisible] = useState(false);
  if (!sessionId) return visible ? <PendingOwnership /> : null;
  return (
    <SessionOwnership
      key={sessionId}
      sessionId={sessionId}
      provider={provider}
      previouslyVisible={visible}
      onVisibility={setVisible}
    />
  );
}

/**
 * §18 session view: which device owns this session's execution, plus the
 * Move control. A null ownership row means the session has never left this
 * device — shown as "this device", not guessed. Mid-flight handoffs render
 * their real state rather than a spinner.
 */
function SessionOwnership({
  sessionId,
  provider = 'codex',
  previouslyVisible,
  onVisibility,
}: {
  sessionId: string;
  provider?: AgentProvider;
  previouslyVisible: boolean;
  onVisibility: (visible: boolean) => void;
}): ReactNode {
  const [meshState, setMeshState] = useState<SessionMeshState | null>();
  const [devices, setDevices] = useState<SyncDevice[] | null>();
  const [cloudProviders, setCloudProviders] = useState<CloudAgentProviderStatus[]>([]);
  const [cloudProvidersLoaded, setCloudProvidersLoaded] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [cloudAuthChoice, setCloudAuthChoice] =
    useState<RemoteCodexAccountAuthChoice>('codex-account');
  const [moving, setMoving] = useState(false);
  const [reviewTarget, setReviewTarget] = useState<string | null>(null);
  const [blockers, setBlockers] = useState<SyncHandoffBlocker[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);

  const devicesFreshUntil = useRef(0);
  const devicesRequest = useRef(0);

  const refreshDevices = useCallback(async (): Promise<void> => {
    // Opening Move can overlap a poll. Only the latest read may replace the list.
    const request = ++devicesRequest.current;
    try {
      const list = await window.mezair.syncRuntime.listDevices();
      if (request !== devicesRequest.current) return;
      if (mounted.current) setDevices(list);
      // Keep checking at the normal rate while waiting for another device to connect.
      devicesFreshUntil.current = list.some((device) => !device.self && !device.revoked)
        ? Date.now() + DEVICES_MAX_AGE_MS
        : 0;
    } catch {
      if (request !== devicesRequest.current) return;
      // Device names degrade to enrollment ids; Move requires the list.
      if (mounted.current) setDevices(null);
      devicesFreshUntil.current = 0;
    }
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const state = await window.mezair.syncRuntime.getSessionMeshState(sessionId);
      if (mounted.current) setMeshState(state);
    } catch {
      // Local-only or signed-out: no mesh state — hide the chip entirely.
      if (mounted.current) setMeshState(null);
    }
    if (Date.now() >= devicesFreshUntil.current) await refreshDevices();
  }, [refreshDevices, sessionId]);

  useEffect(() => {
    mounted.current = true;
    setReviewTarget(null);
    const stop = pollWhileVisible(refresh, POLL_MS);
    return () => {
      mounted.current = false;
      stop();
    };
  }, [refresh]);

  // Choosing a destination needs current trust and availability.
  useEffect(() => {
    if (moveOpen) void refreshDevices();
  }, [moveOpen, refreshDevices]);

  useEffect(() => {
    if (!moveOpen || !devices?.some((device) => device.enrollmentClass === 'ephemeral')) {
      setCloudProviders([]);
      setCloudProvidersLoaded(false);
      return;
    }
    let disposed = false;
    setCloudProvidersLoaded(false);
    void window.mezair.cloudAgentSettings
      .get()
      .then((snapshot) => {
        if (!disposed) {
          setCloudProviders(snapshot.providers);
          setCloudProvidersLoaded(true);
        }
      })
      .catch(() => {
        if (!disposed) {
          setCloudProviders([]);
          setCloudProvidersLoaded(true);
        }
      });
    return () => {
      disposed = true;
    };
  }, [moveOpen, devices, provider]);

  // A failed read (including signed out) hides the row. An outstanding read
  // reserves space only if the previous session had a visible owner.
  const unavailable = meshState === null || devices === null;
  const pending = meshState === undefined || devices === undefined;
  useLayoutEffect(() => {
    if (unavailable || !pending) onVisibility(!unavailable);
  }, [unavailable, pending, onVisibility]);
  if (unavailable) return null;
  if (pending) return previouslyVisible ? <PendingOwnership /> : null;

  const selfEnrollmentId = devices?.find((d) => d.self === true)?.enrollmentId;
  const latestHandoff: HandoffRecord | undefined = meshState.handoffs[0];
  const inFlight = latestHandoff !== undefined && !HANDOFF_TERMINAL.has(latestHandoff.state);

  const deviceName = (enrollmentId: string | undefined): string => {
    if (enrollmentId === undefined) return 'another device';
    const device = devices?.find((d) => d.enrollmentId === enrollmentId);
    const base = device?.displayName ?? `device ${enrollmentId.slice(0, 8)}`;
    return device?.self === true ? `${base} (this device)` : base;
  };

  const ownership = meshState.ownership;
  // Null row = never handed off = implicitly local. An 'owned' row only
  // counts when the owner resolves to this device — with the device list
  // unavailable we cannot verify, so claim nothing.
  const ownedHere =
    ownership === null ||
    (ownership.state === 'owned' &&
      selfEnrollmentId !== undefined &&
      ownership.ownerEnrollmentId === selfEnrollmentId);

  let ownerLabel: string;
  if (inFlight) {
    ownerLabel = `moving to ${deviceName(latestHandoff.targetEnrollmentId)}`;
  } else if (ownership === null) {
    ownerLabel = 'this device';
  } else if (ownership.state === 'owned') {
    ownerLabel = deviceName(ownership.ownerEnrollmentId);
  } else {
    // Relinquished — the mirror row keeps this device's id; the newest
    // completed handoff names the real owner.
    const completed = meshState.handoffs.find((h) => h.state === 'completed');
    ownerLabel =
      completed === undefined ? 'another device' : deviceName(completed.targetEnrollmentId);
  }

  const targets = (devices ?? []).filter(
    (d) =>
      !d.self &&
      !d.revoked &&
      (d.enrollmentClass === 'ephemeral'
        ? d.customerWorker === true && provider !== 'devin' && provider !== 'claude'
        : d.trustState === 'trusted'),
  );
  const canMove = ownedHere && !inFlight && !moving && targets.length > 0;
  const cloudProviderStatus = cloudProviders.find((item) => item.provider === provider);
  const cloudProviderReady =
    cloudProviderStatus?.enabled === true &&
    (provider === 'codex'
      ? cloudAuthChoice !== 'codex-host-auth' || cloudProviderStatus.codexAuth?.hostLogin === true
      : cloudProviderStatus.connected);
  const hasCloudTargets = targets.some((device) => device.enrollmentClass === 'ephemeral');
  const needsCloudConnection = hasCloudTargets && cloudProvidersLoaded && !cloudProviderReady;

  const targetKey = (id: string) =>
    JSON.stringify([sessionId, id, provider, cloudAuthChoice, selfEnrollmentId]);
  const copiesLogin = provider === 'codex' && cloudAuthChoice === 'codex-host-auth';
  const credentialName = copiesLogin
    ? 'a reusable copy of your Codex login'
    : provider === 'cursor'
      ? 'your Grok Build SDK credential'
      : 'your saved ' + provider + ' credential';
  const handleMove = async (targetEnrollmentId: string): Promise<void> => {
    const device = targets.find((d) => d.enrollmentId === targetEnrollmentId);
    if (!device || !canMove) return;
    const cloud = device.enrollmentClass === 'ephemeral';
    if (cloud && !cloudProviderReady) return;
    if (cloud && reviewTarget !== targetKey(targetEnrollmentId)) {
      setReviewTarget(targetKey(targetEnrollmentId));
      return;
    }
    setReviewTarget(null);
    setMoving(true);
    setBlockers(null);
    setError(null);
    try {
      const result = await window.mezair.syncRuntime.initiateSessionHandoff(
        sessionId,
        targetEnrollmentId,
        cloud && provider === 'codex' ? cloudAuthChoice : undefined,
        cloud && (provider !== 'codex' || copiesLogin),
      );
      if (result.ok) {
        setMoveOpen(false);
      } else {
        setBlockers(result.blockers);
      }
      await refresh();
    } catch (err) {
      setError(toErrorMessage(err));
    } finally {
      setMoving(false);
    }
  };

  return (
    <div className={containerClass}>
      {meshState.signInAttemptId && (
        <CloudSessionLive
          key={meshState.signInAttemptId}
          chatId={'handoff:' + sessionId}
          attemptId={meshState.signInAttemptId}
          terminal={false}
        />
      )}
      <div className={rowClass}>
        <p className="flex min-w-0 items-center gap-1.5 text-xs text-text-tertiary">
          <Laptop size={11} className="shrink-0" />
          <span className="truncate">
            Session on <span className="text-text-secondary">{ownerLabel}</span>
            {inFlight && latestHandoff !== undefined
              ? ` — ${latestHandoff.state.replaceAll('-', ' ')}`
              : ''}
          </span>
          {(inFlight || moving) && (
            <Loader2 size={11} className="shrink-0 animate-spin motion-reduce:animate-none" />
          )}
        </p>
        {ownedHere && !inFlight && targets.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setBlockers(null);
              setError(null);
              setReviewTarget(null);
              setMoveOpen((open) => !open);
            }}
            aria-expanded={moveOpen}
            disabled={moving}
            className="flex shrink-0 items-center gap-1 rounded-md border border-border px-2 py-0.5 text-xs text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary disabled:opacity-50"
          >
            <ArrowRightLeft size={10} />
            Move session
          </button>
        )}
        {ownedHere && !inFlight && targets.length === 0 && (
          <p
            className="truncate text-xs text-text-tertiary"
            title="Connect another device to move this session."
          >
            Connect another device to move this session.
          </p>
        )}
      </div>

      {moveOpen && canMove && (
        <div className="mt-1.5 space-y-1">
          {hasCloudTargets && provider !== 'codex' && (
            <p className="text-xs text-text-secondary">
              Cloud uses your configured {provider === 'cursor' ? 'Grok Build SDK' : provider}{' '}
              connection.{' '}
              <SettingsLink to="sync#cloud-agents">Manage Cloud agent providers</SettingsLink>.
            </p>
          )}
          {targets.some((device) => device.enrollmentClass === 'ephemeral') &&
            provider === 'codex' && (
              <label className="flex flex-col gap-1 text-xs text-text-secondary">
                Cloud Codex login
                <select
                  value={cloudAuthChoice}
                  onChange={(event) => {
                    setReviewTarget(null);
                    setCloudAuthChoice(event.target.value as RemoteCodexAccountAuthChoice);
                  }}
                  disabled={moving}
                  className="rounded-md border border-border bg-bg-secondary px-2 py-1"
                >
                  <option value="codex-account">Sign in on the cloud worker</option>
                  <option
                    value="codex-host-auth"
                    disabled={!cloudProviderStatus?.codexAuth?.hostLogin}
                  >
                    Copy a reusable login to my trusted worker
                  </option>
                </select>
              </label>
            )}
          <ul className="space-y-1">
            {targets.map((device) => (
              <li key={device.enrollmentId}>
                {device.enrollmentClass === 'ephemeral' &&
                  reviewTarget === targetKey(device.enrollmentId) && (
                    <div
                      role="group"
                      aria-label="Review worker access"
                      className="my-1 space-y-2 rounded-md border border-border bg-bg-secondary p-3 text-xs text-text-secondary"
                    >
                      <p>
                        {provider === 'codex' && !copiesLogin
                          ? 'Sign in to Codex on ' + deviceName(device.enrollmentId) + '.'
                          : 'Allow ' +
                            deviceName(device.enrollmentId) +
                            ' to receive ' +
                            credentialName +
                            ' for this session?'}{' '}
                        Your cloud account covers compute. Your provider account covers inference.
                        {copiesLogin &&
                          ' Use a dedicated login. Other copies can still access your account.'}
                      </p>
                      <button
                        type="button"
                        onClick={() => setReviewTarget(null)}
                        className="underline"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                <button
                  type="button"
                  onClick={() => void handleMove(device.enrollmentId)}
                  disabled={
                    moving || (device.enrollmentClass === 'ephemeral' && !cloudProviderReady)
                  }
                  className="w-full rounded-md border border-border px-2 py-1 text-left text-xs text-text-secondary transition-colors hover:bg-bg-tertiary hover:text-text-primary disabled:opacity-50"
                >
                  {device.enrollmentClass === 'ephemeral' &&
                    reviewTarget === targetKey(device.enrollmentId) &&
                    'Confirm move to '}
                  {device.displayName} · {device.enrollmentId.slice(0, 8)}…
                  {device.enrollmentClass === 'ephemeral' && !cloudProvidersLoaded
                    ? ' (checking access)'
                    : ''}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {hasCloudTargets && !cloudProvidersLoaded && moveOpen && (
        <p className="mt-1 text-xs text-text-secondary">Checking cloud provider access…</p>
      )}
      {needsCloudConnection && (
        <p className="mt-1 text-xs text-warning">
          {provider === 'codex'
            ? copiesLogin && cloudProviderStatus?.enabled
              ? 'Choose worker sign-in. A reusable login is unavailable.'
              : 'Allow Codex for cloud agents in Cloud agent settings.'
            : (provider === 'cursor' ? 'Grok Build SDK' : provider) +
              ' needs to be enabled and connected for cloud handoff.'}{' '}
          <SettingsLink to="sync#cloud-agents">Open Cloud agent settings</SettingsLink>.
        </p>
      )}
      {blockers !== null && blockers.length > 0 && (
        <ul className="mt-1.5 space-y-0.5">
          {blockers.map((blocker, index) => (
            <li key={index} className="text-xs text-warning">
              {blocker.remediation}
              {blocker.repositoryId ? ` (${blocker.repositoryId.slice(0, 8)}…)` : ''}
            </li>
          ))}
        </ul>
      )}
      {error !== null && (
        <p role="alert" className="mt-1 text-xs text-error">
          {error}
        </p>
      )}
    </div>
  );
}
