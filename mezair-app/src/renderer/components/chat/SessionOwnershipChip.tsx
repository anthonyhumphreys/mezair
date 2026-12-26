import { CloudSessionLive } from './CloudSessionLive';
import type { RemoteCodexAccountAuthChoice } from '../../../shared/remote-chat';
import type { AgentProvider } from '../../../shared/types';
import type { CloudAgentProviderStatus } from '../../../shared/cloud-agent';
import { SettingsLink } from '../shared/SettingsLink';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { pollWhileVisible } from '../../utils/visible-polling';
import type { ReactNode } from 'react';
import {
  HandoffRoute,
  HandoffTargets,
  deviceLabel,
  handoffLabel,
  handoffTargets,
} from './SessionHandoff';
import { ArrowRightLeft, Laptop, ArrowRight, X, CheckCircle2, Monitor } from 'lucide-react';
import type {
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
  // Confirmation captures the route independently of the picker and subsequent polls.
  const [submitted, setSubmitted] = useState<{
    source: string;
    destination: { name: string; worker: boolean };
  } | null>(null);
  const moving = submitted !== null;
  const [reviewTarget, setReviewTarget] = useState<string | null>(null);
  const [blockers, setBlockers] = useState<SyncHandoffBlocker[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const trigger = useRef<HTMLButtonElement>(null);
  const stateRequest = useRef(0);
  const current = meshState?.handoff;
  const latestHandoff = current === 'unavailable' ? undefined : (current ?? undefined);
  const inFlight = latestHandoff !== undefined && !HANDOFF_TERMINAL.has(latestHandoff.state);
  const close = () => {
    setMoveOpen(false);
    setReviewTarget(null);
    setBlockers(null);
    setError(null);
    trigger.current?.focus();
  };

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
    const request = ++stateRequest.current;
    try {
      const state = await window.mezair.syncRuntime.getSessionMeshState(sessionId);
      if (mounted.current && request === stateRequest.current) setMeshState(state);
    } catch {
      // Local-only or signed-out: no mesh state — hide the chip entirely.
      if (mounted.current && request === stateRequest.current) setMeshState(null);
    }
    if (Date.now() >= devicesFreshUntil.current) await refreshDevices();
  }, [refreshDevices, sessionId]);

  useEffect(() => {
    mounted.current = true;
    const stop = pollWhileVisible(refresh, inFlight ? 1500 : POLL_MS);
    return () => {
      mounted.current = false;
      stop();
    };
  }, [refresh, inFlight]);

  useEffect(() => {
    if (inFlight) {
      setMoveOpen(false);
      setReviewTarget(null);
    }
  }, [inFlight]);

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
  if (unavailable && submitted) {
    return (
      <div className={containerClass}>
        <HandoffRoute {...submitted} status="Waiting for handoff status" />
      </div>
    );
  }
  if (unavailable) return null;
  if (pending) return previouslyVisible ? <PendingOwnership /> : null;

  const self = devices.find((d) => d.self);
  const selfEnrollmentId = self?.enrollmentId;
  const deviceName = (enrollmentId: string | undefined): string => {
    if (enrollmentId === undefined) return 'another device';
    const device = devices?.find((d) => d.enrollmentId === enrollmentId);
    const base = device ? deviceLabel(device, devices) : `device ${enrollmentId.slice(-8)}`;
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

  const completed =
    ownership?.state === 'relinquished' && latestHandoff?.state === 'completed'
      ? latestHandoff
      : undefined;
  const ownerLabel = ownedHere
    ? 'this device'
    : ownership?.state === 'owned'
      ? deviceName(ownership.ownerEnrollmentId)
      : completed
        ? deviceName(completed.targetEnrollmentId)
        : null;
  const targets = handoffTargets(devices, provider);
  const canMove = ownedHere && !inFlight && !moving && targets.length > 0;
  const cloudProviderStatus = cloudProviders.find((item) => item.provider === provider);
  const cloudProviderReady =
    cloudProvidersLoaded &&
    cloudProviderStatus?.enabled === true &&
    (provider === 'codex'
      ? cloudAuthChoice !== 'codex-host-auth' || cloudProviderStatus.codexAuth?.hostLogin === true
      : cloudProviderStatus.connected);
  const hasCloudTargets = targets.some((device) => device.enrollmentClass === 'ephemeral');
  const needsCloudConnection =
    moveOpen && hasCloudTargets && cloudProvidersLoaded && !cloudProviderReady;

  // A different machine, session, provider or authentication method requires a new selection.
  const targetKey = (device: SyncDevice) =>
    JSON.stringify([
      sessionId,
      device.enrollmentId,
      device.enrollmentClass,
      provider,
      cloudAuthChoice,
      selfEnrollmentId,
    ]);
  const selected = targets.find((d) => targetKey(d) === reviewTarget);
  const worker = selected?.enrollmentClass === 'ephemeral';
  const source = self ? deviceLabel(self, devices) : 'This device';
  const interrupted = latestHandoff?.state === 'failed' || latestHandoff?.state === 'cancelled';
  const active = inFlight ? latestHandoff : undefined;
  const copiesLogin = provider === 'codex' && cloudAuthChoice === 'codex-host-auth';
  const credentialName = copiesLogin
    ? 'a reusable copy of your Codex login'
    : provider === 'cursor'
      ? 'your Grok Build SDK credential'
      : 'your saved ' + provider + ' credential';
  const handleMove = async (): Promise<void> => {
    if (!selected || !canMove || (worker && !cloudProviderReady)) return;
    const targetEnrollmentId = selected.enrollmentId;
    setSubmitted({ source, destination: { name: deviceLabel(selected, devices), worker } });
    setBlockers(null);
    setError(null);
    try {
      const result = await window.mezair.syncRuntime.initiateSessionHandoff(
        sessionId,
        targetEnrollmentId,
        worker && provider === 'codex' ? cloudAuthChoice : undefined,
        worker && (provider !== 'codex' || copiesLogin),
      );
      if (result.ok) {
        setMoveOpen(false);
        setReviewTarget(null);
      } else {
        setBlockers(result.blockers);
      }
      await refresh();
    } catch (err) {
      setError(toErrorMessage(err));
    } finally {
      setSubmitted(null);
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
      {active || submitted ? (
        <HandoffRoute
          source={
            submitted?.source ??
            (active && active.sourceEnrollmentId !== selfEnrollmentId
              ? deviceName(active.sourceEnrollmentId)
              : source)
          }
          destination={
            submitted?.destination ??
            (active && {
              name: deviceName(active.targetEnrollmentId),
              worker:
                devices.find((d) => d.enrollmentId === active.targetEnrollmentId)
                  ?.enrollmentClass === 'ephemeral',
            })
          }
          status={
            active
              ? handoffLabel(active.state)
              : current === 'unavailable'
                ? 'Waiting for handoff status'
                : 'Requesting handoff'
          }
        />
      ) : (
        <div className={rowClass}>
          <p role="status" className="flex min-w-0 items-center gap-1.5 text-xs text-text-tertiary">
            {completed ? (
              <CheckCircle2 size={14} aria-hidden="true" className="shrink-0 text-success" />
            ) : ownedHere ? (
              <Laptop size={14} aria-hidden="true" className="shrink-0" />
            ) : (
              <Monitor size={14} aria-hidden="true" className="shrink-0" />
            )}
            <span title={ownerLabel ?? undefined} className="truncate">
              {interrupted && (
                <span className="text-warning">{handoffLabel(latestHandoff.state)} · </span>
              )}
              {ownerLabel ? (
                <>
                  Session on <span className="font-medium text-text-secondary">{ownerLabel}</span>
                </>
              ) : (
                'Session location unavailable'
              )}
            </span>
          </p>
          {canMove && (
            <button
              type="button"
              ref={trigger}
              aria-expanded={moveOpen}
              onClick={() => {
                if (moveOpen) {
                  close();
                  return;
                }
                setReviewTarget(null);
                setBlockers(null);
                setError(null);
                setMoveOpen(true);
              }}
              className="flex h-6 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-bg-secondary px-2.5 py-0.5 text-xs font-medium text-text-primary transition-colors hover:border-accent/50 hover:bg-accent/10 focus-visible:outline-accent"
            >
              <ArrowRightLeft aria-hidden="true" size={13} className="text-accent" />
              Move session
            </button>
          )}
          {ownedHere && targets.length === 0 && (
            <span
              className="truncate text-xs text-text-tertiary"
              title="Connect another device to move this session."
            >
              Connect another device to move this session.
            </span>
          )}
        </div>
      )}
      {moveOpen && canMove && (
        <section
          aria-label="Move session"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              close();
            }
          }}
          className="mt-2 max-h-[50vh] space-y-3 overflow-y-auto rounded-2xl border border-border bg-bg-secondary p-3 shadow-lg"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-text-primary">
              <ArrowRightLeft aria-hidden="true" size={16} className="text-accent" />
              Move session
            </h3>
            <button
              type="button"
              onClick={close}
              aria-label="Close move session"
              className="rounded-md p-1 text-text-secondary hover:bg-bg-hover focus-visible:outline-accent"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
          <HandoffRoute
            source={source}
            destination={selected ? { name: deviceLabel(selected, devices), worker } : undefined}
          />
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
          <HandoffTargets
            devices={devices}
            targets={targets}
            selected={selected}
            checking={!cloudProvidersLoaded}
            workerReady={cloudProviderReady}
            onSelect={(device) => {
              setReviewTarget(targetKey(device));
              setBlockers(null);
              setError(null);
            }}
          />
          {selected && worker && (
            <div
              role="group"
              aria-label="Review worker access"
              className="rounded-xl border border-warning/40 bg-warning/5 p-3 text-xs text-text-secondary"
            >
              {provider === 'codex' && !copiesLogin
                ? 'Sign in to Codex on ' + deviceName(selected.enrollmentId) + '.'
                : 'Allow ' +
                  deviceName(selected.enrollmentId) +
                  ' to receive ' +
                  credentialName +
                  ' for this session?'}{' '}
              Your cloud account covers compute. Your provider account covers inference.
              {copiesLogin && ' Use a dedicated login. Other copies can still access your account.'}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              className="rounded-lg px-3 py-2 text-xs font-medium text-text-secondary hover:bg-bg-hover focus-visible:outline-accent"
              onClick={close}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void handleMove()}
              disabled={!selected || (worker && !cloudProviderReady)}
              className="inline-flex min-w-0 max-w-full items-center justify-center gap-2 rounded-lg bg-accent px-3 py-2 text-sm font-semibold text-accent-foreground hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:bg-bg-elevated disabled:text-text-tertiary"
            >
              <span className="min-w-0 whitespace-normal wrap-anywhere">
                {selected
                  ? (worker ? 'Confirm move to ' : 'Move to ') + deviceLabel(selected, devices)
                  : 'Select a destination'}
              </span>
              <ArrowRight size={15} className="shrink-0" aria-hidden="true" />
            </button>
          </div>
        </section>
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
        <ul role="alert" className="mt-1.5 space-y-0.5">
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
