import { createHash, randomUUID } from 'node:crypto';
import type { Interrupt, Message, ResumeEntry } from '@ag-ui/core';
import type {
  ExternalAgentAnswer,
  ExternalAgentConnection,
  ExternalAgentConnectionInput,
  ExternalAgentThreadStatus,
} from '../../shared/ag-ui.js';
import type { ChatThread, CodexEvent } from '../../shared/types.js';
import { getDb } from '../db/database.js';
import { normalizeExternalAgentEndpoint, streamExternalAgent } from './ag-ui-client.js';
import { decryptSecretStrict, encryptSecret } from './auth.service.js';
import {
  createChatThread,
  getChatThread,
  loadChatHistory,
  saveChatEntry,
} from './chat-persistence.service.js';
import { saveChatEvent } from './chat-evidence.service.js';
import { getPersonas } from './persona.service.js';
import { getWorkspace } from './workspace.service.js';

type AgentState = { messages: Message[]; state?: unknown; interrupts: Interrupt[] };
type ConnectionRow = ExternalAgentConnection & { token: Buffer | null };
const activeRuns = new Map<string, AbortController>();
const MAX_INPUT_BYTES = 512 * 1024;

export function listExternalAgentConnections(): ExternalAgentConnection[] {
  return getDb()
    .prepare('SELECT id, name, endpoint FROM ag_ui_connections ORDER BY name, id')
    .all() as ExternalAgentConnection[];
}

export function addExternalAgentConnection(
  input: ExternalAgentConnectionInput,
): ExternalAgentConnection {
  if (
    !input ||
    typeof input.name !== 'string' ||
    typeof input.endpoint !== 'string' ||
    input.name.length > 100 ||
    input.endpoint.length > 2_000 ||
    (input.token !== undefined &&
      (typeof input.token !== 'string' || !/^[!-~]{1,4096}$/.test(input.token)))
  ) {
    throw new Error('Invalid external agent connection.');
  }
  const name = input.name.trim();
  if (!name) throw new Error('Enter an agent name.');
  const endpoint = normalizeExternalAgentEndpoint(input.endpoint.trim());
  const id = randomUUID();
  getDb()
    .prepare('INSERT INTO ag_ui_connections (id, name, endpoint, token) VALUES (?, ?, ?, ?)')
    .run(id, name, endpoint, input.token ? encryptSecret(input.token) : null);
  return { id, name, endpoint };
}

export function createExternalAgentThread(
  workspaceId: string,
  personaId: string,
  connectionId: string,
): ChatThread {
  const { name } = requireConnection(connectionId);
  getWorkspace(workspaceId);
  if (!getPersonas().some(({ id }) => id === personaId))
    throw new Error('Select an available persona.');
  const db = getDb();
  return db.transaction(() => {
    const thread = createChatThread({ workspaceId, personaId, title: name });
    db.prepare('UPDATE chat_threads SET ag_ui_connection_id = ? WHERE id = ?').run(
      connectionId,
      thread.id,
    );
    return { ...thread, externalAgentConnectionId: connectionId };
  })();
}

export function externalAgentThreadStatus(threadId: string): ExternalAgentThreadStatus {
  const { interrupts } = readState(threadId);
  return {
    busy: activeRuns.has(threadId),
    interrupts: interrupts.map((interrupt) => {
      const approval = approvalPayloadType(interrupt);
      const responseSchema =
        !approval && interrupt.responseSchema !== undefined
          ? JSON.stringify(interrupt.responseSchema, null, 2).slice(0, 6_000)
          : undefined;
      return {
        id: interrupt.id,
        question: (interrupt.message || 'The external agent requested a response.').slice(0, 4_000),
        kind: approval ? 'approval' : 'input',
        expiresAt: interrupt.expiresAt,
        responseSchema,
      };
    }),
  };
}

export function stopExternalAgentRun(threadId: string): void {
  activeRuns.get(threadId)?.abort();
}

export function hasActiveExternalAgentRuns(): boolean {
  return activeRuns.size > 0;
}

export function stopExternalAgentRuns(): void {
  for (const run of activeRuns.values()) run.abort();
}

