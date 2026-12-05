/** Serialize a link without allowing its label or destination to inject Markdown. */
export function markdownLink(label: string, destination: string): string {
  const text = markdownLinkLabel(label);
  const url = destination
    .replace(/[\s<>\\|]/g, (character) => encodeURIComponent(character))
    .replace(/&/g, '&amp;');
  return `[${text}](<${url}>)`;
}

export function markdownLinkLabel(label: string): string {
  return label.replace(/[\r\n]+/g, ' ').replace(/[!"#$%&'()*+,./:;<=>?@[\]\\^_`{|}~-]/g, '\\$&');
}

export function parseWebLink(value: string): URL | null {
  if (!/^https?:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password
      ? url
      : null;
  } catch {
    return null;
  }
}
