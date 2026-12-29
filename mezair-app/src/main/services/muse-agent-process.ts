import type { MuseClient, Session, Turn, TurnOutcome } from '@muse-code/sdk';
import { EventEmitter } from 'node:events';
import { realpathSync } from 'node:fs';
import { PassThrough, Writable } from 'node:stream';
import type { MuseModel } from '../../shared/muse.js';
import type { AgentProcess } from './agent-process.js';
import {
  getAgentMcpEndpoint,
  getAgentMcpTokenForSession,
  waitForAgentMcpTools,
} from './agent-mcp/registry.js';
import {
  launchMuse,
  museModels,
  museResponse,
  MuseError,
  MUSE_LOGIN,
  resolveMuseDefaultModel,
  verifyMuseLogin,
  verifyMuseSubscription,
} from './muse-bridge.service.js';
import { MuseTurnEvents, musePrompt, record } from './muse-events.js';
import { MuseRequests } from './muse-requests.js';

type Json = Record<string, unknown>;
type Rpc = { id?: string | number; method?: string; params?: Json; result?: Json };
type HostSession = NonNullable<Session['opening']>['result']['session'];

const PERMISSION_ERROR =
  'Muse Code could not confirm sandboxed access with a human reviewer. Check the :ask-me profile and restart this chat.';
const TOOLS_ERROR =
  'Muse Code could not connect to Mezair tools. Check workspace trust and remove any conflicting MCP server named mezair in Muse Code.';
const RESUME_ERROR =
  'Muse Code could not safely resume this conversation. Close other sessions using it or start a new chat in the original checkout.';

/** The SDK's stable declarations omit the experimental permission projection. Check it at runtime. */
export function assertMusePermissions(value: unknown): void {
  const state = record(value);
  const axes = record(state.axes);
  if (
    state.profileId !== ':ask-me' ||
    state.reviewerAuthority !== 'human' ||
    state.reviewerAttached !== true ||
    axes.filesystem !== 'sandboxed' ||
    axes.network !== 'off' ||
    axes.reviewer !== 'human' ||
    axes.approval !== 'onRequest'
  )
    throw new MuseError(PERMISSION_ERROR);
}

// Private adapter code. Only the category travels with a failed turn.
export const MUSE_QUOTA_ERROR_CODE = -32029;
class MuseQuotaError extends MuseError {}

function terminalResult(outcome: TurnOutcome) {
  if (outcome.kind === 'unqueued') return { stopReason: 'cancelled' };
  if (outcome.kind !== 'completed')
    throw new MuseError('The Muse Code host stopped before confirming the turn.');
  const { terminal, error, finishReason } = outcome.params;
  if (terminal === 'cancelled') return { stopReason: 'cancelled' };
  if (terminal === 'completed') {
    if (finishReason === 'content_filter')
      throw new MuseError('Meta declined this request. Try a different prompt.');
    if (finishReason === 'length')
      throw new MuseError('Muse Code reached its response limit. Ask it to continue.');
    return { stopReason: 'end_turn' };
  }
  if (error?.quota)
    throw new MuseQuotaError(
      'Muse Code reached its usage limit. Run muse usage to check when it resets.',
    );
  if (error?.kind === 'authRequired') throw new MuseError(MUSE_LOGIN);
  if (error?.kind === 'mcpLinkError') throw new MuseError(TOOLS_ERROR);
  if (error?.kind === 'contextOverflow')
    throw new MuseError('The Muse Code context is full. Start a new chat.');
  if (error?.kind === 'modelError')
    throw new MuseError(
      'The Muse model request failed. Check your subscription limits with muse usage and retry.',
    );
  throw new MuseError(
    'Muse Code failed to complete this turn. Check your local CLI and try again.',
  );
}

/**
 * Desktop's internal agent-client stream over one SDK-owned muse serve process.
 * The SDK owns its isolated process group and escalates close() on timeout.
 * No login material is read by Mezair. Only the session bearer crosses stdin.
 */
