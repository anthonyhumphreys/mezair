import { useId, useState } from 'react';
import {
  Check,
  ChevronDown,
  Clock3,
  Eye,
  MessageSquare,
  MonitorSmartphone,
  ShieldCheck,
} from 'lucide-react';
import type { CompanionEnrollmentPolicy, CompanionPolicyState } from '../../../shared/types';
import { SettingsLink } from '../shared/SettingsLink';
import { Button, ConfirmDialog, cx } from '../ui';
import { hostAccessLabels } from './device-security-labels';
import { SettingsPanel } from './settings-ui';
import { useDeviceAccess } from './useDeviceAccess';

const levels = [
  { tier: 'observe', icon: Eye, detail: 'Read activity and history.' },
  { tier: 'approve', icon: ShieldCheck, detail: 'View activity and answer approval requests.' },
  {
    tier: 'steer',
    icon: MessageSquare,
    detail: 'Approve requests, start work, send messages and interrupt runs.',
  },
] as const;

function deviceName(policy: CompanionEnrollmentPolicy) {
  return policy.displayName?.trim() || 'Unnamed device';
}

function accessGuidance(policies: CompanionEnrollmentPolicy[]) {
  if (!policies.length) {
    return 'To connect a phone, sign in to the same account in Mezair, then tap Settings → Refresh devices. Its request will appear here.';
  }
  if (policies.every((policy) => policy.tier === 'denied')) {
    return 'Choose Change access to allow a denied device to connect.';
  }
  return 'Stay signed in on your phone and tap Settings → Refresh devices. Signing in again can create a new request.';
}

export function AccountDeviceAccess() {
  const { state, policies, refresh } = useDeviceAccess();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [forget, setForget] = useState<CompanionEnrollmentPolicy | null>(null);
  const [saved, setSaved] = useState<CompanionEnrollmentPolicy | null>(null);
  const pending = policies.filter((policy) => policy.tier === 'pending');
  const decided = policies.filter((policy) => policy.tier !== 'pending');
  const repeatedName = pending.some((request) =>
    policies.some(
      (other) =>
        other.enrollmentId !== request.enrollmentId && deviceName(other) === deviceName(request),
    ),
  );
  const confirmed = decided.find(
    (policy) =>
      policy.enrollmentId === saved?.enrollmentId &&
      policy.accountId === saved.accountId &&
      policy.tier === saved.tier,
  );

  const update = async (enrollmentId: string, tier: CompanionPolicyState | 'forget') => {
    setBusy(enrollmentId);
    setError(null);
    setSaved(null);
    try {
      if (tier === 'forget') {
        await window.mezair.mobileCompanion.removeEnrollmentPolicy(enrollmentId);
      } else {
        const result = await window.mezair.mobileCompanion.setEnrollmentPolicy(enrollmentId, tier);
        if (result) {
          setSaved(result);
        } else {
          setError('This request is no longer available. Check the device ID and try again.');
        }
      }
      await refresh();
    } catch {
      setError('Could not update device access. Check the request and try again.');
    } finally {
      setBusy(null);
      setForget(null);
    }
  };

  return (
    <SettingsPanel panelId="account-device-access" title="Account device access">
      {state === 'loading' && (
        <p role="status" className="text-sm text-text-secondary">
          Checking device requests…
        </p>
      )}
      {state === 'error' && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-text-secondary">
          Could not load device requests.
          <Button variant="secondary" size="sm" onClick={() => void refresh()}>
            Try again
          </Button>
        </div>
      )}
      {(state === 'signed-out' || state === 'expired') && (
        <p className="text-sm text-text-secondary">
          <SettingsLink to="sync">
            {state === 'expired' ? 'Sign in again' : 'Sign in to Sync & Mesh'}
          </SettingsLink>{' '}
          with the same account as your phone to review its request here.
        </p>
      )}
      {state === 'ready' && (
        <>
          {pending.length > 0 ? (
            <p className="max-w-prose text-sm text-text-secondary">
              {repeatedName && 'Signing back in can create a new device ID with the same name. '}
              Match the device ID in your phone’s Settings or check the request time.
            </p>
          ) : (
            !confirmed && (
              <p className="max-w-prose text-sm text-text-secondary">{accessGuidance(policies)}</p>
            )
          )}
          {confirmed && (
            <p role="status" className="max-w-prose text-sm text-text-secondary">
              <span className="font-mono text-text-primary">
                {confirmed.enrollmentId.slice(0, 12)}
              </span>{' '}
              {confirmed.tier === 'denied'
                ? 'was denied access to this computer.'
                : `now has ${hostAccessLabels[confirmed.tier]} access. Tap Refresh devices on your phone.`}
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-error">
              {error}
            </p>
          )}
          <div className="divide-y divide-border-subtle">
            {[...pending, ...decided].map((policy) => (
              <DeviceRow
                key={policy.enrollmentId}
                policy={policy}
                busy={busy}
                onChange={(tier) => void update(policy.enrollmentId, tier)}
                onForget={() => setForget(policy)}
              />
            ))}
          </div>
        </>
      )}
      <ConfirmDialog
        open={forget !== null}
        title={forget?.tier === 'pending' ? 'Dismiss this request?' : 'Forget this device?'}
        description={
          forget &&
          (forget.tier === 'pending'
            ? `${deviceName(forget)} (${forget.enrollmentId.slice(0, 12)}) can request access again. Choose Deny instead to block this device.`
            : `This removes the decision for ${deviceName(forget)} (${forget.enrollmentId.slice(0, 12)}). The next time it connects, it will need your permission again.`)
        }
        tone="danger"
        confirmLabel={forget?.tier === 'pending' ? 'Dismiss request' : 'Forget device'}
        loading={busy !== null}
        onConfirm={() => forget && void update(forget.enrollmentId, 'forget')}
        onCancel={() => setForget(null)}
      />
    </SettingsPanel>
  );
}

