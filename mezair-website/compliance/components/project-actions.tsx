"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

export function CopyMcpUrl({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="button"
      onClick={async () => {
        await navigator.clipboard.writeText(url);
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
      }}
    >
      {copied ? "Copied" : "Copy URL"}
    </button>
  );
}

export function ExportPackButton({ packId }: { packId: string }) {
  const [state, setState] = useState("Export PDF");
  return (
    <button
      className="button"
      disabled={state === "Exporting…"}
      onClick={async () => {
        setState("Exporting…");
        const response = await fetch(`/api/compliance/exports/${packId}`, { method: "POST" });
        const result = await response.json();
        if (!response.ok) {
          setState(
            result.code === "ORGANISATION_READ_ONLY_OR_EXPORT_LIMIT"
              ? "Export limit reached"
              : "Export failed"
          );
          return;
        }
        const link = document.createElement("a");
        link.href = `/api/compliance/exports/${result.exportId}/download`;
        link.download = "compliance-pack.pdf";
        link.click();
        setState("Export PDF");
      }}
    >
      {state}
    </button>
  );
}

export function DeleteProjectButton({ projectId }: { projectId: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  return (
    <button
      className="button danger-button"
      disabled={pending}
      onClick={async () => {
        if (!window.confirm("Move this project to pending deletion? It can be restored for 30 days.")) return;
        setPending(true);
        const response = await fetch(`/api/compliance/projects/${projectId}/delete`, { method: "POST" });
        if (response.ok) {
          router.push("/compliance/projects");
          router.refresh();
        } else {
          setPending(false);
        }
      }}
    >
      {pending ? "Deleting…" : "Delete project"}
    </button>
  );
}

export function RestoreProjectButton({ projectId }: { projectId: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  return (
    <button
      className="button"
      disabled={pending}
      onClick={async () => {
        setPending(true);
        const response = await fetch(`/api/compliance/projects/${projectId}/restore`, { method: "POST" });
        setPending(false);
        if (response.ok) router.refresh();
      }}
    >
      {pending ? "Restoring…" : "Restore"}
    </button>
  );
}

export function ProjectToken({ projectId }: { projectId: string }) {
  const [token, setToken] = useState("");
  const [message, setMessage] = useState("");
  async function change(method: "POST" | "DELETE") {
    setToken("");
    setMessage("Updating…");
    try {
      const response = await fetch(`/api/compliance/projects/${projectId}/token`, { method });
      if (!response.ok) throw new Error();
      const data = await response.json();
      setToken(data.token ?? "");
      setMessage(data.token ? "Copy this token now. It expires in 30 days." : "Token revoked.");
    } catch {
      setMessage("Could not update the token.");
    }
  }
  return (
    <div>
      <p>
        Paste a token into Desktop → Library → Compliance or use it as an MCP bearer token. It allows reading
        and writing this project. Creating a new token disconnects your previous clients.
      </p>
      <div className="actions">
        <button className="button primary" onClick={() => change("POST")}>
          Create project token
        </button>
        <button className="button" onClick={() => change("DELETE")}>
          Revoke token
        </button>
      </div>
      <p role="status">{message}</p>
      {token && (
        <input
          aria-label="Project token"
          type="password"
          readOnly
          value={token}
          onFocus={(event) => event.target.select()}
        />
      )}
      {token && (
        <button
          className="button"
          onClick={async () => {
            await navigator.clipboard.writeText(token);
            setToken("");
            setMessage("Copied.");
          }}
        >
          Copy token
        </button>
      )}
    </div>
  );
}
