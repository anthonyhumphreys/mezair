/** Transient only. No event bus, database, replay queue or telemetry. */
export type CloudInput =
  | { kind: 'consent'; approved: boolean }
  | { kind: 'input'; data: string }
  | { kind: 'resize'; cols: number; rows: number };
export type CloudOutput =
  | { kind: 'device'; verificationUrl: string; userCode: string }
  | { kind: 'output'; data: string }
  | { kind: 'progress'; text: string }
  | { kind: 'connected' | 'disconnected' | 'complete' };

/** Apply the same navigation policy to text and OSC 8 hyperlinks from the PTY. */
export function claudeTerminalLink(link: string): string | null {
  try {
    const url = new URL(link);
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      /(^|\.)(claude\.ai|claude\.com|anthropic\.com)$/.test(url.hostname)
    )
      return url.href;
  } catch {
    /* no navigation */
  }
  return null;
}

export function isCloudInput(value: unknown): value is CloudInput {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  if (v.kind === 'consent') return typeof v.approved === 'boolean';
  if (v.kind === 'input') return typeof v.data === 'string' && v.data.length <= 4096;
  if (v.kind === 'resize')
    return (
      typeof v.cols === 'number' &&
      typeof v.rows === 'number' &&
      Number.isInteger(v.cols) &&
      Number.isInteger(v.rows) &&
      v.cols >= 10 &&
      v.cols <= 400 &&
      v.rows >= 3 &&
      v.rows <= 160
    );
  return false;
}

export function isCloudOutput(value: unknown): value is CloudOutput {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  if (v.kind === 'progress') return typeof v.text === 'string' && v.text.length <= 4096;
  if (v.kind === 'output') return typeof v.data === 'string' && v.data.length <= 8192;
  if (v.kind === 'device')
    return (
      v.verificationUrl === 'https://auth.openai.com/codex/device' &&
      typeof v.userCode === 'string' &&
      /^[a-z0-9-]{4,32}$/i.test(v.userCode)
    );
  return v.kind === 'connected' || v.kind === 'complete' || v.kind === 'disconnected';
}
