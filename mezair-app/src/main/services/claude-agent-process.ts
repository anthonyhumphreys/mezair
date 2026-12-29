import { EventEmitter } from 'node:events';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { PassThrough, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { readFile, stat } from 'node:fs/promises';
import type {
  CanUseTool,
  McpServerConfig,
  Query,
  SDKMessage,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk';
import type { AgentProcess } from './agent-process.js';
import { detectClaudeCli } from './claude-bridge.service.js';
import { resolveClaudeModel } from '../../shared/claude-models.js';
import { markdownLink, parseWebLink } from '../../shared/markdown-link.js';

type RpcMessage = {
  id?: string | number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
};

/**
 * Adapts the official SDK to Mezair's existing agent-client control stream.
 * Claude itself is not an ACP subprocess. Credentials stay in the local CLI;
 * session MCP credentials travel in the SDK's stdin initialization, never argv.
 */
export class ClaudeAgentProcess extends EventEmitter implements AgentProcess {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly stdin: Writable;
  // Available after SDK initialization so the session can verify group teardown.
  get pid(): number | undefined {
    return this.child?.pid;
  }
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  private child?: ChildProcess;
  private query?: Query;
  private sessionId = '';
  private promptId?: string | number;
  private promptUuid?: SDKUserMessage['uuid'];
  private cancellation?: Promise<unknown>;
  /** The last turn ended early, so its queued follow-up may still report a result. */
  private abandonedFollowUp = false;
  private readonly backgroundCommands = new Map<string, string>();
  private commandPhase: 'active' | 'notified' | 'waiting' | 'resuming' = 'active';
  private resultSequence = 0;
  private closed = false;
  private streamedText = false;
  private buffer = '';
  private queued: SDKUserMessage[] = [];
  private wake?: () => void;
  private replies = new Map<string | number, (result: Record<string, unknown>) => void>();
  private tools = new Map<string, { name: string; input: Record<string, unknown> }>();
  private snapshots = new Map<string, { path: string; text: string | null | undefined }>();
  /** Cumulative totals per model, as last reported by the SDK. */
  private readonly usage = new Map<
    string,
    { inputTokens: number; cachedInputTokens: number; outputTokens: number; cost: number }
  >();
  private cost = 0;
  private activeModel?: string;

  constructor(
    private readonly env: Record<string, string>,
    private readonly model: string,
    private readonly assertScope: () => void = () => undefined,
  ) {
    super();
    this.stdin = new Writable({
      write: (chunk, _encoding, done) => {
        this.buffer += chunk.toString();
        const lines = this.buffer.split('\n');
        this.buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const message = JSON.parse(line) as RpcMessage;
            // Requests may run concurrently: a prompt must not block its approval reply.
            void this.handle(message).catch((error: unknown) => this.fail(message.id, error));
          } catch (error) {
            this.fail(undefined, error);
          }
        }
        done();
      },
    });
  }

  private send(message: Record<string, unknown>): void {
    if (!this.closed) this.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  }

  private update(update: Record<string, unknown>): void {
    this.send({ method: 'session/update', params: { sessionId: this.sessionId, update } });
  }

  private fail(id: RpcMessage['id'], error: unknown): void {
    this.send({
      id,
      error: {
        code: -32000,
        message: error instanceof Error ? error.message : 'Claude Code request failed.',
      },
    });
  }

  private async handle(message: RpcMessage): Promise<void> {
    const { id, method, params = {} } = message;
    if (!method && id !== undefined) {
      this.replies.get(id)?.(message.result ?? {});
      return;
    }
    if (method === 'initialize') {
      // Defer so startSession can install its pending session-start state first.
      queueMicrotask(() =>
        this.send({
          id,
          result: {
            protocolVersion: 1,
            agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } },
          },
        }),
      );
    } else if (method === 'session/new' || method === 'session/load') {
      await this.start(params, method === 'session/load');
      this.send({ id, result: { sessionId: this.sessionId } });
    } else if (method === 'session/set_mode') {
      const modes = {
        agent: 'default',
        'accept-edits': 'acceptEdits',
        bypass: 'bypassPermissions',
        auto: 'auto',
        'dont-ask': 'dontAsk',
        plan: 'plan',
        ask: 'plan',
      } as const;
      const mode = modes[params.modeId as keyof typeof modes];
      if (!mode) throw new Error('Unsupported Claude permission mode.');
      await this.requireQuery().setPermissionMode(mode);
      this.send({ id, result: {} });
    } else if (method === 'session/set_config_option') {
      await this.requireQuery().setModel(resolveClaudeModel(String(params.value ?? 'auto')));
      this.send({ id, result: {} });
    } else if (method === 'session/prompt') {
      if (this.promptId !== undefined) throw new Error('Claude Code is already running a turn.');
      const prompt = Array.isArray(params.prompt) ? params.prompt : [];
      const content: SDKUserMessage['message']['content'] = [];
      for (const block of prompt) {
        if (!block || typeof block !== 'object') continue;
        const item = block as Record<string, unknown>;
        if (item.type === 'text' && typeof item.text === 'string')
          content.push({ type: 'text', text: item.text });
        else if (item.type === 'resource_link' && typeof item.uri === 'string')
          content.push({ type: 'text', text: `Attached file: ${fileURLToPath(item.uri)}` });
      }
      this.promptId = id;
      this.promptUuid = randomUUID();
      this.cancellation = undefined;
      this.resultSequence = 0;
      this.queued.push({
        type: 'user',
        uuid: this.promptUuid,
        session_id: this.sessionId,
        parent_tool_use_id: null,
        message: { role: 'user', content },
      });
      this.wake?.();
    } else if (method === 'session/cancel') {
      const pending = this.promptId;
      if (pending === undefined || this.cancellation) return;
      // interrupt() alone leaves idle Bash tasks running and the CLI can resume later.
      try {
        this.cancellation = Promise.all([
          this.stopBackgroundCommands(),
          this.requireQuery().interrupt(),
        ]);
        await this.cancellation;
      } catch (error) {
        // Do not leave an unconfirmed stop free to resume in a subsequent turn.
        if (pending === this.promptId) this.kill();
        throw error;
      }
      // An idle CLI has already sent its result and may never send another.
      if (pending === this.promptId && this.awaitingFollowUp()) {
        this.finishPrompt('cancelled');
      }
    } else {
      throw new Error(`Claude Code does not support ${method}.`);
    }
  }

  private requireQuery(): Query {
    if (!this.query) throw new Error('Claude Code session is not ready.');
    return this.query;
  }

  private stopBackgroundCommands(): Promise<void[]> {
    const query = this.requireQuery();
    return Promise.all(Array.from(this.backgroundCommands.keys(), (id) => query.stopTask(id)));
  }

  private awaitingFollowUp(): boolean {
    return this.commandPhase === 'waiting' || this.commandPhase === 'resuming';
  }

  private async *prompts(): AsyncGenerator<SDKUserMessage> {
    while (!this.closed) {
      const next = this.queued.shift();
      if (next) yield next;
      else
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
    }
  }

  private async start(params: Record<string, unknown>, resume: boolean): Promise<void> {
    if (this.query || this.closed) throw new Error('Claude Code session has already started.');
    const status = await detectClaudeCli(true);
    if (this.closed) throw new Error('Claude Code session was stopped.');
    if (!status.installed || !status.path)
      throw new Error('Install Claude Code to use this provider.');
    if (status.authenticated === false)
      throw new Error('Sign in to Claude Code in Settings or run claude auth login.');
    const { query } = await import('@anthropic-ai/claude-agent-sdk');
    if (this.closed) throw new Error('Claude Code session was stopped.');
    this.assertScope();
    const cwd = String(params.cwd);
    this.sessionId = resume ? String(params.sessionId) : randomUUID();
    const mcpServers: Record<string, McpServerConfig> = {};
    for (const entry of Array.isArray(params.mcpServers) ? params.mcpServers : []) {
      if (entry.type === 'http' && typeof entry.name === 'string') {
        mcpServers[entry.name] = {
          type: 'http',
          url: entry.url,
          headers: Object.fromEntries(
            entry.headers.map((header: { name: string; value: string }) => [
              header.name,
              header.value,
            ]),
          ),
        };
      }
    }
    const meta = params._meta as { systemPrompt?: string } | undefined;
    this.query = query({
      prompt: this.prompts(),
      options: {
        pathToClaudeCodeExecutable: status.path,
        cwd,
        env: this.env,
        model: resolveClaudeModel(this.model),
        ...(resume ? { resume: this.sessionId } : { sessionId: this.sessionId }),
        settingSources: ['user', 'project', 'local'],
        systemPrompt: { type: 'preset', preset: 'claude_code', append: meta?.systemPrompt },
        includePartialMessages: true,
        permissionMode: 'default',
        allowDangerouslySkipPermissions: true,
        mcpServers,
        canUseTool: this.canUseTool,
        hooks: {
          PreToolUse: [
            {
              hooks: [
                async (input) => {
                  if (
                    input.hook_event_name !== 'PreToolUse' ||
                    !['Edit', 'Write'].includes(input.tool_name)
                  )
                    return {};
                  const file = (input.tool_input as { file_path?: string }).file_path;
                  if (file)
                    this.snapshots.set(input.tool_use_id, {
                      path: file,
                      text: await readSmallTextFile(file),
                    });
                  return {};
                },
              ],
            },
          ],
          PostToolUse: [
            {
              hooks: [
                async (input) => {
                  if (input.hook_event_name !== 'PostToolUse') return {};
                  const before = this.snapshots.get(input.tool_use_id);
                  if (before) {
                    const after = await readSmallTextFile(before.path);
                    this.update({
                      sessionUpdate: 'tool_call_update',
                      toolCallId: input.tool_use_id,
                      content: [
                        {
                          type: 'diff',
                          path: before.path,
                          ...(before.text !== undefined && typeof after === 'string'
                            ? { oldText: before.text, newText: after }
                            : {}),
                        },
                      ],
                    });
                    this.snapshots.delete(input.tool_use_id);
                  }
                  return {};
                },
              ],
            },
          ],
        },
        spawnClaudeCodeProcess: (options) => {
          if (this.closed) throw new Error('Claude Code session was stopped.');
          this.assertScope();
          const child = spawn(options.command, options.args, {
            cwd: options.cwd,
            env: options.env,
            stdio: ['pipe', 'pipe', 'pipe'],
            detached: process.platform !== 'win32',
            signal: options.signal,
          });
          this.child = child;
          child.once('exit', (code, signal) => this.finish(code, signal));
          // SDK consumes stderr; never forward potentially sensitive provider diagnostics.
          return child;
        },
      },
    });
    void this.consume();
    await this.query.initializationResult();
  }

  private canUseTool: CanUseTool = async (name, input, options) => {
    if (options.signal.aborted || this.closed)
      return { behavior: 'deny', message: 'Request cancelled.' };
    const id = randomUUID();
    const result = await new Promise<Record<string, unknown>>((resolve) => {
      const abort = () => done({});
      const done = (value: Record<string, unknown>) => {
        this.replies.delete(id);
        options.signal.removeEventListener('abort', abort);
        resolve(value);
      };
      this.replies.set(id, done);
      options.signal.addEventListener('abort', abort, { once: true });
      if (name === 'AskUserQuestion' && Array.isArray(input.questions)) {
        this.send({
          id,
          method: 'item/tool/requestUserInput',
          params: {
            threadId: this.sessionId,
            questions: input.questions.map((question: Record<string, unknown>, index: number) => ({
              id: String(index),
              header: question.header ?? 'Question',
              question: question.question,
              options: question.options,
              allowMultiple: question.multiSelect === true,
              isOther: true,
            })),
          },
        });
        return;
      }
      this.send({
        id,
        method: 'session/request_permission',
        params: {
          sessionId: this.sessionId,
          toolCall: {
            toolCallId: options.toolUseID,
            title: name,
            kind: name === 'Bash' ? 'execute' : 'other',
            rawInput: input,
          },
          options: [
            { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
          ],
        },
      });
    });
    if (name === 'AskUserQuestion' && Array.isArray(input.questions) && result.answers) {
      const answers = result.answers as Record<string, { answers?: string[] }>;
      return {
        behavior: 'allow',
        updatedInput: {
          ...input,
          answers: Object.fromEntries(
            input.questions.map((question: Record<string, unknown>, index: number) => [
              String(question.question),
              answers[String(index)]?.answers?.join(', ') ?? '',
            ]),
          ),
        },
      };
    }
    const outcome = result.outcome as { outcome?: string; optionId?: string } | undefined;
    return outcome?.outcome === 'selected' && outcome.optionId === 'allow'
      ? { behavior: 'allow', updatedInput: input }
      : { behavior: 'deny', message: 'The user denied this tool request.' };
  };

  private async consume(): Promise<void> {
    try {
      for await (const message of this.requireQuery()) await this.observe(message);
      if (!this.closed) this.finish(0, null);
    } catch (error) {
      if (this.closed) return;
      if (this.promptId !== undefined) {
        this.fail(this.promptId, error);
        this.promptId = undefined;
      }
      this.emit('error', error instanceof Error ? error : new Error('Claude Code session failed.'));
      this.kill();
    }
  }

  private finishPrompt(stopReason: 'cancelled' | 'end_turn' | Error): void {
    const id = this.promptId;
    if (id === undefined) return;
    this.promptId = undefined;
    this.abandonedFollowUp = stopReason !== 'end_turn';
    this.backgroundCommands.clear();
    this.commandPhase = 'active';
    if (stopReason instanceof Error) this.fail(id, stopReason);
    else this.send({ id, result: { stopReason } });
  }

  private async observe(message: SDKMessage): Promise<void> {
    // Subagent content belongs to its tool, not the parent assistant message.
    if ('parent_tool_use_id' in message && message.parent_tool_use_id) return;
    if (message.type === 'system' && message.subtype === 'task_notification') {
      const toolCallId = this.backgroundCommands.get(message.task_id);
      if (!toolCallId) return;
      this.backgroundCommands.delete(message.task_id);
      if (this.cancellation && message.status === 'stopped') return;
      this.update({
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: message.status === 'completed' ? 'completed' : 'failed',
        rawOutput: message.summary,
      });
      const resumes = message.status !== 'stopped' && !message.skip_transcript && !message.ambient;
      if (resumes) {
        // Another command may stop before the queued response starts.
        this.commandPhase = this.awaitingFollowUp() ? 'resuming' : 'notified';
      } else if (
        !this.backgroundCommands.size &&
        this.commandPhase === 'waiting' &&
        !this.cancellation
      )
        this.finishPrompt(message.status === 'stopped' ? 'cancelled' : 'end_turn');
      return;
    }
    if (
      this.awaitingFollowUp() &&
      (message.type === 'assistant' ||
        message.type === 'stream_event' ||
        (message.type === 'system' && message.subtype === 'init'))
    )
      this.commandPhase = 'active';
    if (message.type === 'stream_event') {
      const { event } = message;
      if (event.type === 'message_start' || event.type === 'content_block_start') {
        this.streamedText = false;
      }
      if (event.type === 'content_block_delta') {
        const { delta } = event;
        if (delta.type === 'text_delta' || delta.type === 'thinking_delta') {
          if (delta.type === 'text_delta' && delta.text) this.streamedText = true;
          this.update({
            sessionUpdate:
              delta.type === 'text_delta' ? 'agent_message_chunk' : 'agent_thought_chunk',
            content: {
              type: 'text',
              text: delta.type === 'text_delta' ? delta.text : delta.thinking,
            },
          });
        }
      }
    } else if (message.type === 'assistant') {
      this.activeModel = message.message.model;
      for (const block of message.message.content) {
        if (block.type === 'text') {
          // The SDK sends completed blocks even when their text already streamed.
          // Use that snapshot for citations so streaming cannot emit them twice.
          const citations = (block.citations ?? []).flatMap((citation) => {
            if (citation.type !== 'web_search_result_location') return [];
            const url = parseWebLink(citation.url);
            return url ? [markdownLink(citation.title?.trim() || url.hostname, url.href)] : [];
          });
          const text =
            (this.streamedText ? '' : block.text) +
            (citations.length ? ` ${[...new Set(citations)].join(' ')} ` : '');
          if (text)
            this.update({
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text },
            });
        }
        if (block.type === 'tool_use') {
          const input = block.input as Record<string, unknown>;
          this.tools.set(block.id, { name: block.name, input });
          this.update({
            sessionUpdate: 'tool_call',
            toolCallId: block.id,
            title: block.name,
            kind: block.name === 'Bash' ? 'execute' : 'other',
            rawInput: input,
            status: 'in_progress',
          });
        }
      }
    } else if (message.type === 'user' && Array.isArray(message.message.content)) {
      for (const block of message.message.content) {
        if (block.type !== 'tool_result') continue;
        // A notification arriving mid-turn is consumed with the next tool result.
        // Otherwise it starts its own CLI turn after the current result.
        this.commandPhase = 'active';
        const tool = this.tools.get(block.tool_use_id);
        const result = message.tool_use_result as { backgroundTaskId?: unknown } | undefined;
        const taskId = result?.backgroundTaskId;
        if (
          this.promptId !== undefined &&
          tool?.name === 'Bash' &&
          !block.is_error &&
          typeof taskId === 'string' &&
          taskId
        ) {
          this.backgroundCommands.set(taskId, block.tool_use_id);
          this.tools.delete(block.tool_use_id);
          // The CLI can acknowledge a new task after cancellation has already started.
          if (this.cancellation) await this.requireQuery().stopTask(taskId);
          continue;
        }
        const content: Array<Record<string, unknown>> = [];
        if (
          tool &&
          !block.is_error &&
          ['Edit', 'Write', 'NotebookEdit'].includes(tool.name) &&
          typeof tool.input.file_path === 'string'
        ) {
          // A path is evidence of an edit; partial Edit strings are not whole-file patches.
          if (this.snapshots.has(block.tool_use_id))
            content.push({ type: 'diff', path: tool.input.file_path });
        }
        this.update({
          sessionUpdate: 'tool_call_update',
          toolCallId: block.tool_use_id,
          status: block.is_error ? 'failed' : 'completed',
          rawOutput:
            typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? ''),
          content,
        });
        this.tools.delete(block.tool_use_id);
        this.snapshots.delete(block.tool_use_id);
      }
    } else if (message.type === 'result') {
      if (this.promptId === undefined) return;
      // An interrupt can leave a background follow-up queued. Its late result must not
      // settle this prompt, unless Claude folded this prompt into that same turn.
      const stale =
        this.abandonedFollowUp &&
        message.origin?.kind === 'task-notification' &&
        message.user_message_uuid !== this.promptUuid &&
        !message.user_message_uuids?.includes(this.promptUuid ?? '');
      const id = this.promptId;
      const sequence = this.resultSequence++;
      // Failed startup/limit results may omit accounting; keep the last baseline.
      if (Object.keys(message.modelUsage ?? {}).length > 0) {
        const models = Object.entries(message.modelUsage ?? {});
        // Counters are cumulative for the whole query, so one that shrinks or disappears
        // means the CLI reset them all, for example after /clear.
        const reset = [...this.usage].some(([model, before]) => {
          const now = message.modelUsage?.[model];
          return (
            !now ||
            now.inputTokens + now.cacheReadInputTokens + now.cacheCreationInputTokens <
              before.inputTokens ||
            now.outputTokens < before.outputTokens
          );
        });
        if (reset) {
          this.usage.clear();
          this.cost = 0;
        }
        const costDelta = Math.max(0, (message.total_cost_usd ?? 0) - this.cost);
        // Subagents can use another model. The active model goes last because
        // consumers treat the latest usage event as the session's model.
        const isActive = (model: string) => model === this.activeModel;
        models.sort(([a], [b]) => Number(isActive(a)) - Number(isActive(b)));
        for (const [model, usage] of models) {
          const total = {
            inputTokens:
              usage.inputTokens + usage.cacheReadInputTokens + usage.cacheCreationInputTokens,
            cachedInputTokens: usage.cacheReadInputTokens,
            outputTokens: usage.outputTokens,
            cost: usage.costUSD ?? 0,
          };
          const base = this.usage.get(model) ?? {
            inputTokens: 0,
            cachedInputTokens: 0,
            outputTokens: 0,
            cost: 0,
          };
          this.usage.set(model, total);
          const tokens = {
            inputTokens: total.inputTokens - base.inputTokens,
            cachedInputTokens: total.cachedInputTokens - base.cachedInputTokens,
            outputTokens: total.outputTokens - base.outputTokens,
          };
          const only = models.length === 1;
          if (!only && tokens.inputTokens + tokens.outputTokens === 0) continue;
          this.update({
            sessionUpdate: 'usage_update',
            tokens,
            usageId: `${this.sessionId}:${id}:${sequence}${only ? '' : `:${model}`}`,
            model: only ? (this.activeModel ?? model) : model,
            costDelta: only ? costDelta : Math.max(0, total.cost - base.cost),
          });
        }
        this.cost = message.total_cost_usd ?? 0;
      }
      // Its tokens were still spent, so only the turn outcome is ignored.
      if (stale) return;
      this.abandonedFollowUp = false;
      if (this.cancellation) {
        // An interrupt result can arrive before the SDK confirms the task stops.
        await this.cancellation;
        if (this.promptId === id) this.finishPrompt('cancelled');
      } else if (message.is_error || message.subtype !== 'success') {
        if (this.backgroundCommands.size) await this.stopBackgroundCommands();
        this.finishPrompt(
          new Error('errors' in message ? message.errors.join('\n') : message.result),
        );
      } else if (this.backgroundCommands.size || this.commandPhase === 'notified') {
        // Streaming input lets the CLI resume itself. Keep the original RPC
        // open until that follow-up produces its own result.
        this.commandPhase = this.commandPhase === 'notified' ? 'resuming' : 'waiting';
      } else this.finishPrompt('end_turn');
    }
  }

  kill(signal: NodeJS.Signals | number = 'SIGTERM'): boolean {
    this.closed = true;
    this.wake?.();
    for (const reply of this.replies.values()) reply({});
    this.replies.clear();
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      this.finish(null, typeof signal === 'string' ? signal : 'SIGTERM');
      return true;
    }
    try {
      if (process.platform !== 'win32' && child.pid) {
        process.kill(-child.pid, signal);
        return true;
      }
      return child.kill(signal);
    } catch {
      return false;
    }
  }

  private finish(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exitCode !== null || this.signalCode !== null) return;
    this.closed = true;
    this.exitCode = code ?? (signal ? null : 0);
    this.signalCode = signal;
    this.wake?.();
    for (const reply of this.replies.values()) reply({});
    this.replies.clear();
    this.snapshots.clear();
    this.tools.clear();
    this.stdin.end();
    this.emit('exit', this.exitCode, signal);
  }
}

async function readSmallTextFile(file: string): Promise<string | null | undefined> {
  try {
    const info = await stat(file);
    if (!info.isFile() || info.size > 1_000_000) return undefined;
    const value = await readFile(file, 'utf8');
    return value.includes('\0') ? undefined : value;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : undefined;
  }
}