export async function runExternalAgentTurn(
  threadId: string,
  input: { message: string } | { answers: ExternalAgentAnswer[] },
  emit: (event: CodexEvent) => void,
): Promise<void> {
  const thread = getChatThread(threadId);
  if (!thread?.externalAgentConnectionId || !thread.workspaceId) {
    throw new Error('This thread is not connected to an external agent.');
  }
  if (activeRuns.has(threadId)) throw new Error('An external agent run is already active.');
  const connection = requireConnection(thread.externalAgentConnectionId);
  const token = decryptSecretStrict(connection.token);
  if (connection.token && !token)
    throw new Error('Unlock the external agent credential before sending.');
  if (!input || typeof input !== 'object')
    throw new Error('An external agent message or response is required.');
  const previous = readState(threadId);
  const messages = [...previous.messages];
  const resume = makeResume(previous.interrupts, input);
  const text = 'message' in input && typeof input.message === 'string' ? input.message.trim() : '';
  const timestamp = new Date().toISOString();
  const userMessage = text ? { id: randomUUID(), role: 'user' as const, content: text } : null;
  if (userMessage) messages.push(userMessage);
  if (
    (!userMessage && !resume) ||
    Buffer.byteLength(JSON.stringify({ messages, resume, state: previous.state })) > MAX_INPUT_BYTES
  ) {
    throw new Error(
      'Enter a message or start a new thread if this conversation exceeds the external agent input limit.',
    );
  }

  const runId = randomUUID();
  const partial = new Map<string, string>();
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(new Error('External agent timed out.')),
    180_000,
  );
  activeRuns.set(threadId, controller);
  const sendEvent = (event: CodexEvent) =>
    emit({
      ...event,
      appThreadId: threadId,
      externalAgent: true,
      agentLabel: connection.name,
      persistedBy: 'main',
    });
  const assertCurrent = () => {
    if (getChatThread(threadId)?.externalAgentConnectionId !== connection.id) {
      throw new Error('External agent thread is unavailable.');
    }
  };

  const recordOutcome = (
    outcome: NonNullable<CodexEvent['turnOutcome']>,
    errorMessage?: string,
  ) => {
    const event: CodexEvent = {
      type: 'turn_outcome',
      protocolTurnId: runId,
      turnOutcome: outcome,
      errorMessage,
    };
    if (getChatThread(threadId)?.externalAgentConnectionId === connection.id) {
      saveChatEvent(threadId, null, null, event, new Date().toISOString());
      sendEvent(event);
    }
  };

  try {
    if (userMessage) {
      getDb().transaction(() => {
        saveChatEntry(threadId, null, null, {
          ...userMessage,
          timestamp,
          personaId: thread.personaId,
        });
        writeState(threadId, { ...previous, messages });
      })();
    }
    sendEvent({ type: 'status', status: 'thinking' });
    const result = await streamExternalAgent({
      endpoint: normalizeExternalAgentEndpoint(connection.endpoint),
      token,
      threadId,
      runId,
      messages,
      state: previous.state,
      resume,
      controller,
      onStart: assertCurrent,
      onText: (id, delta) => {
        const itemId = localMessageId(threadId, id);
        partial.set(itemId, (partial.get(itemId) ?? '') + delta);
        sendEvent({ type: 'text', itemId, text: delta });
      },
    });
    assertCurrent();
    commitTurn(thread, previous.messages, result);
    if (result.outcome === 'cancelled')
      recordOutcome('interrupted', 'The external agent stopped the run.');
    else if (result.outcome === 'success') recordOutcome('completed');
    if (result.outcome === 'cancelled') {
      sendEvent({
        type: 'status',
        status: 'complete',
        errorMessage: 'The external agent stopped the run.',
      });
    } else {
      sendEvent({ type: 'status', status: 'complete' });
    }
  } catch {
    // Remote errors can echo request content or credentials. Keep provider bodies out of logs and UI.
    if (getChatThread(threadId)?.externalAgentConnectionId === connection.id) {
      const known = new Set(loadChatHistory(threadId).map(({ id }) => id));
      for (const [id, content] of partial) {
        if (known.has(id)) continue;
        saveChatEntry(threadId, null, null, {
          id,
          role: 'assistant',
          content,
          timestamp: new Date().toISOString(),
          personaId: thread.personaId,
        });
      }
    }
    const errorMessage = controller.signal.aborted
      ? 'The stream was closed. The external agent did not confirm its outcome.'
      : 'The external agent could not complete the run. Check the endpoint, credential, and agent logs.';
    recordOutcome(controller.signal.aborted ? 'interrupted' : 'failed', errorMessage);
    sendEvent({ type: 'status', status: 'error', errorMessage });
  } finally {
    clearTimeout(timeout);
    activeRuns.delete(threadId);
  }
}

function requireConnection(id: string): ConnectionRow {
  if (typeof id !== 'string') throw new Error('Select an external agent connection.');
  const row = getDb()
    .prepare('SELECT id, name, endpoint, token FROM ag_ui_connections WHERE id = ?')
    .get(id) as ConnectionRow | undefined;
  if (!row) throw new Error('External agent connection not found.');
  return row;
}

