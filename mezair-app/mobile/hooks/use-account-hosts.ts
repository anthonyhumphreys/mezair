import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import {
  dialAccountHosts,
  hostGuidance,
  needsDiscoveryRetry,
  noHostsMessage,
  otherAccountDevices,
  type DialedHost,
} from '@/lib/account-dial';
import {
  AccountRpcError,
  getAccountConnection,
  getAccountPresence,
  listAccountDevices,
} from '@/lib/mezair-account';
import { onMobileMeshAccountInvalidated } from '@/lib/mesh-account-lifecycle';

interface Discovery {
  signedIn: boolean;
  selfEnrollmentId?: string;
  checking: boolean;
  hosts: DialedHost[];
  devices?: ReturnType<typeof otherAccountDevices>;
  error?: string;
}

const discoveryRetries = 6;
const initial: Discovery = { signedIn: false, checking: false, hosts: [] };

export function useAccountHosts(
  connected: boolean,
  refreshConnections: (signal: AbortSignal) => Promise<void>,
) {
  const [state, setState] = useState(initial);
  const current = useRef<AbortController | null>(null);
  const reload = useRef(refreshConnections);
  useEffect(() => {
    reload.current = refreshConnections;
  }, [refreshConnections]);

  const retry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancel = useCallback(() => {
    current.current?.abort();
    current.current = null;
    clearTimeout(retry.current);
  }, []);

  const discover = useCallback(
    async function discover(remaining = discoveryRetries) {
      cancel();
      const controller = new AbortController();
      current.current = controller;
      const { signal } = controller;
      try {
        const account = await getAccountConnection();
        if (signal.aborted) return;
        if (!account) {
          setState(initial);
          return;
        }
        const selfEnrollmentId = account.session.enrollmentId;
        setState((previous) => ({
          signedIn: true,
          selfEnrollmentId,
          checking: true,
          hosts: previous.selfEnrollmentId === selfEnrollmentId ? previous.hosts : [],
          devices: previous.selfEnrollmentId === selfEnrollmentId ? previous.devices : undefined,
        }));
        const hosts = await dialAccountHosts(account, signal);
        if (signal.aborted) return;
        const ready = hosts.some((host) => host.outcome === 'ready');
        if (ready) await reload.current(signal);
        if (signal.aborted) return;
        setState((previous) => ({ ...previous, signedIn: true, checking: false, hosts }));
        if (remaining > 0 && needsDiscoveryRetry(hosts)) {
          retry.current = setTimeout(() => {
            if (AppState.currentState === 'active' && !signal.aborted) void discover(remaining - 1);
          }, 10_000);
        }
        // Keep roster lookup off the connection path and out of timed retries.
        if (remaining === discoveryRetries) {
          void Promise.all([
            listAccountDevices(),
            hosts.length ? undefined : getAccountPresence().catch(() => undefined),
          ])
            .then(([roster, presence]) => {
              if (signal.aborted) return;
              const devices = otherAccountDevices(
                account.session.enrollmentId,
                roster.devices,
                presence?.devices,
              );
              setState((previous) => ({ ...previous, devices }));
            })
            .catch(() => undefined);
        }
      } catch (error) {
        if (signal.aborted) return;
        const code = error instanceof AccountRpcError ? error.code : undefined;
        setState((previous) => ({
          ...previous,
          checking: false,
          hosts: [],
          error:
            code === 'untrusted-enrollment'
              ? 'This phone hasn’t been trusted for Mesh. Check Devices in Sync & Mesh on your Mac.'
              : code === 'unauthenticated'
                ? 'Your account session expired. Sign out and sign in again.'
                : 'Couldn’t check account hosts. Check your connection and refresh devices.',
        }));
      }
    },
    [cancel],
  );

  useEffect(() => {
    const unsubscribe = onMobileMeshAccountInvalidated(() => {
      cancel();
      setState(initial);
    });
    if (AppState.currentState === 'active') void discover();
    return () => {
      unsubscribe();
      cancel();
    };
  }, [cancel, discover]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (
        next === 'active' &&
        (!connected || !state.signedIn || needsDiscoveryRetry(state.hosts)) &&
        !state.checking
      )
        void discover();
    });
    return () => subscription.remove();
  }, [connected, discover, state.checking, state.hosts, state.signedIn]);

  const pending = state.hosts.find((host) => host.outcome === 'approval-required');
  const first = pending ?? state.hosts.find((host) => host.outcome !== 'offline') ?? state.hosts[0];
  const message =
    state.error ??
    (first
      ? hostGuidance(first.outcome)
      : state.checking
        ? 'Looking for Macs on your account…'
        : state.devices?.length === 0
          ? 'Only this phone is registered. On your Mac, sign in to Sync & Mesh with this same account.'
          : noHostsMessage);
  return useMemo(() => {
    const names = new Map(
      state.devices?.map((device) => [device.enrollmentId, device.displayName]),
    );
    const hosts = state.hosts.map((host) => {
      const name = names.get(host.enrollmentId);
      return {
        ...host,
        displayName: name || host.displayName,
        unnamed: names.has(host.enrollmentId) && !name,
      };
    });
    return { ...state, hosts, message, refresh: discover };
  }, [state, message, discover]);
}
