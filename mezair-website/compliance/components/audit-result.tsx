"use client";

import { Check, ExternalLink, LoaderCircle, UploadCloud, X } from "lucide-react";
import { useState } from "react";

type Finding = {
  id: string;
  category: string;
  severity: "low" | "medium" | "high" | "critical";
  status: "open" | "accepted" | "dismissed";
  title: string;
  summary: string;
  evidenceExcerpt: string;
  sourceLabel: string;
  sourceLocator: string | null;
  recommendation: string;
};

type Project = { id: string; name: string };

export function AuditResult({
  auditId,
  initialFindings,
  projects,
  readOnly,
  initialProjectId,
}: {
  auditId: string;
  initialFindings: Finding[];
  projects: Project[];
  initialProjectId?: string;
  readOnly?: boolean;
}) {
  const [findings, setFindings] = useState(initialFindings);
  const [projectId, setProjectId] = useState(initialProjectId ?? projects[0]?.id ?? "");
  const [busyId, setBusyId] = useState("");
  const [message, setMessage] = useState("");
  const accepted = findings.filter((finding) => finding.status === "accepted");

  async function setStatus(findingId: string, status: Finding["status"]) {
    setBusyId(findingId);
    setMessage("");
    try {
      const response = await fetch(`/api/compliance/audits/${auditId}/findings/${findingId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status }),
      });
      if (!response.ok) throw new Error("review_failed");
      const updated = (await response.json()) as Finding;
      setFindings((current) => current.map((finding) => (finding.id === updated.id ? updated : finding)));
      setMessage(
        status === "accepted"
          ? "Finding accepted for evidence promotion."
          : status === "dismissed"
            ? "Finding dismissed from the open review queue."
            : "Finding returned to the open review queue."
      );
    } catch {
      setMessage("We could not save that review decision. Try again.");
    } finally {
      setBusyId("");
    }
  }

  async function promote() {
    if (!projectId || !accepted.length) return;
    setBusyId("promote");
    setMessage("");
    try {
      const response = await fetch(`/api/compliance/audits/${auditId}/promote`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectId, findingIds: accepted.map((finding) => finding.id) }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.code ?? "promote_failed");
      setMessage(
        `${result.promoted} accepted finding${result.promoted === 1 ? " is" : "s are"} now in the project evidence record.`
      );
    } catch {
      setMessage("We could not promote those findings. Check the project access and try again.");
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="audit-result-workspace">
      <div className="audit-result-toolbar">
        <div>
          <strong>
            {findings.length} finding{findings.length === 1 ? "" : "s"}
          </strong>
          <small>
            {accepted.length} accepted for evidence ·{" "}
            {findings.filter((finding) => finding.status === "open").length} still open
          </small>
        </div>
        {!readOnly && (
          <div className="promote-controls">
            <label htmlFor="audit-project">Add accepted findings to</label>
            <select
              id="audit-project"
              className="field"
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
              disabled={!projects.length}
            >
              <option value="">Choose a project</option>
              {projects.map((project) => (
                <option value={project.id} key={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
            <button
              className="button primary"
              type="button"
              onClick={promote}
              disabled={!projectId || !accepted.length || busyId === "promote"}
            >
              {busyId === "promote" ? <LoaderCircle size={15} className="spin" /> : <UploadCloud size={15} />}{" "}
              Promote accepted
            </button>
          </div>
        )}
      </div>
      {findings.map((finding) => (
        <article className={`finding-row finding-${finding.severity}`} key={finding.id}>
          <div className="finding-marker" aria-hidden="true">
            {finding.status === "accepted" ? (
              <Check size={16} />
            ) : finding.status === "dismissed" ? (
              <X size={16} />
            ) : (
              <span>{finding.severity === "critical" ? "!" : "·"}</span>
            )}
          </div>
          <div className="finding-content">
            <div className="finding-heading">
              <div>
                <span className="finding-category">{finding.category}</span>
                <h2>{finding.title}</h2>
              </div>
              <span className={`severity-badge severity-${finding.severity}`}>{finding.severity}</span>
            </div>
            <p>{finding.summary}</p>
            <blockquote>
              <span>Agent evidence</span>
              {finding.evidenceExcerpt}
            </blockquote>
            <div className="finding-meta">
              <span>Source: {finding.sourceLabel}</span>
              {finding.sourceLocator?.startsWith("http") && (
                <a href={finding.sourceLocator} target="_blank" rel="noreferrer">
                  Open source <ExternalLink size={13} />
                </a>
              )}
            </div>
            <p className="recommendation">
              <strong>Suggested next step</strong>
              {finding.recommendation}
            </p>
            {!readOnly && (
              <div className="finding-actions">
                <button
                  type="button"
                  className="button"
                  onClick={() => setStatus(finding.id, "accepted")}
                  disabled={busyId === finding.id || finding.status === "accepted"}
                >
                  <Check size={14} /> {finding.status === "accepted" ? "Accepted" : "Accept finding"}
                </button>
                <button
                  type="button"
                  className="button ghost"
                  onClick={() => setStatus(finding.id, finding.status === "dismissed" ? "open" : "dismissed")}
                  disabled={busyId === finding.id}
                >
                  {finding.status === "dismissed" ? "Reopen" : "Dismiss"}
                </button>
              </div>
            )}
          </div>
        </article>
      ))}
      {!findings.length && (
        <div className="empty-state">
          <h3>The agent has not submitted findings yet.</h3>
          <p>
            Keep the workspace open while the agent explores. Source-cited findings will appear here for
            review.
          </p>
        </div>
      )}
      {message && (
        <p className="form-message" aria-live="polite">
          {message}
        </p>
      )}
    </div>
  );
}