function readState(threadId: string): AgentState {
  const row = getDb()
    .prepare(
      'SELECT ag_ui_state_json FROM chat_threads WHERE id = ? AND ag_ui_connection_id IS NOT NULL',
    )
    .get(threadId) as { ag_ui_state_json: string | null } | undefined;
  if (!row) throw new Error('External agent thread not found.');
  return row.ag_ui_state_json
    ? (JSON.parse(row.ag_ui_state_json) as AgentState)
    : { messages: [], interrupts: [] };
}

function makeResume(
  interrupts: Interrupt[],
  input: { message: string } | { answers: ExternalAgentAnswer[] },
): ResumeEntry[] | undefined {
  if ('message' in input) {
    if (interrupts.length) throw new Error('Answer the pending requests before continuing.');
    return undefined;
  }
  if (
    !interrupts.length ||
    !Array.isArray(input.answers) ||
    input.answers.length !== interrupts.length
  ) {
    throw new Error('Answer every pending request.');
  }
  const answers = new Map(input.answers.map((item) => [item.id, item]));
  return interrupts.map((interrupt) => {
    const reply = answers.get(interrupt.id);
    if (!reply) throw new Error('The external agent request is no longer active.');
    if (reply.cancelled) return { interruptId: interrupt.id, status: 'cancelled' };
    if (interrupt.expiresAt && Date.parse(interrupt.expiresAt) <= Date.now()) {
      throw new Error('This external agent request expired. Dismiss the request to continue.');
    }
    const approval = approvalPayloadType(interrupt);
    let payload = reply.answer;
    if (approval) {
      if (typeof payload !== 'boolean') throw new Error('Choose whether to approve the request.');
      if (approval === 'object') payload = { approved: payload };
    } else if (
      interrupt.responseSchema?.type === 'object' &&
      (typeof payload !== 'object' || payload === null || Array.isArray(payload))
    ) {
      throw new Error('This request expects a JSON object.');
    }
    return { interruptId: interrupt.id, status: 'resolved', payload };
  });
}

function approvalPayloadType(interrupt: Interrupt): 'boolean' | 'object' | undefined {
  if (interrupt.reason !== 'confirmation' && interrupt.reason !== 'tool_call') return;
  const schema = interrupt.responseSchema;
  if (!schema) return interrupt.reason === 'tool_call' ? 'object' : 'boolean';
  if (schema.anyOf || schema.oneOf || schema.allOf || schema.not || schema.if) return;
  if (schema.type === 'boolean' && !schema.enum && schema.const === undefined) return 'boolean';
  const properties = schema.properties;
  const required: unknown = schema.required;
  if (
    schema.type === 'object' &&
    properties &&
    Object.keys(properties).length === 1 &&
    (required === undefined ||
      (Array.isArray(required) && required.every((name) => name === 'approved'))) &&
    properties.approved?.type === 'boolean' &&
    !properties.approved.enum &&
    properties.approved.const === undefined
  )
    return 'object';
}

function localMessageId(threadId: string, messageId: string): string {
  return `ag-ui:${createHash('sha256')
    .update(JSON.stringify([threadId, messageId]))
    .digest('hex')}`;
}

function commitTurn(thread: ChatThread, previous: Message[], result: AgentState): void {
  const db = getDb();
  const existing = new Map(loadChatHistory(thread.id).map((message) => [message.id, message]));
  const timestamp = new Date().toISOString();
  db.transaction(() => {
    const next = new Set(result.messages.map((message) => message.id));
    for (const message of previous) {
      if (message.role === 'assistant' && !next.has(message.id)) {
        db.prepare('DELETE FROM chat_messages WHERE thread_id = ? AND id = ?').run(
          thread.id,
          localMessageId(thread.id, message.id),
        );
      }
    }
    for (const message of result.messages) {
      if (message.role !== 'assistant') continue;
      const content = message.content;
      if (!content) continue;
      const id = localMessageId(thread.id, message.id);
      const stored = existing.get(id);
      if (stored?.content !== content) {
        saveChatEntry(thread.id, null, null, {
          id,
          role: 'assistant',
          content,
          timestamp: stored?.timestamp ?? timestamp,
          personaId: thread.personaId,
        });
      }
    }
    writeState(thread.id, result);
  })();
}

function writeState(threadId: string, { messages, state, interrupts }: AgentState): void {
  getDb()
    .prepare('UPDATE chat_threads SET ag_ui_state_json = ? WHERE id = ?')
    .run(JSON.stringify({ messages, state, interrupts }), threadId);
}
