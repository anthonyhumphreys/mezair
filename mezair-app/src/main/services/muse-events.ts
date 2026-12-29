import type { FoldedItem, MuseClient, Session, SessionEvent } from '@muse-code/sdk';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MuseError, museResponse } from './muse-bridge.service.js';

type Json = Record<string, unknown>;
export function record(value: unknown): Json {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {};
}

export function museInput(raw?: string): Json {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return record(parsed);
  } catch {
    /* An unstructured input must still be visible on the approval card. */
  }
  return { input: raw };
}

export function musePrompt(prompt: unknown): Parameters<Session['sendUserTurn']>[0]['input'] {
  if (!Array.isArray(prompt) || !prompt.length)
    throw new MuseError('The Muse Code prompt is empty.');
  return prompt.map((block) => {
    const item = record(block);
    if (item.type === 'text' && typeof item.text === 'string')
      return { type: 'text', text: item.text };
    if (item.type === 'resource_link' && typeof item.uri === 'string') {
      // Keep access to referenced files under the CLI's sandbox and human approval rules.
      return { type: 'text', text: 'Attached file: ' + fileURLToPath(item.uri) };
    }
    throw new MuseError('Muse Code cannot read this attachment.');
  });
}

const PATCH_LIMIT = 192 * 1024;
function patchBlocks(content: string, cwd: string): Json[] {
  const { files } = record(JSON.parse(content));
  if (!Array.isArray(files)) return [];
  return files.flatMap((file: unknown) => {
    const { path, hunks } = record(file);
    if (typeof path !== 'string' || /[\r\n\0]/.test(path) || !Array.isArray(hunks)) return [];
    const local = relative(cwd, resolve(cwd, path));
    if (!local || local === '..' || local.startsWith('..' + sep) || isAbsolute(local)) return [];
    const name = local.split(sep).join('/');
    const lines = ['--- a/' + name, '+++ b/' + name];
    for (const hunk of hunks) {
      const { oldStart, oldLines, newStart, newLines, lines: changes } = record(hunk);
      if (
        ![oldStart, oldLines, newStart, newLines].every(Number.isSafeInteger) ||
        !Array.isArray(changes) ||
        !changes.every((line) => typeof line === 'string')
      )
        return [];
      lines.push(`@@ -${oldStart},${oldLines} +${newStart},${newLines} @@`, ...changes);
    }
    return [{ type: 'diff', path: resolve(cwd, path), unifiedDiff: lines.join('\n') }];
  });
}

/** Fetch only the host's bounded, successful patch receipt. Never read an agent-supplied path. */
async function musePatch(
  client: MuseClient,
  sessionId: string,
  item: FoldedItem,
  cwd: string,
): Promise<Json[]> {
  const ref = item.patchRef;
  if (!ref || ref.kind !== 'tool_patch' || ref.byteLen > PATCH_LIMIT) return [];
  try {
    const data = await museResponse(
      client.request('item/readOutput', {
        sessionId,
        itemId: item.itemId,
        outputRef: ref.id,
        lengthBytes: PATCH_LIMIT,
      }),
      3000,
    );
    return data.eof && data.encoding === 'utf8' ? patchBlocks(data.content, cwd) : [];
  } catch {
    // A pruned receipt must not turn a completed edit into a failed turn.
    return [];
  }
}

/** One instance per turn. An argument delta must never become assistant text. */
export class MuseTurnEvents {
  private readonly messages = new Map<string, { kind: string; length: number }>();
  private readonly usageIds = new Set<string>();
  constructor(
    private readonly client: MuseClient,
    private readonly sessionId: string,
    private readonly cwd: string,
    private readonly update: (value: Json) => void,
  ) {}

  private text(kind: string, text: string) {
    if (text)
      this.update({
        sessionUpdate: kind === 'agentMessage' ? 'agent_message_chunk' : 'agent_thought_chunk',
        content: { type: 'text', text },
      });
  }

  async consume({ frame, item }: SessionEvent): Promise<void> {
    const p = record(frame.params);
    if (p.sessionId !== this.sessionId) return;
    switch (frame.method) {
      case 'item/delta': {
        const entry = typeof p.itemId === 'string' && this.messages.get(p.itemId);
        if (entry && (p.field === 'text' || p.field === undefined) && typeof p.delta === 'string') {
          this.text(entry.kind, p.delta);
          entry.length += p.delta.length;
        }
        return;
      }
      case 'item/started':
      case 'item/updated':
      case 'item/completed': {
        if (!item) return;
        const done = frame.method === 'item/completed';
        if (item.kind === 'agentMessage' || item.kind === 'reasoning') {
          if (frame.method === 'item/started')
            this.messages.set(item.itemId, { kind: String(item.kind), length: 0 });
          if (done) {
            const length = this.messages.get(item.itemId)?.length ?? 0;
            const text = item.text ?? item.summary?.join('\n') ?? '';
            this.text(String(item.kind), text.slice(length));
            this.messages.delete(item.itemId);
          }
          return;
        }
        if (item.kind !== 'toolCall' && item.kind !== 'webSearch' && item.kind !== 'subagent')
          return;
        const completed = item.status === 'completed';
        const status = completed
          ? 'completed'
          : item.status === 'inProgress'
            ? 'in_progress'
            : 'failed';
        const title =
          item.tool ?? item.label ?? (item.kind === 'subagent' ? 'Subagent' : 'Web search');
        const kind = title === 'bash' || title === 'muse.bash' ? 'execute' : 'other';
        this.update({
          sessionUpdate: frame.method === 'item/started' ? 'tool_call' : 'tool_call_update',
          toolCallId: item.itemId,
          title,
          kind,
          status,
          rawInput: museInput(item.args),
          rawOutput: item.visibleOutput ?? item.failureReason,
          ...(done && completed && item.patchRef
            ? { content: await musePatch(this.client, this.sessionId, item, this.cwd) }
            : {}),
        });
        return;
      }
      case 'session/tokenUsage': {
        if (typeof p.viewCursor !== 'string' || this.usageIds.has(p.viewCursor)) return;
        this.usageIds.add(p.viewCursor);
        const usage = record(p.usage);
        this.update({
          sessionUpdate: 'usage_update',
          usageId: p.viewCursor,
          model: p.modelId,
          tokens: {
            inputTokens: p.promptTokens ?? usage.inputTokens,
            outputTokens: usage.outputTokens,
            cachedInputTokens: usage.cachedTokens ?? usage.cacheReadTokens,
            reasoningOutputTokens: usage.reasoningTokens,
          },
        });
        return;
      }
      case 'session/contextUsage':
        this.update({ sessionUpdate: 'usage_update', used: p.usedTokens, size: p.windowTokens });
    }
  }
}
