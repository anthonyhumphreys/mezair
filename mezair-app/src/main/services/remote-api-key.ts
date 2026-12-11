/** Only a saved key is available for an explicit remote grant. */
export function usableOpenAiKey(value: string | undefined): value is string {
  return Boolean(value?.trim() && !isPlaceholderApiKey(value));
}

function isPlaceholderApiKey(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return (
    normalized === '••••••••' ||
    /^(your|replace|placeholder|example|changeme|change-me|todo|<|\[)/.test(normalized) ||
    normalized.includes('your_openai_api_key') ||
    normalized.includes('your_api_key') ||
    normalized.includes('example') ||
    /^sk(?:-proj)?[-_](?:your|example|placeholder)|^sk-\.{2,}/.test(normalized) ||
    normalized.includes('placeholder')
  );
}
