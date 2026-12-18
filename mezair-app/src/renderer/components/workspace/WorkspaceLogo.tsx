import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { WorkspaceSummary } from '../../../shared/types';
import { Button } from '../ui';

type LogoWorkspace = Pick<WorkspaceSummary, 'id' | 'name' | 'repoCount' | 'updatedAt'>;

const changeEvent = 'mezair:workspace-logo-changed';
const storageKey = (id: string) => `mezair:workspace-logo:${id}`;

function subscribe(listener: () => void) {
  window.addEventListener(changeEvent, listener);
  window.addEventListener('storage', listener);
  return () => {
    window.removeEventListener(changeEvent, listener);
    window.removeEventListener('storage', listener);
  };
}

function useLogoPreference(id: string) {
  return useSyncExternalStore(
    subscribe,
    () => {
      try {
        const value = localStorage.getItem(storageKey(id));
        return value === 'initials' || value?.startsWith('data:image/png;base64,') ? value : null;
      } catch {
        return null;
      }
    },
    () => null,
  );
}

export function setLogoPreference(id: string, value: string | null) {
  if (value === null) localStorage.removeItem(storageKey(id));
  else localStorage.setItem(storageKey(id), value);
  window.dispatchEvent(new Event(changeEvent));
}

// Decode in Chromium's image context (including ICO and SVG). Only keep a
// small static PNG, never the original document, metadata or absolute path.
async function thumbnail(src: string): Promise<string> {
  const image = new Image();
  image.src = src;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 96;
  const ctx = canvas.getContext('2d');
  if (!ctx || !image.naturalWidth || !image.naturalHeight) throw new Error('Invalid image');
  const scale = 96 / Math.max(image.naturalWidth, image.naturalHeight);
  const width = image.naturalWidth * scale;
  const height = image.naturalHeight * scale;
  ctx.drawImage(image, (96 - width) / 2, (96 - height) / 2, width, height);
  return canvas.toDataURL('image/png');
}

async function detectLogo(id: string) {
  const candidates = await window.mezair.workspace.logoCandidates(id);
  for (const src of candidates) {
    const logo = await thumbnail(src).catch(() => null);
    if (logo) return logo;
  }
  return null;
}

export function WorkspaceLogo({ workspace }: { workspace: LogoWorkspace }) {
  const { id, name, repoCount, updatedAt } = workspace;
  const preference = useLogoPreference(id);
  const [detected, setDetected] = useState<string | null>(null);
  useEffect(() => {
    setDetected(null);
    if (preference || !repoCount) return;
    let cancelled = false;
    void detectLogo(id)
      .then((logo) => {
        if (!cancelled) setDetected(logo);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [id, preference, repoCount, updatedAt]);

  const logo = preference ?? detected;
  return logo && logo !== 'initials' ? (
    <img
      src={logo}
      alt=""
      draggable={false}
      className="size-4/5 rounded-[inherit] object-contain"
    />
  ) : (
    <>{name.slice(0, 2).toUpperCase()}</>
  );
}

export function WorkspaceLogoEditor({ workspace }: { workspace: LogoWorkspace }) {
  const preference = useLogoPreference(workspace.id);
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  function save(value: string | null) {
    try {
      setLogoPreference(workspace.id, value);
      setError('');
    } catch {
      setError('Could not save this logo on this device.');
    }
  }

  async function choose(file: File) {
    if (file.size > 5 * 1024 * 1024) {
      setError('Choose an image smaller than 5 MB.');
      return;
    }
    setBusy(true);
    try {
      const src = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      save(await thumbnail(src));
    } catch {
      setError('Could not read this image. Try another file.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-bg-tertiary text-sm font-semibold">
          <WorkspaceLogo workspace={workspace} />
        </span>
        <div className="flex flex-wrap gap-1.5">
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => input.current?.click()}
          >
            Choose image…
          </Button>
          <input
            ref={input}
            hidden
            type="file"
            accept=".png,.jpg,.jpeg,.webp,.svg,.ico"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) void choose(file);
            }}
          />
          <Button
            size="sm"
            variant={preference === null ? 'primary' : 'secondary'}
            aria-pressed={preference === null}
            disabled={busy}
            onClick={() => save(null)}
          >
            Automatic
          </Button>
          <Button
            size="sm"
            variant={preference === 'initials' ? 'primary' : 'secondary'}
            aria-pressed={preference === 'initials'}
            disabled={busy}
            onClick={() => save('initials')}
          >
            Initials
          </Button>
        </div>
      </div>
      <p className="text-xs text-text-tertiary">
        {preference === null
          ? 'Uses a favicon or logo from a local repository, falling back to initials.'
          : preference === 'initials'
            ? 'Showing initials on this device.'
            : 'Using a custom image on this device.'}
      </p>
      {error && (
        <p role="alert" className="text-xs text-error">
          {error}
        </p>
      )}
    </div>
  );
}
