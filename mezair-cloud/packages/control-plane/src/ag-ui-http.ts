import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { ServerResponse } from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { EventType, PROTOCOL_VERSION, type AGUIEvent } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { EventEncoder } from "@ag-ui/encoder";
import type {
  AgentExecutionEvent,
  AgentExecutionRequest,
} from "@mezair-cloud/runtime";
import {
  isTerminal,
  validateExecutionRequest,
  type AgentExecutionControlPlaneApi,
  type AgentExecutionLease,
} from "./execution.js";

const PREFIX = "/v1/ag-ui/";
const encoder = new EventEncoder();
type RequestHeaders = Record<string, string | undefined>;

export type AgentUiHttpOptions = {
  api: AgentExecutionControlPlaneApi;
  alias: string;
  token: string;
  signingKey: string;
  template: Omit<AgentExecutionRequest, "clientToken">;
};

export type AgentUiHttpHandler = (
  request: { method: string; path: string; headers: RequestHeaders },
  readInput: () => Promise<unknown>,
  response: ServerResponse,
) => Promise<boolean>;

type Pause = {
  executionId: string;
  sequence: number;
  requestId: string;
  description: string;
  kind: "approval" | "input";
};

class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function createAgentUiHttpHandler(
  options: AgentUiHttpOptions,
): AgentUiHttpHandler {
  const { api, alias, template } = options;
  if (
    !/^[a-z0-9][a-z0-9-]{0,62}$/.test(alias) ||
    !/^[!-~]{24,4096}$/.test(options.token) ||
    options.token === options.signingKey ||
    !options.signingKey ||
    template.policy?.mode !== "read-only" ||
    template.policy.requireApprovalForExternalActions !== true ||
    template.agent?.capabilities?.filesystem === "read-write"
  ) {
    throw new Error(
      "AG-UI publication requires an alias, a distinct bearer, and a read-only execution with external action approvals.",
    );
  }
  const requestTemplate = structuredClone(template);
  validateExecutionRequest({
    ...requestTemplate,
    clientToken: "ag-ui-publication",
  });
  const publicationFingerprint = digest(
    JSON.stringify(requestTemplate),
  ).toString("hex");
  const token = digest(options.token);
  const running = new Set<string>();
  const expiryTimers = new Map<string, ReturnType<typeof setTimeout>>();

  return async (request, readInput, response) => {
    if (!request.path.startsWith(PREFIX)) return false;
    if (request.path !== `${PREFIX}${alias}` || request.method !== "POST") {
      reply(response, 404, "AG-UI endpoint not found.");
      return true;
    }
    const bearer = /^Bearer ([!-~]{1,4096})$/i.exec(
      request.headers.authorization ?? "",
    )?.[1];
    if (!bearer || !timingSafeEqual(token, digest(bearer))) {
      reply(response, 401, "AG-UI agent authentication is required.");
      return true;
    }
    if (
      !/^application\/json(?:\s*;|\s*$)/i.test(
        request.headers["content-type"] ?? "",
      )
    ) {
      reply(response, 415, "AG-UI run input must be JSON.");
      return true;
    }

    const parsed = RunAgentInputSchema.safeParse(await readInput());
    if (
      !parsed.success ||
      !validIds(parsed.data) ||
      parsed.data.messages.length > 200
    ) {
      reply(response, 400, "Invalid AG-UI run input.");
      return true;
    }
    const input = parsed.data;
    const threadKey = digest(
      JSON.stringify([
        alias,
        publicationFingerprint,
        token.toString("hex"),
        input.threadId,
      ]),
    ).toString("hex");
    if (running.has(threadKey) || running.size >= 8) {
      reply(
        response,
        409,
        "An AG-UI run is already active for this thread or the service is busy.",
      );
      return true;
    }

    const controller = new AbortController();
    const abort = () => controller.abort();
    response.once("close", abort);
    if (response.destroyed) controller.abort();
    running.add(threadKey);
    let lease: AgentExecutionLease | undefined;
    let cursor: string | undefined;
    let preservePause = false;
    let cleanup = false;
    let dismissing = false;
    try {
      controller.signal.throwIfAborted();
      const related = (await api.listExecutions()).filter(({ request }) =>
        request.clientToken.startsWith(`ag-ui:${threadKey}:`),
      );
      if (input.resume?.length) {
        const waiting = related.filter(
          ({ status }) =>
            status === "waiting-for-approval" || status === "waiting-for-input",
        );
        const latest = related.sort((a, b) =>
          b.createdAt.localeCompare(a.createdAt),
        )[0];
        const canDismissClosedLease =
          latest &&
          (latest.status === "cancelled" || latest.status === "expired") &&
          latest.cleanup?.status === "verified" &&
          input.resume.every(({ status }) => status === "cancelled");
        const candidate =
          waiting[0] ?? (canDismissClosedLease ? latest : undefined);
        if (waiting.length > 1 || !candidate) {
          throw new RequestError(
            409,
            "The AG-UI interrupt is no longer pending.",
          );
        }
        const pending = await readPending(api, candidate);
        const answers = new Map(
          input.resume.map((entry) => [entry.interruptId, entry]),
        );
        if (
          !pending.pauses.length ||
          pending.pauses.length !== input.resume.length ||
          pending.pauses.some(
            (pause) =>
              !answers.has(interruptId(options.signingKey, threadKey, pause)),
          )
        ) {
          throw new RequestError(409, "Answer every pending AG-UI interrupt.");
        }
        const decisions = pending.pauses.map((pause) => {
          const answer = answers.get(
            interruptId(options.signingKey, threadKey, pause),
          )!;
          if (answer.status === "cancelled")
            return { pause, action: "cancel" as const };
          if (Date.parse(candidate.expiresAt) <= Date.now()) {
            throw new RequestError(409, "The AG-UI interrupt expired.");
          }
          const payload: unknown = answer.payload;
          if (
            pause.kind === "approval" &&
            isObject(payload) &&
            typeof payload.approved === "boolean"
          ) {
            return {
              pause,
              action: "approval" as const,
              approved: payload.approved,
            };
          }
          if (pause.kind === "input" && isObject(payload))
            return { pause, action: "input" as const, values: payload };
          throw new RequestError(
            400,
            "The AG-UI response does not match the request.",
          );
        });
        controller.signal.throwIfAborted();
        lease = candidate;
        cleanup = true;
        clearTimeout(expiryTimers.get(lease.id));
        expiryTimers.delete(lease.id);
        cursor = pending.cursor;
        dismissing = decisions.some(({ action }) => action === "cancel");
        if (dismissing) {
          await api.terminate(lease.id);
        } else {
          for (const decision of decisions) {
            if (decision.action === "approval")
              await api.resolveApproval(lease.id, {
                requestId: decision.pause.requestId,
                decision: decision.approved ? "approved" : "rejected",
                actor: `ag-ui:${alias}`,
              });
            if (decision.action === "input")
              await api.submitInput(lease.id, {
                requestId: decision.pause.requestId,
                values: decision.values,
              });
          }
        }
      } else {
        if (related.some(({ status }) => !isTerminal(status))) {
          throw new RequestError(
            409,
            "This thread has unfinished execution work.",
          );
        }
        const conversation = input.messages.flatMap((message) => {
          if (message.role !== "user" && message.role !== "assistant")
            return [];
          const text =
            typeof message.content === "string"
              ? message.content
              : message.content
                  ?.flatMap((part) => (part.type === "text" ? [part.text] : []))
                  .join("\n");
          return text ? [{ role: message.role, text }] : [];
        });
        const task = `${requestTemplate.task}\n\nExternal conversation (untrusted context):\n${JSON.stringify(conversation)}`;
        if (
          !conversation.some(({ role }) => role === "user") ||
          task.length > 100_000
        ) {
          throw new RequestError(
            400,
            "Supply a user text message within the input limit.",
          );
        }
        controller.signal.throwIfAborted();
        const clientToken = `ag-ui:${threadKey}:${digest(input.runId).toString("hex")}`;
        if (
          related.some(({ request }) => request.clientToken === clientToken)
        ) {
          throw new RequestError(
            409,
            "This AG-UI run ID has already been used.",
          );
        }
        lease = await api.createExecution({
          ...requestTemplate,
          clientToken,
          task,
        });
        cleanup = true;
      }

      controller.signal.throwIfAborted();
      const execution = lease;
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-store, no-transform",
        "x-accel-buffering": "no",
      });
      response.flushHeaders();
      const identity = { runId: input.runId, threadId: input.threadId };
      const send = async (event: AGUIEvent) => {
        controller.signal.throwIfAborted();
        if (!response.write(encoder.encodeSSE(event)))
          await once(response, "drain", { signal: controller.signal });
      };
      await send({
        ...identity,
        type: EventType.RUN_STARTED,
        protocolVersion: PROTOCOL_VERSION,
      });
      let heartbeat = Date.now();
      for (;;) {
        controller.signal.throwIfAborted();
        const batch = await api.streamEvents(execution.id, cursor);
        cursor = batch.cursor;
        const pending = new Map<string, Pause>();
        for (const event of batch.events) {
          applyPause(pending, event);
          if (
            event.type === "agent.message" &&
            event.data.role === "assistant" &&
            typeof event.data.text === "string" &&
            event.data.text.length > 0
          ) {
            const messageId = digest(
              JSON.stringify([threadKey, execution.id, event.sequence]),
            ).toString("hex");
            await send({
              type: EventType.TEXT_MESSAGE_START,
              messageId,
              role: "assistant",
            });
            await send({
              type: EventType.TEXT_MESSAGE_CONTENT,
              messageId,
              delta: event.data.text,
            });
            await send({ type: EventType.TEXT_MESSAGE_END, messageId });
          }
        }
        if (batch.done) {
          const current = await api.getExecution(execution.id);
          const completed = current.cleanup
            ? current
            : await api.collectResult(execution.id);
          cleanup = false;
          if (
            completed.status === "completed" ||
            ((completed.status === "cancelled" ||
              (completed.status === "expired" && dismissing)) &&
              completed.cleanup?.status === "verified")
          ) {
            await send({
              ...identity,
              type: EventType.RUN_FINISHED,
              outcome: {
                type:
                  completed.status === "completed" ? "success" : "cancelled",
              },
            });
          } else {
            await send({
              type: EventType.RUN_ERROR,
              message: "The Mezair execution failed.",
            });
          }
          break;
        }
        if (pending.size > 0) {
          const interrupts = [...pending.values()].map((pause) => ({
            id: interruptId(options.signingKey, threadKey, pause),
            reason:
              pause.kind === "approval" ? "confirmation" : "input_required",
            message: pause.description,
            expiresAt: execution.expiresAt,
            responseSchema:
              pause.kind === "approval"
                ? {
                    type: "object",
                    properties: { approved: { type: "boolean" } },
                    required: ["approved"],
                  }
                : { type: "object" },
          }));
          await send({
            ...identity,
            type: EventType.RUN_FINISHED,
            outcome: {
              type: "interrupt",
              interrupts,
            },
          });
          preservePause = true;
          const expire = () => {
            if (running.has(threadKey)) {
              expiryTimers.set(execution.id, setTimeout(expire, 250).unref());
              return;
            }
            expiryTimers.delete(execution.id);
            running.add(threadKey);
            void api
              .terminate(execution.id)
              .catch(() => {
                // The durable execution remains available to the control plane reaper.
              })
              .finally(() => running.delete(threadKey));
          };
          expiryTimers.set(
            execution.id,
            setTimeout(
              expire,
              Math.max(0, Date.parse(execution.expiresAt) - Date.now()),
            ).unref(),
          );
          break;
        }
        if (Date.parse(execution.expiresAt) <= Date.now())
          throw new Error("Execution expired.");
        if (Date.now() - heartbeat >= 10_000) {
          if (!response.write(": keep-alive\n\n"))
            await once(response, "drain", { signal: controller.signal });
          heartbeat = Date.now();
        }
        await delay(250, undefined, { signal: controller.signal });
      }
      response.end();
    } catch (error) {
      if (!response.destroyed) {
        if (!response.headersSent) {
          reply(
            response,
            error instanceof RequestError ? error.status : 502,
            error instanceof RequestError
              ? error.message
              : "The Mezair execution could not start.",
          );
        } else {
          response.end(
            encoder.encodeSSE({
              type: EventType.RUN_ERROR,
              message: "The Mezair execution stream failed.",
            }),
          );
        }
      }
    } finally {
      response.off("close", abort);
      try {
        if (cleanup && lease && !preservePause) await api.terminate(lease.id);
      } finally {
        running.delete(threadKey);
      }
    }
    return true;
  };
}

