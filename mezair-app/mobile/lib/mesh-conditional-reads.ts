// One in-memory entry per resource, scoped to a single companion connection.
// Capture the exact base before awaiting a reply, even when a selection changes.
export function createConditionalReads<Overview extends { generatedAt: string }, Message>() {
  let snapshot: { key: string | null; tag: string; value: Overview } | undefined;
  let history: { key: string; tag: string; value: Message[] } | undefined;

  return {
    async overview(
      key: string | null,
      request: (params: object) => Promise<unknown>,
      normalize: (raw: unknown) => Overview,
    ): Promise<Overview> {
      const base = snapshot?.key === key ? snapshot : undefined;
      const raw = await request({ conditional: 1, tag: base?.tag });
      if (!raw || typeof raw !== 'object' || !('tag' in raw) || typeof raw.tag !== 'string')
        return normalize(raw);
      let value: Overview;
      if ('unchanged' in raw && raw.unchanged === true) {
        if (
          !base ||
          base.tag !== raw.tag ||
          !('generatedAt' in raw) ||
          typeof raw.generatedAt !== 'string'
        )
          throw new Error('Invalid Mesh snapshot revision.');
        value = { ...base.value, generatedAt: raw.generatedAt };
      } else {
        value = normalize(raw);
      }
      snapshot = { key, tag: raw.tag, value };
      return value;
    },
    async thread(
      key: string,
      request: (params: object) => Promise<unknown>,
      normalize: (raw: unknown) => Message[],
    ): Promise<Message[]> {
      const base = history?.key === key ? history : undefined;
      let tag = base?.tag;
      let count = base?.value.length;
      // Keep pages private until the final response. Flatten once, without
      // mutating an earlier read that may still be displayed.
      const parts = base ? [base.value] : [];
      for (let page = 0; page < 64; page++) {
        const raw = await request({
          conditional: 1,
          pages: 1,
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
          (raw.keep !== 0 && (count === undefined || raw.keep !== count)) ||
          !('messages' in raw)
        )
          throw new Error('Invalid Mesh history revision.');
        const tail = normalize(raw.messages);
        if (raw.keep === 0) parts.length = 0;
        if (tail.length || !parts.length) parts.push(tail);
        tag = raw.tag;
        count = raw.keep + tail.length;
        if ('more' in raw && raw.more === true) {
          if (!tail.length) throw new Error('Invalid Mesh history page.');
          continue;
        }
        const value = parts.length === 1 ? parts[0] : parts[0].concat(...parts.slice(1));
        history = { key, tag, value };
        return value;
      }
      throw new Error('machine-history-too-large');
    },
  };
}
