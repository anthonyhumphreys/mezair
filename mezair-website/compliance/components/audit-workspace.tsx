"use client";

import { ArrowRight, Bot, LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";

type Project = { id: string; name: string };

export function AuditWorkspace({ projects }: { projects: Project[] }) {
  const router = useRouter();
  const [projectId, setProjectId] = useState(projects[0]?.id ?? "");
  const [name, setName] = useState("Continuous compliance review");
  const [sourceLabel, setSourceLabel] = useState("");
  const [sourceUri, setSourceUri] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setPending(true);
    try {
      const response = await fetch("/api/compliance/audits", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId, name, sourceLabel, sourceUri: sourceUri || undefined }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.code ?? "AUDIT_START_FAILED");
      router.push(`/compliance/audits/${result.id}`);
    } catch {
      setPending(false);
      setError("We could not start this audit. Check the project and source details, then try again.");
    }
  }

  return (
    <form className="audit-form" onSubmit={submit}>
      <div className="audit-agent-callout">
        <Bot size={22} aria-hidden="true" />
        <div>
          <strong>Your agent does the exploring.</strong>
          <p>
            Mezair Compliance provides the MCP connection and the review record. The agent you already use can
            browse the service, read the documentation, and submit only the structured findings your team
            needs to review.
          </p>
        </div>
      </div>
      <label className="field-label">
        Project
        <select
          className="field"
          value={projectId}
          onChange={(event) => setProjectId(event.target.value)}
          required
          disabled={!projects.length}
        >
          <option value="">Choose a project</option>
          {projects.map((project) => (
            <option value={project.id} key={project.id}>
              {project.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field-label">
        Name this audit
        <input
          className="field"
          value={name}
          onChange={(event) => setName(event.target.value)}
          required
          maxLength={120}
        />
      </label>
      <label className="field-label">
        What is the agent reviewing?
        <input
          className="field"
          placeholder="Customer-facing web app, privacy pack, supplier review…"
          value={sourceLabel}
          onChange={(event) => setSourceLabel(event.target.value)}
          required
          maxLength={300}
        />
      </label>
      <label className="field-label">
        Source link <span className="field-optional">optional</span>
        <input
          className="field"
          type="url"
          inputMode="url"
          placeholder="https://example.com"
          value={sourceUri}
          onChange={(event) => setSourceUri(event.target.value)}
        />
      </label>
      <div className="audit-form-footer">
        <p className="field-help">
          Nothing is fetched or uploaded by Mezair Compliance. Your agent keeps its browsing session or
          document access; Mezair Compliance receives source-cited findings, review decisions, and evidence
          history.
        </p>
        <button className="button primary" type="submit" disabled={pending || !projects.length}>
          {pending ? (
            <>
              <LoaderCircle size={16} className="spin" /> Starting audit…
            </>
          ) : (
            <>
              Create audit workspace <ArrowRight size={16} />
            </>
          )}
        </button>
      </div>
      {error && (
        <p className="error-message" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
