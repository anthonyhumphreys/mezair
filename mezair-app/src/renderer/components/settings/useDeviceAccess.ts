import { useCallback, useEffect, useRef, useState } from 'react';
import type { CompanionEnrollmentPolicy } from '../../../shared/types';

type AccessSnapshot = {
  state: 'loading' | 'signed-out' | 'expired' | 'ready' | 'error';
  policies: CompanionEnrollmentPolicy[];
};

/** Read local decisions only. Never dial, fetch the remote roster or request access on navigation. */
export async function readDeviceAccess(): Promise<AccessSnapshot> {
  const { auth, sessionExpired } = await window.mezair.syncRuntime.status();
  if (sessionExpired) return { state: 'expired', policies: [] };
  if (auth.state !== 'signed-in' || !auth.accountId || !auth.enrollmentId) {
    return { state: 'signed-out', policies: [] };
  }
  // A Mac retains its decision history across sign-outs. A name is not a device identity.
  const policies = await window.mezair.mobileCompanion.listEnrollmentPolicies();
  return {
    state: 'ready',
    policies: policies.filter(
      (policy) => policy.accountId === auth.accountId && policy.enrollmentId !== auth.enrollmentId,
    ),
  };
}

export function useDeviceAccess() {
  const [snapshot, setSnapshot] = useState<AccessSnapshot>({ state: 'loading', policies: [] });
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++sequence.current;
    try {
      const next = await readDeviceAccess();
      if (request === sequence.current) setSnapshot(next);
    } catch {
      if (request === sequence.current) setSnapshot({ state: 'error', policies: [] });
    }
  }, []);

  useEffect(() => {
    const unsubscribe = window.mezair.mobileCompanion.onEvent((event) => {
      if (event.type === 'settings') void refresh();
    });
    const unsubscribeSession = window.mezair.syncRuntime.onSessionExpiryChanged(
      () => void refresh(),
    );
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      sequence.current++;
      unsubscribe();
      unsubscribeSession();
      window.removeEventListener('focus', refresh);
    };
  }, [refresh]);

  return { ...snapshot, refresh };
}
