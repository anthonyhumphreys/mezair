import type { ProviderCloudSession, ProviderRunStatus } from '../../../shared/provider-cloud.js';
import { record, validSession } from './validation.js';

type Message = Record<string, unknown>;

interface DevinTransport {
  send: (message: Message) => void;
  events: AsyncIterable<Message>;
  signal: AbortSignal;
  progress: (sessionId: string, text?: string) => void;
}

export interface ProviderOutcome {
  status: Exclude<ProviderRunStatus, 'starting' | 'running' | 'stopping'>;
  detail?: string;
}

export const disconnected: ProviderOutcome = {
  status: 'unknown',
  detail:
    'Connection lost. Check the provider before sending again. The task may still be running.',
};

/** Unidirectional ACP. No local tools, terminal, filesystem, MCP or implicit permissions.
 * Only read updates for the submitted turn. session/load may replay private history. */
export async function devinCloud(
  transport: DevinTransport,
  request:
    | { kind: 'list'; receive: (sessions: ProviderCloudSession[]) => void }
    | { kind: 'turn'; sessionId?: string; prompt: string },
): Promise<ProviderOutcome> {
  const { send, signal, events, progress } = transport;
  let sessionId = request.kind === 'turn' ? request.sessionId : undefined;
  let pending = 1;
  const rpc = (method: string, params: Message) =>
    send({ jsonrpc: '2.0', id: pending, method, params });
  const cancel = () => {
    if (pending === 3 && sessionId)
      send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } });
  };
  const failed = (detail: string): ProviderOutcome => ({ status: 'failed', detail });
  const cancelled: ProviderOutcome = { status: 'cancelled' };
  if (signal.aborted) return cancelled;
  signal.addEventListener('abort', cancel);
  try {
    rpc('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'mezair', version: '1' },
    });
    for await (const event of events) {
      if (event.jsonrpc !== '2.0') continue;
      if (typeof event.method === 'string') {
        if (typeof event.id === 'string' || typeof event.id === 'number') {
          const reply =
            event.method === 'session/request_permission'
              ? { result: { outcome: { outcome: 'cancelled' } } }
              : { error: { code: -32601, message: 'Client method unavailable' } };
          send({ jsonrpc: '2.0', id: event.id, ...reply });
          continue;
        }
        if (
          pending === 3 &&
          event.method === 'session/update' &&
          sessionId &&
          record(event.params) &&
          event.params.sessionId === sessionId &&
          record(event.params.update)
        ) {
          const { sessionUpdate, content } = event.params.update;
          if (
            sessionUpdate === 'agent_message_chunk' &&
            record(content) &&
            content.type === 'text' &&
            typeof content.text === 'string'
          )
            progress(sessionId, content.text);
        }
        continue;
      }
      if (event.id !== pending) continue;
      if (pending !== 3 && signal.aborted) return cancelled;
      if (!record(event.result) || event.error) {
        // A plan limit can arrive as an ACP RPC error even after session/new
        // succeeds. Never render provider diagnostics, which can contain tokens.
        if (
          record(event.error) &&
          /quota|insufficient[_ -]credits/i.test(JSON.stringify(event.error))
        ) {
          return failed(
            'Devin reported a usage limit. Check your quota and the session in Devin before sending again.',
          );
        }
        return pending === 3
          ? disconnected
          : failed('Devin could not open this session. Check your cloud access and session ID.');
      }
      const result = event.result;
      if (pending === 1) {
        if (result.protocolVersion !== 1 || !record(result.agentCapabilities))
          return failed('Update Devin to a version that supports cloud ACP.');
        const caps = result.agentCapabilities;
        pending = 2;
        if (request.kind === 'list') {
          if (!record(caps.sessionCapabilities) || !record(caps.sessionCapabilities.list))
            return failed('This Devin account does not support listing cloud sessions.');
          rpc('session/list', {});
        } else {
          if (sessionId && caps.loadSession !== true)
            return failed('This Devin account cannot resume sessions.');
          // This is a path on the remote machine. No local checkout or metadata is supplied.
          rpc(sessionId ? 'session/load' : 'session/new', {
            cwd: '/',
            mcpServers: [],
            ...(sessionId ? { sessionId } : {}),
          });
        }
      } else if (pending === 2) {
        if (request.kind === 'list') {
          if (!Array.isArray(result.sessions)) return failed('Could not read Devin sessions.');
          const sessions: ProviderCloudSession[] = [];
          for (const row of result.sessions) {
            if (!record(row) || !validSession('devin', row.sessionId)) continue;
            sessions.push({
              id: row.sessionId,
              title: typeof row.title === 'string' ? row.title.slice(0, 140) : '',
            });
            if (sessions.length === 30) break;
          }
          request.receive(sessions);
          return { status: 'completed' };
        }
        if (sessionId && result.sessionId !== undefined && sessionId !== result.sessionId)
          return failed('Devin returned a different session. Nothing was sent.');
        sessionId ??= validSession('devin', result.sessionId) ? result.sessionId : undefined;
        if (!sessionId) return failed('Devin did not return a session ID. Nothing was sent.');
        pending = 3;
        progress(sessionId);
        rpc('session/prompt', { sessionId, prompt: [{ type: 'text', text: request.prompt }] });
      } else {
        if (result.stopReason === 'end_turn') return { status: 'completed' };
        if (result.stopReason === 'cancelled') return cancelled;
        return failed('Devin stopped early. Check the cloud session before continuing.');
      }
    }
    return pending === 3 ? disconnected : failed('Devin disconnected before receiving the task.');
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
