"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

type Framework = { id: string; name: string; description: string; version: number };
export function ProjectForm({ workspaceId, connecting }: { workspaceId: string; connecting?: boolean }) {
  const router = useRouter();
  const [frameworks, setFrameworks] = useState<Framework[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  useEffect(() => {
    fetch("/api/compliance/frameworks")
      .then((response) => response.json())
      .then((rows) => {
        if (!Array.isArray(rows)) throw new Error();
        setFrameworks(rows);
      })
      .catch(() => setError("Could not load frameworks."));
  }, []);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError("");
    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch("/api/compliance/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          workspaceId,
          name: form.get("name"),
          purpose: form.get("purpose"),
          frameworkVersionIds: selected,
        }),
      });
      const result = await response.json();
      if (!response.ok) {
        setError(result.error ?? "Could not create project.");
        setPending(false);
        return;
      }
      if (connecting) {
        const path = new URL(window.location.href);
        path.searchParams.set("selected", result.id);
        router.replace(path.pathname + path.search);
      } else router.push(`/compliance/projects/${result.id}`);
      router.refresh();
    } catch {
      setError("Could not confirm project creation. Refresh to check your projects.");
    } finally {
      setPending(false);
    }
  }
  return (
    <form onSubmit={submit} className="card" style={{ padding: 28, display: "grid", gap: 22, maxWidth: 760 }}>
      <label>
        <strong>Project name</strong>
        <input name="name" required minLength={2} className="field" placeholder="Customer portal" />
      </label>
      <label>
        <strong>Purpose</strong>
        <textarea
          name="purpose"
          required
          minLength={10}
          className="field"
          rows={4}
          placeholder="What this project does, who it affects, and why it exists."
        />
      </label>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend>
          <strong>Frameworks</strong>
        </legend>
        <p style={{ color: "var(--muted)", fontSize: 13 }}>
          Versions are pinned. You can preview changes before upgrading later.
        </p>
        <div style={{ display: "grid", gap: 10 }}>
          {frameworks.map((framework) => (
            <label className="choice" key={framework.id}>
              <input
                type="checkbox"
                checked={selected.includes(framework.id)}
                onChange={(event) =>
                  setSelected((current) =>
                    event.target.checked
                      ? [...current, framework.id]
                      : current.filter((id) => id !== framework.id)
                  )
                }
              />
              <span>
                <strong>
                  {framework.name} · v{framework.version}
                </strong>
                <small>{framework.description}</small>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {error && (
        <p role="alert" style={{ color: "var(--danger)" }}>
          {error}
        </p>
      )}
      <div>
        <button className="button primary" disabled={pending || !selected.length}>
          {pending ? "Creating…" : "Create project"}
        </button>
      </div>
    </form>
  );
}
