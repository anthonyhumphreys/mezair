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
      let base = history?.key === key ? history : undefined;
      for (let page = 0; page < 64; page++) {
        const raw = await request({
          conditional: 1,
          pages: 1,
          tag: base?.tag,
          count: base?.value.length,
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
          (raw.keep !== 0 && (!base || raw.keep !== base.value.length)) ||
          !('messages' in raw)
        )
          throw new Error('Invalid Mesh history revision.');
        const tail = normalize(raw.messages);
        const value: Message[] =
          base && raw.keep !== 0 ? (tail.length ? base.value.concat(tail) : base.value) : tail;
        base = { key, tag: raw.tag, value };
        if ('more' in raw && raw.more === true) {
          if (!tail.length) throw new Error('Invalid Mesh history page.');
          continue;
        }
        history = base;
        return value;
      }
      throw new Error('machine-history-too-large');
    },
  };
}
