"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { FrameworkDefinition } from "@/compliance/lib/framework";

const starter: FrameworkDefinition = {
  key: "custom_framework",
  name: "Custom framework",
  description: "Organisation-specific assurance framework",
  sections: [
    {
      key: "governance",
      title: "Governance",
      guidance: "Describe ownership and oversight.",
      reviewIntervalDays: 90,
      fields: [
        {
          key: "owner",
          label: "Accountable owner",
          type: "person",
          guidance: "Name the accountable person.",
          required: true,
          evidenceTypes: ["decision"],
        },
      ],
    },
  ],
};

type InitialFramework = {
  versionId: string;
  version: number;
  state: "draft" | "published" | "archived";
  name: string;
  key: string;
  description: string;
  definition: FrameworkDefinition;
  editable: boolean;
};

export function FrameworkForm({
  initial,
  workspaceId,
}: {
  initial?: InitialFramework;
  workspaceId?: string;
}) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [pending, setPending] = useState("");
  const definition = initial?.definition ?? starter;

  async function parse(response: Response) {
    const result = await response.json();
    if (!response.ok) {
      if (result.code === "VALIDATION_ERROR")
        throw new Error(
          result.details
            ?.map(
              (item: { path: Array<string | number>; message: string }) =>
                `${item.path.join(".")}: ${item.message}`
            )
            .join("; ") || "Framework validation failed"
        );
      throw new Error(result.code ?? result.error ?? "Framework change failed");
    }
    return result;
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending("save");
    setError("");
    const form = new FormData(event.currentTarget);
    try {
      const nextDefinition = JSON.parse(String(form.get("definition")));
      const response = await fetch(
        initial ? `/api/compliance/frameworks/${initial.versionId}` : "/api/compliance/frameworks",
        {
          method: initial ? "PUT" : "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            workspaceId,
            name: form.get("name"),
            ...(initial ? {} : { key: form.get("key") }),
            description: form.get("description"),
            definition: nextDefinition,
          }),
        }
      );
      const result = await parse(response);
      router.push(
        initial
          ? `/compliance/frameworks/${initial.versionId}`
          : `/compliance/frameworks/${result.version.id}`
      );
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Invalid framework JSON");
      setPending("");
    }
  }

  async function action(name: "publish" | "next") {
    if (!initial) return;
    if (name === "publish" && !window.confirm("Publish this version? Published definitions are immutable."))
      return;
    setPending(name);
    setError("");
    try {
      const result = await parse(
        await fetch(`/api/compliance/frameworks/${initial.versionId}/${name}`, { method: "POST" })
      );
      router.push(name === "next" ? `/compliance/frameworks/${result.id}` : "/compliance/frameworks");
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Framework change failed");
      setPending("");
    }
  }

  const canManage = initial?.editable ?? true;
  const editable = !initial || (canManage && initial.state === "draft");
  return (
    <form onSubmit={submit} className="card framework-form">
      <div className="form-grid">
        <label>
          <strong>Name</strong>
          <input
            className="field"
            name="name"
            required
            disabled={!editable}
            defaultValue={initial?.name ?? "Custom assurance framework"}
          />
        </label>
        <label>
          <strong>Stable key</strong>
          <input
            className="field"
            name="key"
            required
            pattern="[a-z][a-z0-9_]*"
            disabled={Boolean(initial)}
            defaultValue={initial?.key ?? "custom_assurance"}
          />
        </label>
      </div>
      <label>
        <strong>Description</strong>
        <textarea
          className="field"
          name="description"
          minLength={10}
          required
          disabled={!editable}
          defaultValue={initial?.description ?? "An organisation-specific assurance and evidence record."}
        />
      </label>
      <label>
        <strong>Definition</strong>
        <small className="field-help">
          Field keys are stable API contracts. Published versions cannot be edited.
        </small>
        <textarea
          className="field code-field"
          name="definition"
          rows={24}
          required
          disabled={!editable}
          defaultValue={JSON.stringify(definition, null, 2)}
        />
      </label>
      {error && (
        <p role="alert" className="error-message">
          {error}
        </p>
      )}
      <div className="form-actions">
        {editable && (
          <button className="button primary" disabled={Boolean(pending)}>
            {pending === "save" ? "Saving…" : initial ? "Save draft" : "Create draft"}
          </button>
        )}
        {initial?.state === "draft" && canManage && (
          <button
            className="button"
            type="button"
            onClick={() => action("publish")}
            disabled={Boolean(pending)}
          >
            {pending === "publish" ? "Publishing…" : "Publish version"}
          </button>
        )}
        {initial?.state === "published" && canManage && (
          <button
            className="button primary"
            type="button"
            onClick={() => action("next")}
            disabled={Boolean(pending)}
          >
            {pending === "next" ? "Creating…" : "Create next draft"}
          </button>
        )}
      </div>
    </form>
  );
}