export class MuseAgentProcess extends EventEmitter implements AgentProcess {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly stdin: Writable;
  readonly pid = undefined;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  private readonly lifetime = new AbortController();
  private readonly requests = new MuseRequests(
    (message) => this.send(message),
    (id) => this.assertActive(id),
    (error) => this.failTurn(error),
  );
  private readonly token: string | undefined;
  private client?: MuseClient;
  private starting?: Promise<MuseClient>;
  private session?: Session;
  private turn?: Turn;
  private promptId?: string | number;
  private cancelling = false;
  private cancellationTimer?: ReturnType<typeof setTimeout>;
  private catalogue: MuseModel[] = [];
  private defaultModel?: string;
  private selectedModel = 'auto';
  private subscriptionVerifiedAt = 0;
  private buffer = '';

  constructor(
    private readonly managedId: string,
    private readonly cwd: string,
    private readonly initialModel: string,
    private readonly assertScope: () => void,
  ) {
    super();
    this.token = getAgentMcpTokenForSession(managedId);
    this.stdin = new Writable({
      write: (chunk, _encoding, done) => {
        this.buffer += chunk.toString();
        const lines = this.buffer.split('\n');
        this.buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.trim() || this.lifetime.signal.aborted) continue;
          try {
            const message = JSON.parse(line) as Rpc;
            // Approval replies and interrupts must not queue behind the open prompt.
            void this.handle(message).catch((error: unknown) => {
              const detail =
                error instanceof MuseError
                  ? error.message
                  : 'Muse Code could not complete this request. Check your CLI and reopen the chat.';
              const code = error instanceof MuseQuotaError ? MUSE_QUOTA_ERROR_CODE : -32000;
              this.send({ id: message.id, error: { code, message: detail } });
            });
          } catch {
            this.kill();
          }
        }
        done();
      },
    });
  }

  private send(message: Json): void {
    if (!this.lifetime.signal.aborted)
      this.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  }

  private checkScope(): void {
    this.lifetime.signal.throwIfAborted();
    try {
      this.assertScope();
      if (
        realpathSync(this.cwd) !== this.cwd ||
        !this.token ||
        getAgentMcpTokenForSession(this.managedId) !== this.token
      )
        throw new Error();
    } catch {
      throw new MuseError(
        'The repository or access changed. Restart Muse Code with the current permissions.',
      );
    }
  }

  private assertActive(id: string): void {
    this.checkScope();
    if (
      !this.session ||
      this.session.sessionId !== id ||
      this.promptId === undefined ||
      this.cancelling
    )
      throw new MuseError('The Muse Code request is no longer active.');
  }

  private async handle({ id, method, params = {}, result }: Rpc): Promise<void> {
    if (!method && id !== undefined) {
      this.requests.reply(id, result ?? {});
      return;
    }
    if (method === 'initialize') {
      this.checkScope();
      this.starting = launchMuse({
        cwd: this.cwd,
        version: String(record(params.clientInfo).version ?? 'desktop'),
        assertTrusted: () => this.checkScope(),
        signal: AbortSignal.any([this.lifetime.signal, AbortSignal.timeout(8000)]),
      });
      const client = (this.client = await this.starting);
      this.checkScope();
      void client.closed.then(() => {
        if (!this.lifetime.signal.aborted) this.shutdown(1, null);
      });
      client.onNotification(({ method, params }) => {
        if (method === 'account/changed') {
          if (params?.state !== 'accountLogin') this.failTurn(new MuseError(MUSE_LOGIN));
          else if (this.subscriptionVerifiedAt)
            this.failTurn(
              new MuseError(
                'The Muse Code account changed. Reopen the chat to verify your subscription.',
              ),
            );
        }
        if (!this.session || params?.sessionId !== this.session.sessionId) return;
        if (
          (method === 'session/approvalModeChanged' && params.mode !== 'onRequest') ||
          (method === 'session/permissionProfileChanged' && params.profileId !== ':ask-me')
        )
          this.failTurn(new MuseError(PERMISSION_ERROR));
        if (method === 'session/statusChanged' && params.permissionState) {
          try {
            assertMusePermissions(params.permissionState);
          } catch {
            this.failTurn(new MuseError(PERMISSION_ERROR));
          }
        }
      });
      const [, catalogue] = await museResponse(
        Promise.all([verifyMuseSubscription(client), client.listModels()]),
      );
      this.subscriptionVerifiedAt = Date.now();
      this.catalogue = museModels(catalogue);
      this.checkScope();
      this.send({
        id,
        result: {
          protocolVersion: 1,
          agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } },
        },
      });
      return;
    }
    if (!this.client) throw new MuseError('Muse Code is still starting.');
    if (method === 'session/new' || method === 'session/load') {
      await this.open(this.client, params, method === 'session/load');
      this.send({
        id,
        result: {
          sessionId: this.session?.sessionId,
          modes: { availableModes: [{ id: 'on-request' }] },
        },
      });
      return;
    }
    const session = this.session;
    if (!session || session.sessionId !== params.sessionId)
      throw new MuseError('The Muse Code session has changed.');
    if (method === 'session/cancel') {
      this.cancel();
      return;
    }
    this.checkScope();
    if (method === 'session/set_mode') {
      if (params.modeId !== 'on-request') throw new MuseError(PERMISSION_ERROR);
      await this.verifySession(this.client, session);
    } else if (method === 'session/set_config_option') {
      if (params.configId !== 'model' || typeof params.value !== 'string')
        throw new MuseError('Unsupported Muse Code setting.');
      await this.setModel(this.client, session, params.value);
    } else if (method === 'session/prompt' && id !== undefined) {
      if (this.promptId !== undefined) throw new MuseError('Muse Code is already running a turn.');
      this.promptId = id;
      let outcome;
      try {
        outcome = await this.prompt(this.client, session, params);
      } finally {
        clearTimeout(this.cancellationTimer);
        this.promptId = undefined;
        this.turn = undefined;
        this.cancelling = false;
        this.requests.clear();
      }
      this.send({ id, result: outcome });
      return;
    } else throw new MuseError('Unsupported Muse Code request.');
    this.send({ id, result: {} });
  }

  private assertBinding(session: HostSession, id: string) {
    if (
      session.sessionId !== id ||
      session.providerId !== 'meta' ||
      session.workspaceRoot !== this.cwd ||
      session.activeTurnId ||
      session.parentSessionId
    )
      throw new MuseError(RESUME_ERROR);
  }

  private async verifySession(client: MuseClient, session: Session): Promise<HostSession> {
    const current = await museResponse(
      client.request('session/read', { sessionId: session.sessionId, excludeItems: true }),
    );
    this.checkScope();
    this.assertBinding(current.session, session.sessionId);
    if (
      current.pendingRequests.length ||
      current.queuedInputs?.length ||
      current.session.approvalMode?.mode !== 'onRequest'
    )
      throw new MuseError(PERMISSION_ERROR);
    assertMusePermissions(record(current.session).permissionState);
    return current.session;
  }

  private model(id: string): MuseModel {
    const model = this.catalogue.find((m) => m.id === id);
    if (!model)
      throw new MuseError(
        'This model is unavailable in Muse Code. Refresh the connection or choose Auto.',
      );
    return model;
  }

  private async open(client: MuseClient, params: Json, resume: boolean) {
    this.checkScope();
    if (this.session || typeof params.cwd !== 'string' || realpathSync(params.cwd) !== this.cwd)
      throw new MuseError(RESUME_ERROR);
    const token = this.token;
    const server = record(Array.isArray(params.mcpServers) ? params.mcpServers[0] : undefined);
    const header = record(Array.isArray(server.headers) ? server.headers[0] : undefined);
    if (
      !token ||
      server.name !== 'mezair' ||
      server.type !== 'http' ||
      typeof server.url !== 'string' ||
      server.url !== getAgentMcpEndpoint()?.url ||
      header.name !== 'Authorization' ||
      header.value !== 'Bearer ' + token
    )
      throw new MuseError(TOOLS_ERROR);
    const developerPrompt = record(params._meta).systemPrompt;
    if (typeof developerPrompt !== 'string' || !developerPrompt.trim())
      throw new MuseError('Choose a persona for this Muse Code chat.');
    const config = {
      developerPrompt,
      mcpServers: {
        mezair: {
          transport: 'streamableHttp',
          mode: 'required',
          url: server.url,
          headers: { Authorization: 'Bearer ' + token },
        },
      },
    } as const;
    let modelId = this.initialModel === 'auto' ? undefined : this.model(this.initialModel).id;
    const common = { config, permissionProfile: ':ask-me' };
    const onApprovalError = () =>
      this.failTurn(
        new MuseError('Muse Code could not apply a one-time decision. Reopen the chat.'),
      );
    let session: Session;
    try {
      if (resume) {
        const sessionId = params.sessionId;
        if (typeof sessionId !== 'string' || !sessionId) throw new MuseError(RESUME_ERROR);
        // Read metadata before loading a retained workspace or attaching the new bearer.
        const saved = await client.request('session/read', { sessionId, excludeItems: true });
        this.assertBinding(saved.session, sessionId);
        if (
          saved.session.createdByClient?.name !== 'mezair' ||
          saved.pendingRequests.length ||
          saved.queuedInputs?.length
        )
          throw new MuseError(RESUME_ERROR);
        modelId ??= await this.autoModel();
        this.checkScope();
        session = await client.resumeSession({
          ...common,
          modelId,
          sessionId,
          excludeItems: true,
          onApproval: this.requests.approve,
          onApprovalError,
        });
        if (session.sessionId !== sessionId) throw new MuseError(RESUME_ERROR);
      } else {
        session = await client.startSession({
          ...common,
          ...(modelId ? { modelId } : {}),
          workspaceRoot: this.cwd,
          approvalMode: 'onRequest',
          requirePermissionProfile: true,
        });
        session.onApproval(this.requests.approve);
        session.onApprovalError(onApprovalError);
      }
    } catch (error) {
      if (error instanceof MuseError) throw error;
      if (error instanceof Error && error.name === 'PermissionProfileNotApplied')
        throw new MuseError(PERMISSION_ERROR);
      throw new MuseError(resume ? RESUME_ERROR : TOOLS_ERROR);
    }
    const active = await this.verifySession(client, session);
    if (!active.modelId || (modelId && active.modelId !== modelId))
      throw new MuseError('Muse Code refused the selected model.');
    if (!modelId) this.defaultModel = active.modelId;
    if (!(await waitForAgentMcpTools(this.managedId, token))) throw new MuseError(TOOLS_ERROR);
    this.checkScope();
    this.selectedModel = this.initialModel;
    this.session = session;
    session.onGapError(() =>
      this.failTurn(new MuseError('The Muse Code event stream was interrupted. Reopen the chat.')),
    );
  }

  private async autoModel() {
    this.defaultModel ??= await resolveMuseDefaultModel(this.lifetime.signal);
    return this.defaultModel;
  }

  private async setModel(client: MuseClient, session: Session, value: string) {
    if (value === this.selectedModel) return;
    const modelId = value === 'auto' ? await this.autoModel() : this.model(value).id;
    this.checkScope();
    await museResponse(session.setModel({ modelId, providerId: 'meta' }));
    if ((await this.verifySession(client, session)).modelId !== modelId)
      throw new MuseError('Muse Code did not apply the selected model. Try another model.');
    this.selectedModel = value;
  }

  private async prompt(client: MuseClient, session: Session, params: Json) {
    const effort = record(params._meta).reasoningEffort;
    const supported =
      this.selectedModel === 'auto' ? [] : this.model(this.selectedModel).supportedReasoningEfforts;
    const reasoningEffort = supported.find((v) => v === effort);
    if (supported.length && effort !== undefined && !reasoningEffort)
      throw new MuseError('Choose a reasoning level supported by this Muse model.');
    const input = musePrompt(params.prompt);
    // usage/refresh mints at most once per minute per host. Check the winning credential every turn.
    if (Date.now() - this.subscriptionVerifiedAt >= 60_000) {
      await museResponse(verifyMuseSubscription(client));
      this.subscriptionVerifiedAt = Date.now();
    } else await museResponse(verifyMuseLogin(client));
    const active = await this.verifySession(client, session);
    const expected = this.selectedModel === 'auto' ? this.defaultModel : this.selectedModel;
    if (expected && active.modelId !== expected)
      throw new MuseError('The Muse model changed. Reopen the chat before continuing.');
    if (this.cancelling) return { stopReason: 'cancelled' };
    const events = session.events();
    let settled = false;
    try {
      this.assertActive(session.sessionId);
      const turn = (this.turn = await museResponse(
        session.sendUserTurn({ input, ...(reasoningEffort ? { reasoningEffort } : {}) }),
      ));
      if (this.cancelling) void turn.cancel().catch(() => this.kill());
      const output = new MuseTurnEvents(client, session.sessionId, this.cwd, (update) =>
        this.send({ method: 'session/update', params: { sessionId: session.sessionId, update } }),
      );
      const drain = async () => {
        for await (const event of events) {
          const { method, params } = event.frame;
          const p = record(params);
          if (p.sessionId !== session.sessionId) continue;
          if (method === 'turn/completed' && p.turnId === turn.turnId) return;
          if (method === 'approval/resolved') this.requests.dismiss(String(p.approvalId));
          if (method === 'userInput/settled') this.requests.dismiss(String(p.userInputId));
          if (this.cancelling) continue;
          if (method === 'userInput/requested' || method === 'userInput/request')
            this.requests.questions(client, session);
          await output.consume(event);
        }
      };
      const [outcome] = await Promise.all([
        turn.completed.then((value) => {
          if (value.kind !== 'completed') void events.return?.();
          return value;
        }),
        drain(),
      ]);
      settled = true;
      return terminalResult(outcome);
    } catch (error) {
      // A lost submission acknowledgement or broken stream is ambiguous. Do
      // not leave an unobserved turn running or retry the prompt automatically.
      if (!settled)
        this.failTurn(
          error instanceof MuseError
            ? error
            : new MuseError('Lost contact with Muse Code. Check the chat before retrying.'),
        );
      throw error;
    } finally {
      await events.return?.();
    }
  }

  private cancel() {
    if (this.promptId === undefined || this.cancelling) return;
    this.cancelling = true;
    this.cancellationTimer = setTimeout(
      () =>
        this.failTurn(new MuseError('Muse Code did not acknowledge Stop. The host was closed.')),
      8000,
    );
    void this.turn?.cancel().catch(() => this.kill());
    this.requests.clear();
  }

  private failTurn(error: MuseError) {
    if (this.lifetime.signal.aborted) return;
    this.send({ id: this.promptId, error: { code: -32000, message: error.message } });
    this.shutdown(1, null);
  }

  kill(signal: NodeJS.Signals | number = 'SIGTERM'): boolean {
    if (this.lifetime.signal.aborted) return false;
    this.shutdown(null, typeof signal === 'number' ? 'SIGTERM' : signal);
    return true;
  }

  private shutdown(code: number | null, signal: NodeJS.Signals | null) {
    this.lifetime.abort();
    clearTimeout(this.cancellationTimer);
    this.requests.clear();
    void (async () => {
      const client = await this.starting?.catch(() => undefined);
      await client?.close().catch(() => undefined);
      this.exitCode = code;
      this.signalCode = signal;
      this.stdout.end();
      this.stderr.end();
      this.emit('exit', code, signal);
    })();
  }
}
