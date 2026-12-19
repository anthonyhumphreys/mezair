import { useState } from 'react';
import { Check, Download } from 'lucide-react';
import type {
  ComplianceField,
  CompliancePack,
  ComplianceProject,
} from '../../../shared/compliance-project';
import { Button } from '../ui';
import { InlineNotice } from '../layout/ViewScaffold';
import {
  caption,
  inputStyle,
  labelStyle,
  sectionStyle,
  showField,
  type ProjectProps,
} from './project-model';

interface FieldProps {
  field: ComplianceField;
  value: unknown;
  evidence: ComplianceProject['evidence'];
  change: (value: unknown) => void;
}

function FieldInput({ field, value, evidence, change }: FieldProps) {
  const text = value == null ? '' : String(value);
  if (
    field.type === 'boolean' ||
    field.type === 'single_select' ||
    field.type === 'control_status'
  ) {
    const boolean = field.type === 'boolean';
    return (
      <select
        aria-label={field.label}
        className={inputStyle}
        value={text}
        onChange={(event) => {
          const v = event.target.value;
          change(v && boolean ? v === 'true' : v);
        }}
      >
        <option value="">Unanswered</option>
        {boolean ? (
          <>
            <option value="true">Yes</option>
            <option value="false">No</option>
          </>
        ) : (
          (field.options ?? ['not_started', 'planned', 'implemented', 'verified']).map((option) => (
            <option key={option} value={option}>
              {option.replaceAll('_', ' ')}
            </option>
          ))
        )}
      </select>
    );
  }
  if (field.type === 'multi_select' || field.type === 'evidence_reference') {
    const selected = Array.isArray(value) ? value : [];
    const options =
      field.type === 'multi_select'
        ? field.options?.map((item) => [item, item])
        : evidence.map((row) => [row.id, row.sourceLabel]);
    return (
      <div className="flex flex-wrap gap-2">
        {options?.map(([id, label]) => (
          <label
            key={id}
            className="flex items-center gap-2 rounded-lg border border-border p-2 text-xs font-normal"
          >
            <input
              type="checkbox"
              checked={selected.includes(id)}
              onChange={(event) =>
                change(
                  event.target.checked ? [...selected, id] : selected.filter((row) => row !== id),
                )
              }
            />
            {label}
          </label>
        ))}
      </div>
    );
  }
  if (field.type === 'table' || field.type === 'risk') {
    const rows = (Array.isArray(value) ? value : []) as Array<Record<string, unknown>>;
    const keys = [...new Set(rows.flatMap((row) => Object.keys(row)))];
    if (!keys.length)
      keys.push(
        ...(field.type === 'risk'
          ? ['risk', 'mitigation', 'owner', 'residual_rating']
          : ['item', 'description']),
      );
    return (
      <div className="grid gap-2">
        {rows.map((row, index) => (
          <div key={index} className="flex flex-wrap items-end gap-2">
            {keys.map((key) => (
              <label key={key} className="min-w-32 flex-1 text-xs capitalize">
                {key.replaceAll('_', ' ')}
                <input
                  className={inputStyle}
                  value={String(row[key] ?? '')}
                  onChange={(e) =>
                    change(
                      rows.map((item, i) =>
                        i === index ? { ...item, [key]: e.target.value } : item,
                      ),
                    )
                  }
                />
              </label>
            ))}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => change(rows.filter((_, i) => i !== index))}
            >
              Remove
            </Button>
          </div>
        ))}
        <Button
          size="sm"
          variant="secondary"
          className="justify-self-start"
          onClick={() => change([...rows, Object.fromEntries(keys.map((key) => [key, '']))])}
        >
          Add row
        </Button>
      </div>
    );
  }
  if (field.type === 'rich_text')
    return (
      <textarea
        rows={3}
        className={inputStyle}
        aria-label={field.label}
        value={text}
        onChange={(e) => change(e.target.value)}
      />
    );
  return (
    <input
      className={inputStyle}
      aria-label={field.label}
      type={['date', 'url', 'number'].includes(field.type) ? field.type : 'text'}
      value={text}
      onChange={(e) =>
        change(field.type === 'number' && e.target.value ? Number(e.target.value) : e.target.value)
      }
    />
  );
}

