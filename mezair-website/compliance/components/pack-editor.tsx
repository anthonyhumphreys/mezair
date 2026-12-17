"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import type { FrameworkDefinition, FrameworkField, PackValues } from "@/compliance/lib/framework";
import { calculateCompleteness, conditionMatches } from "@/compliance/lib/framework";

type RevisionOption = { revision: number; rationale: string; createdAt: string };
type EvidenceOption = { id: string; label: string; category: string };
type ReviewState = { sectionKey: string; state: string; dueAt?: string | null };
type UpgradeOption = { id: string; version: number };

function displayState(state: string) {
  return state.replaceAll("_", " ");
}

function errorMessage(result: { code?: string; error?: string }) {
  if (result.code === "REVISION_CONFLICT")
    return "This pack changed in another session. Reload before saving again.";
  if (result.code === "ORGANISATION_READ_ONLY" || result.code?.startsWith("TRIAL_"))
    return "This organisation is read-only. Check the plan in Settings.";
  if (result.code === "VALIDATION_ERROR")
    return "Some values are invalid. Check the highlighted field types and try again.";
  return result.error && result.error !== "Something went wrong"
    ? result.error
    : "The change could not be saved.";
}

function JsonField({
  field,
  value,
  onChange,
  disabled,
}: {
  field: FrameworkField;
  value: unknown;
  onChange: (value: unknown) => void;
  disabled: boolean;
}) {
  const [text, setText] = useState(() =>
    typeof value === "string" && value ? value : JSON.stringify(value || [], null, 2)
  );
  const invalid = value !== undefined && value !== "" && value !== null && !Array.isArray(value);
  return (
    <>
      <textarea
        className="field code-field"
        rows={5}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          let parsed;
          try {
            parsed = JSON.parse(event.target.value);
          } catch {
            // Preserve the in-progress text so Save cannot send the previous array.
          }
          onChange(Array.isArray(parsed) ? parsed : event.target.value || []);
        }}
        disabled={disabled}
        aria-describedby={`${field.key}-hint`}
        aria-invalid={invalid}
      />
      {invalid && <small className="error-message">Enter a valid JSON array before saving.</small>}
    </>
  );
}

function FieldInput({
  field,
  value,
  onChange,
  disabled,
}: {
  field: FrameworkField;
  value: unknown;
  onChange: (value: unknown) => void;
  disabled: boolean;
}) {
  if (field.type === "boolean") {
    return (
      <select
        className="field"
        value={value === true ? "true" : value === false ? "false" : ""}
        onChange={(event) => onChange(event.target.value === "" ? "" : event.target.value === "true")}
        disabled={disabled}
      >
        <option value="">Not recorded</option>
        <option value="true">Yes</option>
        <option value="false">No</option>
      </select>
    );
  }
  if (field.type === "single_select" || field.type === "control_status") {
    return (
      <select
        className="field"
        value={String(value ?? "")}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
      >
        <option value="">Not recorded</option>
        {(field.options ?? ["not_started", "planned", "implemented", "verified"]).map((option) => (
          <option key={option} value={option}>
            {displayState(option)}
          </option>
        ))}
      </select>
    );
  }
  if (field.type === "multi_select") {
    const selected = Array.isArray(value) ? value.map(String) : [];
    return (
      <div className="check-grid">
        {(field.options ?? []).map((option) => (
          <label key={option} className="check-option">
            <input
              type="checkbox"
              checked={selected.includes(option)}
              disabled={disabled}
              onChange={(event) =>
                onChange(
                  event.target.checked ? [...selected, option] : selected.filter((item) => item !== option)
                )
              }
            />
            {option}
          </label>
        ))}
      </div>
    );
  }
  if (field.type === "table" || field.type === "risk" || field.type === "evidence_reference") {
    return <JsonField field={field} value={value} onChange={onChange} disabled={disabled} />;
  }
  if (field.type === "rich_text" || field.type === "text") {
    return (
      <textarea
        className="field"
        rows={field.type === "rich_text" ? 6 : 3}
        value={String(value ?? "")}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
      />
    );
  }
  return (
    <input
      className="field"
      type={
        field.type === "number"
          ? "number"
          : field.type === "date"
            ? "date"
            : field.type === "url"
              ? "url"
              : "text"
      }
      value={String(value ?? "")}
      onChange={(event) =>
        onChange(
          field.type === "number"
            ? event.target.value === ""
              ? ""
              : Number(event.target.value)
            : event.target.value
        )
      }
      disabled={disabled}
    />
  );
}

