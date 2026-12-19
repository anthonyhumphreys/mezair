const rawContext =
  /(?:full\s+(?:chat|conversation|transcript)|raw\s+(?:code|transcript)|<\/?.*(?:message|transcript)>)/i;

export function assertSafeAgentPayload(payload: unknown) {
  const serialised = JSON.stringify(payload);
  if (new TextEncoder().encode(serialised).byteLength > 64 * 1024) throw new Error("PAYLOAD_TOO_LARGE");
  if (rawContext.test(serialised)) throw new Error("RAW_CONTEXT_REJECTED");
}

export function validateOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return;

  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
  const requestUrl = new URL(request.url);
  const requestOrigin = forwardedHost
    ? `${forwardedProto ?? requestUrl.protocol.replace(":", "")}://${forwardedHost}`
    : requestUrl.origin;
  const allowedOrigins = new Set([requestOrigin]);

  if (process.env.NEXT_PUBLIC_APP_URL) {
    allowedOrigins.add(new URL(process.env.NEXT_PUBLIC_APP_URL).origin);
  }

  if (!allowedOrigins.has(origin)) throw new Error("INVALID_ORIGIN");
}
