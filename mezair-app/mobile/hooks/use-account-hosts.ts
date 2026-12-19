import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import {
  dialAccountHosts,
  hostGuidance,
  noHostsMessage,
  type DialedHost,
} from '@/lib/account-dial';
import { AccountRpcError, getAccountConnection, listAccountDevices } from '@/lib/mezair-account';
import { onMobileMeshAccountInvalidated } from '@/lib/mesh-account-lifecycle';

interface Discovery {
  signedIn: boolean;
  checking: boolean;
  hosts: DialedHost[];
  error?: string;
}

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
    async function discover(remaining = 6) {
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
        setState((previous) => ({
          signedIn: true,
          checking: true,
          hosts: previous.hosts,
        }));
        const hosts = await dialAccountHosts(account, signal);
        if (signal.aborted) return;
        const ready = hosts.some((host) => host.outcome === 'ready');
        if (ready) await reload.current(signal);
        if (signal.aborted) return;
        setState({ signedIn: true, checking: false, hosts });
        if (remaining > 0 && hosts.some((host) => host.outcome === 'approval-required')) {
          retry.current = setTimeout(() => {
            if (AppState.currentState === 'active' && !signal.aborted) void discover(remaining - 1);
          }, 10_000);
        }
        // Names are optional. A failed device roster must never hide a working host.
        if (hosts.length) {
          void listAccountDevices()
            .then(({ devices }) => {
              if (signal.aborted) return;
              const names = new Map(
                devices
                  .filter((d) => !d.revoked && typeof d.displayName === 'string')
                  .map((d) => [d.enrollmentId, d.displayName]),
              );
              setState({
                signedIn: true,
                checking: false,
                hosts: hosts.map((host) => ({
                  ...host,
                  displayName: names.get(host.enrollmentId) || host.displayName,
                })),
              });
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
      if (next === 'active' && (!connected || !state.signedIn) && !state.checking) void discover();
    });
    return () => subscription.remove();
  }, [connected, discover, state.checking, state.signedIn]);

  const pending = state.hosts.find((host) => host.outcome === 'approval-required');
  const first = pending ?? state.hosts.find((host) => host.outcome !== 'offline') ?? state.hosts[0];
  const message =
    state.error ??
    (first
      ? hostGuidance(first.outcome)
      : state.checking
        ? 'Looking for Macs on your account…'
        : noHostsMessage);
  return useMemo(() => ({ ...state, message, refresh: discover }), [state, message, discover]);
}