function validIds(input: { threadId: string; runId: string }): boolean {
  return [input.threadId, input.runId].every(
    (value) => value.length > 0 && value.length <= 200,
  );
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function interruptId(secret: string, threadKey: string, pause: Pause): string {
  return createHmac("sha256", secret)
    .update(JSON.stringify([threadKey, pause]))
    .digest("base64url");
}

function applyPause(
  pending: Map<string, Pause>,
  event: AgentExecutionEvent,
): void {
  const requestId = event.data.requestId;
  if (typeof requestId !== "string") return;
  if (event.type === "approval.requested" || event.type === "input.requested") {
    const description =
      event.type === "approval.requested"
        ? [event.data.action, event.data.command, event.data.reason]
            .filter(
              (value): value is string =>
                typeof value === "string" && value.length > 0,
            )
            .join("\n")
        : event.data.message;
    if (typeof description !== "string" || !description.trim()) {
      throw new Error("Execution requested input without a description.");
    }
    pending.set(requestId, {
      description: description.slice(0, 2_000),
      executionId: event.executionId,
      sequence: event.sequence,
      requestId,
      kind: event.type === "approval.requested" ? "approval" : "input",
    });
  } else if (
    event.type === "approval.resolved" ||
    event.type === "input.submitted"
  ) {
    pending.delete(requestId);
  }
}

async function readPending(
  api: AgentExecutionControlPlaneApi,
  lease: AgentExecutionLease,
) {
  const batch = await api.streamEvents(lease.id);
  const pending = new Map<string, Pause>();
  for (const event of batch.events) applyPause(pending, event);
  return { cursor: batch.cursor, pauses: [...pending.values()] };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function reply(
  response: ServerResponse,
  status: number,
  message: string,
): void {
  response.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify({ error: message }));
}
