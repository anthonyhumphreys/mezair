import { useEffect, useRef, useState } from 'react';
import { GrokCloudPanel } from '../settings/GrokCloudPanel';

export function GrokCloudDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [legacyConnected, setLegacyConnected] = useState(false);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    let disposed = false;
    void window.mezair.cloudAgentSettings.get().then(
      (snapshot) => {
        if (!disposed)
          setLegacyConnected(
            snapshot.providers.some((p) => p.provider === 'cursor' && p.connected),
          );
      },
      () => {
        // A separate Cloud key remains usable without the legacy SDK.
      },
    );
    return () => {
      disposed = true;
      element.close();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      role="dialog"
      aria-labelledby="grok-build-cloud-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      className="m-auto max-h-[85vh] w-[min(92vw,42rem)] overflow-auto rounded-xl border border-border bg-bg-primary p-4 text-text-primary shadow-xl backdrop:bg-black/50"
    >
      <div className="sticky top-0 z-10 mb-3 flex items-center justify-between gap-4 bg-bg-primary py-2 text-xs">
        <p className="text-text-secondary">
          Your chat and draft stay here. Closing this window leaves cloud runs active.
        </p>
        <button
          type="button"
          disabled={busy}
          onClick={onClose}
          className="rounded-md border border-border px-3 py-1.5 hover:bg-bg-tertiary disabled:opacity-50"
        >
          Close
        </button>
      </div>
      <GrokCloudPanel legacyConnected={legacyConnected} onBusyChange={setBusy} />
    </dialog>
  );
}
