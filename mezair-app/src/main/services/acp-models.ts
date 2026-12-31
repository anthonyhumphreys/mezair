/** Raised only before writing session/prompt. Safe for a deliberate model change on retry. */
export class AntigravityModelError extends Error {}

export interface AcpSessionCatalog {
  models: Array<{ id: string; label: string }>;
  defaultModel?: string;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(record) : [];
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

/** Prefer concrete IDs (including thinking variants) over a second list of model families. */
export function readAcpSessionCatalog(result: unknown): AcpSessionCatalog {
  if (!record(result)) return { models: [] };
  const models = new Map<string, string>();
  function add(value: unknown, name: unknown) {
    const id = text(value);
    if (id && !models.has(id)) models.set(id, text(name) ?? id);
  }

  let defaultModel: string | undefined;
  const legacy = record(result._meta) ? result._meta.modelState : undefined;
  for (const catalog of [result.models, legacy]) {
    if (!record(catalog)) continue;
    defaultModel ??= text(catalog.currentModelId);
    for (const model of records(catalog.availableModels)) add(model.modelId, model.name);
    if (models.size) break;
  }
  const option = records(result.configOptions).find(
    (entry) => entry.id === 'model' || entry.category === 'model',
  );
  if (option) {
    defaultModel ??= text(option.currentValue);
    if (!models.size) {
      for (const entry of records(option.options)) {
        // Select options can be flat or grouped by provider.
        if (Array.isArray(entry.options)) {
          for (const child of records(entry.options)) add(child.value, child.name);
        } else add(entry.value, entry.name);
      }
    }
  }
  return { models: Array.from(models, ([id, label]) => ({ id, label })), defaultModel };
}

/** ACP transports may interleave log lines and notifications with catalog replies. */
export function parseAcpSessionCatalog(output: string): AcpSessionCatalog {
  const models = new Map<string, string>();
  let defaultModel: string | undefined;
  for (const line of output.split(/\r?\n/)) {
    try {
      const message: unknown = JSON.parse(line);
      if (!record(message) || message.method || message.error) continue;
      const catalog = readAcpSessionCatalog(message.result);
      defaultModel ??= catalog.defaultModel;
      for (const { id, label } of catalog.models) if (!models.has(id)) models.set(id, label);
    } catch {
      // Ignore diagnostics and incomplete lines.
    }
  }
  return { models: Array.from(models, ([id, label]) => ({ id, label })), defaultModel };
}

/** AGY accepts a full variant ID and confirms the family and thinking level separately. */
export function confirmsAgyModel(result: unknown, expected: string): boolean {
  if (!record(result)) return false;
  const current = new Map<string, string>();
  for (const { id, currentValue } of records(result.configOptions)) {
    if (id !== 'model' && id !== 'thought_level' && id !== 'mode') continue;
    if (current.has(id) || typeof currentValue !== 'string' || !currentValue) return false;
    current.set(id, currentValue);
  }
  if (current.has('mode') && current.get('mode') !== 'default') return false;
  const model = current.get('model');
  const level = current.get('thought_level');
  if (!model) return false;
  if (!level) return model === expected;
  // A full model ID must not mask a conflicting, separately reported thinking level.
  return model === expected ? model.endsWith('-' + level) : model + '-' + level === expected;
}
