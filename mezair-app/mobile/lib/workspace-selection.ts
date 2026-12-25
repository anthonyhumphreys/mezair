/**
 * Whether choosing a workspace needs a request. The one on screen still does while the phone is
 * loading another. `selectedId` is null while the phone follows the Mac.
 */
export function needsWorkspaceSelection(
  id: string,
  loadedId: string | undefined,
  selectedId: string | null,
): boolean {
  return id !== loadedId || (selectedId !== null && id !== selectedId);
}
