/**
 * Return `previous` wherever `next` holds the same data, so a poll that brought
 * nothing new keeps every reference and React has nothing to render.
 */
export function shareStructure<T>(previous: unknown, next: T): T {
  if (Object.is(previous, next)) return next;
  if (Array.isArray(next)) {
    if (!Array.isArray(previous)) return next;
    const result = next.map((item, index) => shareStructure(previous[index], item));
    return (
      result.length === previous.length && result.every((item, index) => item === previous[index])
        ? previous
        : result
    ) as T;
  }
  if (!isPlainObject(next) || !isPlainObject(previous)) return next;
  const keys = Object.keys(next);
  let same = keys.length === Object.keys(previous).length;
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    result[key] = shareStructure(previous[key], next[key]);
    if (!(key in previous) || result[key] !== previous[key]) same = false;
  }
  return (same ? previous : result) as T;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
