import { CloudOff, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { presentSetupError } from '../../utils/setup-error';

export function SyncSessionBanner() {
  const [expired, setExpired] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { pathname } = useLocation();

  useEffect(() => {
    // Subscribe first so a late startup snapshot cannot undo a newer event.
    let stale = false;
    const runtime = window.mezair.syncRuntime;
    const unsubscribe = runtime.onSessionExpiryChanged((next) => {
      stale = true;
      setExpired(next);
      setError(null);
    });
    void runtime
      .status()
      .then((status) => {
        if (!stale) setExpired(status.sessionExpired);
      })
      .catch(() => undefined);
    return () => {
      stale = true;
      unsubscribe();
    };
  }, []);

  // Settings has its own sign-in controls, including recovery-code protection.
  if (!expired || (pathname === '/settings/sync' && !pending)) return null;

  async function signIn() {
    setPending(true);
    setError(null);
    try {
      await window.mezair.syncRuntime.signIn();
    } catch (cause) {
      const message = presentSetupError(cause, 'Could not sign in. Try again.');
      if (message !== 'Sign-in cancelled.') setError(message);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex shrink-0 items-center gap-3 border-b border-warning/30 bg-warning/10 px-4 py-2 text-sm text-text-primary">
      {pending ? (
        <Loader2
          size={16}
          className="shrink-0 animate-spin motion-reduce:animate-none"
          aria-hidden
        />
      ) : (
        <CloudOff size={16} className="shrink-0 text-warning" aria-hidden />
      )}
      <div className="min-w-0 flex-1" role="status" aria-live="polite">
        {pending
          ? 'Finish signing in in your browser.'
          : 'Sync and Mesh are paused. Sign in again to reconnect this device.'}
        {error && <p className="break-words text-xs text-error">{error}</p>}
      </div>
      {pending ? (
        <button
          type="button"
          className="shrink-0 text-xs underline"
          onClick={() => {
            void window.mezair.syncRuntime
              .cancelSignIn()
              .catch(() => setError('Could not cancel sign-in.'));
          }}
        >
          Cancel
        </button>
      ) : (
        <>
          <Link
            className="shrink-0 text-xs text-text-secondary hover:underline"
            to="/settings/sync#sync-mesh"
          >
            Sync settings
          </Link>
          <button
            type="button"
            className="shrink-0 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-accent-foreground hover:bg-accent/90"
            onClick={() => void signIn()}
          >
            Sign in again
          </button>
        </>
      )}
    </div>
  );
}