export function PackEditor({
  packId,
  revision,
  definition,
  initialValues,
  initialEvidenceIds,
  evidence,
  reviews,
  revisions,
  upgrades,
  canEdit,
  canReview,
  writable,
}: {
  packId: string;
  revision: number;
  definition: FrameworkDefinition;
  initialValues: PackValues;
  initialEvidenceIds: string[];
  evidence: EvidenceOption[];
  reviews: ReviewState[];
  revisions: RevisionOption[];
  upgrades: UpgradeOption[];
  canEdit: boolean;
  canReview: boolean;
  writable: boolean;
}) {
  const router = useRouter();
  const [values, setValues] = useState<PackValues>(initialValues);
  const [evidenceIds, setEvidenceIds] = useState(initialEvidenceIds);
  const [rationale, setRationale] = useState("");
  const [pending, setPending] = useState("");
  const [message, setMessage] = useState("");
  const completeness = useMemo(() => calculateCompleteness(definition, values), [definition, values]);
  const invalid = definition.sections.some((section) =>
    section.fields.some((field) => {
      const value = values[field.key];
      return (
        ["risk", "table", "evidence_reference"].includes(field.type) &&
        conditionMatches(field.condition, values) &&
        !!value &&
        !Array.isArray(value)
      );
    })
  );
  const dirty =
    JSON.stringify(values) !== JSON.stringify(initialValues) ||
    JSON.stringify(evidenceIds) !== JSON.stringify(initialEvidenceIds);
  const disabled = !canEdit || !writable || Boolean(pending);

  async function request(url: string, body: unknown, action: string) {
    setPending(action);
    setMessage("");
    try {
      const response = await fetch(url, {
        method: action === "save" ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) {
        setMessage(errorMessage(result));
        return false;
      }
      setMessage("Saved.");
      router.refresh();
      return true;
    } catch {
      setMessage("Could not confirm the update. Refresh before trying again.");
      return false;
    } finally {
      setPending("");
    }
  }

  async function save() {
    const patches = definition.sections
      .flatMap((section) => section.fields)
      .filter(
        (field) =>
          conditionMatches(field.condition, values) &&
          JSON.stringify(values[field.key]) !== JSON.stringify(initialValues[field.key])
      )
      .map((field) => ({ field: field.key, value: values[field.key] ?? "" }));
    if (rationale.trim().length < 3) {
      setMessage("Add a short reason for this revision.");
      return;
    }
    await request(
      `/api/compliance/packs/${packId}`,
      {
        baseRevision: revision,
        idempotencyKey: crypto.randomUUID(),
        patches,
        evidenceIds,
        rationale,
      },
      "save"
    );
  }

  async function markReviewed(sectionKey: string) {
    await request(
      `/api/compliance/packs/${packId}/reviews/${sectionKey}`,
      { revision },
      `review:${sectionKey}`
    );
  }

  async function rollback(target: number) {
    if (!window.confirm(`Create a new revision from revision ${target}?`)) return;
    await request(
      `/api/compliance/packs/${packId}/rollback`,
      { baseRevision: revision, revision: target, rationale: `Restored revision ${target}` },
      "rollback"
    );
  }

  async function upgrade(versionId: string) {
    if (
      !window.confirm(
        "Upgrade this pack to the selected framework version? Incompatible field values will be removed."
      )
    )
      return;
    await request(
      `/api/compliance/packs/${packId}/upgrade/${versionId}`,
      { baseRevision: revision, acknowledgeIncompatible: true },
      "upgrade"
    );
  }

  return (
    <div className="pack-editor">
      <div className="pack-toolbar">
        <div>
          <strong>{completeness.percentage}% complete</strong>
          <small>
            {completeness.complete} of {completeness.required} required fields
          </small>
        </div>
        <div className="progress" aria-label={`${completeness.percentage}% complete`}>
          <span style={{ width: `${completeness.percentage}%` }} />
        </div>
      </div>

      {!writable && (
        <div className="inline-notice warning">
          This organisation is read-only. Existing records and exports remain available.
        </div>
      )}
      {!canEdit && <div className="inline-notice">You have view-only access to this pack.</div>}

      {definition.sections.map((section) => {
        const review = reviews.find((item) => item.sectionKey === section.key);
        return (
          <section className="pack-section" key={section.key}>
            <div className="pack-section-head">
              <div>
                <h3>{section.title}</h3>
                <p>{section.guidance}</p>
              </div>
              <div className="review-actions">
                <span className={`badge ${review?.state === "overdue" ? "danger-badge" : ""}`}>
                  {displayState(review?.state ?? "never_reviewed")}
                </span>
                {canReview && writable && review?.state !== "reviewed" && (
                  <button
                    className="button"
                    type="button"
                    onClick={() => markReviewed(section.key)}
                    disabled={Boolean(pending) || dirty}
                    title={dirty ? "Save your changes before reviewing this revision." : undefined}
                  >
                    {pending === `review:${section.key}` ? "Reviewing…" : "Mark reviewed"}
                  </button>
                )}
              </div>
            </div>
            <div className="pack-fields">
              {section.fields
                .filter((field) => conditionMatches(field.condition, values))
                .map((field) => (
                  <label className="pack-field" key={field.key}>
                    <strong>
                      {field.label}
                      {field.required && <span aria-label="required"> *</span>}
                    </strong>
                    {field.guidance && <small id={`${field.key}-hint`}>{field.guidance}</small>}
                    {(field.type === "table" ||
                      field.type === "risk" ||
                      field.type === "evidence_reference") && <small>Enter a JSON array.</small>}
                    <FieldInput
                      field={field}
                      value={values[field.key]}
                      onChange={(value) => setValues((current) => ({ ...current, [field.key]: value }))}
                      disabled={disabled}
                    />
                  </label>
                ))}
            </div>
          </section>
        );
      })}

      <section className="pack-section">
        <div className="pack-section-head">
          <div>
            <h3>Supporting evidence</h3>
            <p>Link structured evidence events to this revision.</p>
          </div>
        </div>
        <div className="check-grid evidence-grid">
          {evidence.map((item) => (
            <label className="check-option" key={item.id}>
              <input
                type="checkbox"
                checked={evidenceIds.includes(item.id)}
                disabled={disabled}
                onChange={(event) =>
                  setEvidenceIds((current) =>
                    event.target.checked ? [...current, item.id] : current.filter((id) => id !== item.id)
                  )
                }
              />
              <span>
                <strong>{item.label}</strong>
                <small>{displayState(item.category)}</small>
              </span>
            </label>
          ))}
          {!evidence.length && <p className="muted">No evidence has been recorded for this project yet.</p>}
        </div>
      </section>

      {canEdit && (
        <section className="pack-save">
          <label>
            <strong>Reason for change</strong>
            <input
              className="field"
              value={rationale}
              onChange={(event) => setRationale(event.target.value)}
              maxLength={2000}
              disabled={disabled}
              placeholder="Describe what changed and why"
            />
          </label>
          <button
            className="button primary"
            type="button"
            onClick={save}
            disabled={disabled || invalid || !dirty}
          >
            {pending === "save" ? "Saving…" : "Save new revision"}
          </button>
          {message && (
            <p role="status" className="form-message">
              {message}
            </p>
          )}
        </section>
      )}

      {canEdit && revisions.length > 1 && (
        <details className="pack-history">
          <summary>Revision history</summary>
          {revisions.map((item) => (
            <div className="history-row" key={item.revision}>
              <div>
                <strong>Revision {item.revision}</strong>
                <small>
                  {item.rationale} · {new Date(item.createdAt).toLocaleString("en-GB", { timeZone: "UTC" })}{" "}
                  UTC
                </small>
              </div>
              {item.revision !== revision && (
                <button
                  className="button"
                  onClick={() => rollback(item.revision)}
                  disabled={!writable || Boolean(pending)}
                >
                  Restore
                </button>
              )}
            </div>
          ))}
        </details>
      )}

      {canEdit && upgrades.length > 0 && (
        <div className="upgrade-row">
          <div>
            <strong>Framework update available</strong>
            <small>
              Review the new version before applying it. The action creates a revision and preserves history.
            </small>
          </div>
          {upgrades.map((item) => (
            <button
              className="button"
              key={item.id}
              onClick={() => upgrade(item.id)}
              disabled={!writable || Boolean(pending)}
            >
              Upgrade to v{item.version}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