function DeviceRow({
  policy,
  busy,
  onChange,
  onForget,
}: {
  policy: CompanionEnrollmentPolicy;
  busy: string | null;
  onChange: (tier: CompanionPolicyState) => void;
  onForget: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const id = useId();
  const pending = policy.tier === 'pending';
  const denied = policy.tier === 'denied';
  const current = busy === policy.enrollmentId;
  const name = deviceName(policy);
  const shortId = policy.enrollmentId.slice(0, 12);
  const time = new Date(policy.decidedAt ?? policy.firstSeenAt);
  return (
    <div
      className="@container/decision space-y-3 py-4 first:pt-0 last:pb-0"
      role="group"
      aria-label={`${name} · ${shortId}`}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-0 basis-full items-center gap-3 @min-[36rem]/decision:flex-1">
          <MonitorSmartphone
            size={18}
            aria-hidden="true"
            className="shrink-0 text-text-secondary"
          />
          <div className="min-w-0 flex-1">
            <p className="break-words text-sm font-semibold text-text-primary">{name}</p>
            <p className="mt-0.5 text-xs text-text-tertiary">
              Device ID{' '}
              <span
                title={policy.enrollmentId}
                className="select-text font-mono text-text-secondary"
              >
                {shortId}
              </span>
              {' · '}
              {pending ? 'Requested' : 'Updated'}{' '}
              <time dateTime={policy.decidedAt ?? policy.firstSeenAt} title={time.toLocaleString()}>
                {time.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' })}
              </time>
            </p>
          </div>
        </div>
        <span
          role="status"
          className={cx(
            'inline-flex items-center gap-1.5 text-xs font-medium mr-auto',
            pending ? 'text-warning' : denied ? 'text-error' : 'text-text-secondary',
          )}
        >
          {pending ? (
            <Clock3 size={14} aria-hidden="true" />
          ) : (
            !denied && <Check size={14} className="text-success" aria-hidden="true" />
          )}
          {current ? 'Updating…' : hostAccessLabels[policy.tier]}
        </span>
        {pending ? (
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="sm" disabled={busy !== null} onClick={onForget}>
              Dismiss…
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => onChange('denied')}
              disabled={busy !== null}
            >
              Deny
            </Button>
          </div>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            disabled={busy !== null}
            aria-expanded={editing}
            onClick={() => setEditing(!editing)}
          >
            Change access{' '}
            <ChevronDown
              size={14}
              aria-hidden="true"
              className={editing ? 'rotate-180' : undefined}
            />
          </Button>
        )}
      </div>
      {(pending || editing) && (
        <div className="space-y-2">
          <div className="grid gap-2 @min-[34rem]/decision:grid-cols-3">
            {levels.map(({ tier, detail, icon: Icon }) => {
              const selected = tier === policy.tier;
              return (
                <button
                  key={tier}
                  type="button"
                  aria-label={hostAccessLabels[tier]}
                  aria-describedby={`${id}-${tier}`}
                  aria-pressed={selected}
                  disabled={busy !== null || selected}
                  onClick={() => {
                    setEditing(false);
                    onChange(tier);
                  }}
                  className={cx(
                    'flex flex-col gap-1 rounded-lg border px-3 py-2.5 text-left transition-colors',
                    selected
                      ? 'border-accent bg-accent/10'
                      : 'border-border bg-bg-secondary enabled:hover:border-accent enabled:hover:bg-bg-tertiary disabled:opacity-50',
                  )}
                >
                  <span className="flex items-center gap-2 text-sm font-medium text-text-primary">
                    <Icon
                      size={15}
                      aria-hidden="true"
                      className={selected ? 'text-accent' : 'text-text-secondary'}
                    />
                    {hostAccessLabels[tier]}
                  </span>
                  <span id={`${id}-${tier}`} className="text-xs leading-5 text-text-secondary">
                    {detail}
                  </span>
                </button>
              );
            })}
          </div>
          {!pending && (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button variant="ghost" size="sm" disabled={busy !== null} onClick={onForget}>
                Forget device…
              </Button>
              {!denied && (
                <Button
                  variant="danger"
                  size="sm"
                  disabled={busy !== null}
                  onClick={() => {
                    setEditing(false);
                    onChange('denied');
                  }}
                >
                  Deny access
                </Button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