function PackForm({
  pack,
  project,
  busy,
  run,
  perform,
  workspaceId,
}: ProjectProps & { pack: CompliancePack }) {
  const [edits, setEdits] = useState<Record<string, unknown>>({});
  const [links, setLinks] = useState(pack.evidenceIds);
  const [reason, setReason] = useState('');
  const [idempotencyKey, setKey] = useState(() => crypto.randomUUID());
  const values = { ...pack.values, ...edits };
  const dirty =
    Object.keys(edits).length > 0 || JSON.stringify(links) !== JSON.stringify(pack.evidenceIds);
  const revision = { projectId: project.id, packId: pack.packId, revision: pack.revision };
  return (
    <div className="min-w-0 flex-1">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">{pack.name}</h2>
          <p className={caption}>
            Framework v{pack.version} · Revision {pack.revision} · {pack.completeness.complete} of{' '}
            {pack.completeness.required} requirements answered
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          disabled={busy || dirty}
          onClick={() =>
            void run(
              async () => {
                await window.mezair.compliance.export(
                  workspaceId,
                  project.id,
                  pack.packId,
                  pack.revision,
                );
              },
              undefined,
              false,
            )
          }
        >
          <Download size={14} />
          Export PDF
        </Button>
      </div>
      {pack.unresolvedHighRisk && (
        <InlineNotice tone="warning" className="mb-3">
          High residual risk needs a decision.
        </InlineNotice>
      )}
      {pack.unsupportedClaims && (
        <InlineNotice tone="warning" className="mb-3">
          This revision has no linked evidence.
        </InlineNotice>
      )}
      <form
        className="grid min-w-0 gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (!dirty || reason.trim().length < 3 || project.readOnly) return;
          const patches = Object.entries(edits).map(([field, value]) => ({ field, value }));
          void perform(
            {
              action: 'patch',
              projectId: project.id,
              packId: pack.packId,
              baseRevision: pack.revision,
              patches,
              rationale: reason.trim(),
              idempotencyKey,
              evidenceIds: links,
            },
            'Saved a new revision.',
          );
        }}
      >
        {pack.sections.map((section) => {
          const review = pack.reviews.find((item) => item.section === section.key)?.state;
          return (
            <section className={sectionStyle} key={section.key}>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold">{section.title}</h3>
                  <p className={caption}>{section.guidance}</p>
                </div>
                <div className="flex items-center gap-2">
                  <span className={caption}>{review?.replaceAll('_', ' ')}</span>
                  {project.canReview && review !== 'reviewed' && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy || dirty}
                      onClick={() =>
                        void perform(
                          { action: 'review', ...revision, sectionKey: section.key },
                          'Section reviewed.',
                        )
                      }
                    >
                      <Check size={13} /> Mark reviewed
                    </Button>
                  )}
                </div>
              </div>
              <fieldset className="mt-4 grid min-w-0 gap-4" disabled={busy || project.readOnly}>
                {section.fields
                  .filter((field) => showField(field, values))
                  .map((field) => (
                    <div className={labelStyle} key={field.key}>
                      <div>
                        {field.label} {field.required && <span className={caption}>Required</span>}
                      </div>
                      <FieldInput
                        field={field}
                        value={values[field.key]}
                        evidence={project.evidence}
                        change={(value) => {
                          setEdits((prev) => ({ ...prev, [field.key]: value }));
                          setKey(crypto.randomUUID());
                        }}
                      />
                      {field.guidance && (
                        <p className={caption + ' font-normal'}>{field.guidance}</p>
                      )}
                    </div>
                  ))}
              </fieldset>
            </section>
          );
        })}
        <section className={sectionStyle}>
          <h3 className="mb-2 text-sm font-semibold">Evidence for this revision</h3>
          {!project.evidence.length && (
            <p className={caption}>Record a decision or promote a finding to link it here.</p>
          )}
          {project.evidence.map((row) => (
            <label key={row.id} className="flex items-center gap-2 py-1 text-sm">
              <input
                type="checkbox"
                disabled={busy || project.readOnly}
                checked={links.includes(row.id)}
                onChange={(e) => {
                  setLinks(
                    e.target.checked ? [...links, row.id] : links.filter((id) => id !== row.id),
                  );
                  setKey(crypto.randomUUID());
                }}
              />
              {row.sourceLabel}
              <span className={caption}>{row.category}</span>
            </label>
          ))}
        </section>
        {!project.readOnly && (
          <div className="flex flex-wrap items-end gap-3">
            <label className={labelStyle + ' min-w-52 flex-1'}>
              Reason for this revision
              <input
                className={inputStyle}
                placeholder="What changed and why?"
                value={reason}
                maxLength={2000}
                onChange={(e) => {
                  setReason(e.target.value);
                  setKey(crypto.randomUUID());
                }}
              />
            </label>
            <Button type="submit" disabled={!dirty || busy || reason.trim().length < 3}>
              Save revision
            </Button>
          </div>
        )}
      </form>
    </div>
  );
}

export function CompliancePackEditor(props: ProjectProps) {
  const { project } = props;
  const [index, setIndex] = useState(0);
  return (
    <div className="flex flex-col gap-5 lg:flex-row">
      <nav
        aria-label="Framework packs"
        className="flex shrink-0 flex-wrap content-start gap-2 lg:w-56 lg:flex-col"
      >
        {project.packs.map((pack, i) => (
          <button
            key={pack.packId}
            aria-current={index === i ? 'page' : undefined}
            onClick={() => setIndex(i)}
            className={
              'min-w-40 flex-1 rounded-xl border p-3 text-left lg:w-full lg:flex-none ' +
              (index === i ? 'border-accent/60 bg-accent/5' : 'border-border hover:bg-bg-secondary')
            }
          >
            <span className="text-sm font-medium">{pack.name}</span>
            <span className="my-2 block h-1 overflow-hidden rounded-full bg-bg-tertiary">
              <span
                className="block h-full rounded-full bg-accent"
                style={{ width: pack.completeness.percentage + '%' }}
              />
            </span>
            <span className={caption}>
              {pack.completeness.percentage}% complete · {pack.missingRequirements.length} missing
            </span>
          </button>
        ))}
      </nav>
      {project.packs.map((pack, i) => (
        <div
          key={pack.packId + ':' + pack.revision}
          hidden={i !== index}
          className="min-w-0 flex-1"
        >
          <PackForm {...props} pack={pack} />
        </div>
      ))}
    </div>
  );
}
