type Sections = Record<string, unknown>;

function isSections(value: unknown): value is Sections {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Rebuild a complete overview from the one this phone holds and the host's changes. */
function patchSections(base: Sections, patch: Sections): Sections {
  const next = { ...base, ...(isSections(patch.set) ? patch.set : {}) };
  for (const [key, entries] of Object.entries(isSections(patch.items) ? patch.items : {})) {
    const before = base[key];
    if (!Array.isArray(before) || !Array.isArray(entries))
      throw new Error('Invalid Mesh snapshot revision.');
    next[key] = entries.map((entry: unknown) => {
      if (Array.isArray(entry) && entry.length === 1) return entry[0] as unknown;
      if (typeof entry !== 'number' || !(entry in before))
        throw new Error('Invalid Mesh snapshot revision.');
      return before[entry] as unknown;
    });
  }
  for (const key of Array.isArray(patch.drop) ? patch.drop : []) delete next[String(key)];
  return next;
}

// One in-memory entry per resource, scoped to a single companion connection.
// Capture the exact base before awaiting a reply, even when a selection changes.
export function createConditionalReads<Overview extends { generatedAt: string }, Message>() {
  let snapshot: { key: string | null; tag: string; value: Overview; raw: Sections } | undefined;
  let history: { key: string; tag: string; value: Message[] } | undefined;

  return {
    async overview(
      key: string | null,
      request: (params: ConditionalParams) => Promise<unknown>,
      normalize: (raw: unknown) => Overview,
    ): Promise<Overview> {
      const base = snapshot?.key === key ? snapshot : undefined;
      const response = await request({ conditional: 1, delta: 1, tag: base?.tag });
      if (!isSections(response) || typeof response.tag !== 'string') return normalize(response);
      const { tag, ...body } = response;
      if (body.unchanged === true) {
        if (!base || base.tag !== tag || typeof body.generatedAt !== 'string')
          throw new Error('Invalid Mesh snapshot revision.');
        snapshot = { ...base, value: { ...base.value, generatedAt: body.generatedAt } };
        return snapshot.value;
      }
      let raw = body;
      if ('base' in body) {
        if (!base || base.tag !== body.base) throw new Error('Invalid Mesh snapshot revision.');
        raw = { ...patchSections(base.raw, body), generatedAt: body.generatedAt };
      }
      const value = normalize(raw);
      snapshot = { key, tag, value, raw };
      return value;
    },
    async thread(
      key: string,
      request: (params: ConditionalParams) => Promise<unknown>,
      normalize: (raw: unknown) => Message[],
    ): Promise<Message[]> {
      const base = history?.key === key ? history : undefined;
      let tag = base?.tag;
      let count = base?.value.length;
      // Keep pages private until the final response. Flatten once, without
      // mutating an earlier read that may still be displayed.
      let parts = base ? [base.value] : [];
      const flatten = () => (parts.length === 1 ? parts[0] : ([] as Message[]).concat(...parts));
      for (let page = 0; page < 64; page++) {
        const raw = await request({
          conditional: 1,
          pages: 1,
          delta: 1,
          tag,
          count,
        });
        if (Array.isArray(raw)) return normalize(raw);
        if (raw && typeof raw === 'object' && 'tooLarge' in raw && raw.tooLarge === true)
          throw new Error('machine-history-too-large');
        if (
          !raw ||
          typeof raw !== 'object' ||
          !('tag' in raw) ||
          typeof raw.tag !== 'string' ||
          !('keep' in raw) ||
          typeof raw.keep !== 'number' ||
          !Number.isSafeInteger(raw.keep) ||
          raw.keep < 0 ||
          raw.keep > (count ?? 0) ||
          !('messages' in raw)
        )
          throw new Error('Invalid Mesh history revision.');
        const tail = normalize(raw.messages);
        // The host keeps everything before the first message that changed.
        if (raw.keep === 0) parts = [];
        else if (raw.keep !== count) parts = [flatten().slice(0, raw.keep)];
        if (tail.length || !parts.length) parts.push(tail);
        tag = raw.tag;
        count = raw.keep + tail.length;
        if ('more' in raw && raw.more === true) {
          if (!tail.length) throw new Error('Invalid Mesh history page.');
          continue;
        }
        const value = flatten();
        history = { key, tag, value };
        return value;
      }
      throw new Error('machine-history-too-large');
    },
  };
}

export interface ConditionalParams {
  conditional: 1;
  delta: 1;
  pages?: 1;
  tag?: string;
  count?: number;
}
