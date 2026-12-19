export function appendComposerPrefill(current: string, incoming: string): string {
  return current.trim() ? `${current}\n\n${incoming}` : incoming;
}
