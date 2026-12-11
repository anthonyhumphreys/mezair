/** Accept an Azure resource root, its legacy route, or the OpenAI v1 route.
 * A saved credential is scoped to the origin. Never forward URL credentials,
 * query strings or arbitrary paths to the worker or to the theme SDK. */
export function azureEndpoint(value: string) {
  const raw = value.trim();
  if (!/^https:\/\/[^/?#\\@\s]+(?:\/openai(?:\/v1)?)?\/?$/i.test(raw)) return null;
  try {
    const url = new URL(raw);
    const v1 = /^\/openai\/v1\/?$/i.test(url.pathname);
    return { origin: url.origin, baseUrl: url.origin + (v1 ? '/openai/v1' : '/openai'), v1 };
  } catch {
    return null;
  }
}

export function validAzureApiVersion(version: string): boolean {
  return /^\d{4}-\d{2}-\d{2}(?:-preview)?$/.test(version.trim());
}

export function azureGrantReady(settings: {
  foundryEndpoint: string;
  foundryDeploymentName: string;
  foundryApiKey?: string;
  foundryApiVersion: string;
}): boolean {
  const endpoint = azureEndpoint(settings.foundryEndpoint);
  const key = settings.foundryApiKey?.trim();
  return Boolean(
    endpoint &&
    (endpoint.v1 || validAzureApiVersion(settings.foundryApiVersion)) &&
    settings.foundryDeploymentName.trim() &&
    key &&
    key !== '••••••••',
  );
}
