import type { WorkspaceMessage } from "./types";

export function activityHint(event: Record<string, unknown> | null, content: string) {
  switch (event?.type) {
    case "turn_outcome":
      if (event.turnOutcome === "failed") return { content: "Run failed", failed: true };
      if (event.turnOutcome === "interrupted") return { content: "Run interrupted" };
      return null;
    case "command_exec":
      return { activity: "command", content, failed: typeof event.exitCode === "number" && event.exitCode !== 0 };
    case "file_read": return { activity: "read", content };
    case "file_edit": return { activity: "edit", content };
    case "tool_call": return { activity: "tool", content, failed: event.toolStatus === "failed" };
    case "error": return { content, failed: true };
    case "thinking": case "usage": case "usage_context": case "thread_metadata":
    case "follow_up_delivery": case "agent_ui_intent_resolved": case "request_resolved":
      return null;
    default: return content.trim() === "turn_outcome" ? null : { content };
  }
}

type ActivityGroup = { id: string; role: "activity"; steps: WorkspaceMessage[]; failed: boolean };

export function groupActivity(messages: WorkspaceMessage[]) {
  const rows: (WorkspaceMessage | ActivityGroup)[] = [];
  for (const message of messages) {
    if (message.role !== "system" || !message.activity) {
      rows.push(message);
      continue;
    }
    const last = rows.at(-1);
    if (last?.role === "activity") {
      last.steps.push(message);
      last.failed ||= Boolean(message.failed);
    } else {
      rows.push({ id: message.id, role: "activity", steps: [message], failed: Boolean(message.failed) });
    }
  }
  return rows;
}

export function workLabel(steps: WorkspaceMessage[], live: boolean, endedAt?: string) {
  const last = steps[steps.length - 1];
  if (live) return last.failed ? "Attempt failed" : last.content || "Thinking";
  const seconds = Math.floor((Date.parse(endedAt ?? last.createdAt ?? "") - Date.parse(steps[0].createdAt ?? "")) / 1000);
  if (!(seconds > 0)) return "Worked";
  return "Worked for " + (seconds >= 60 ? Math.floor(seconds / 60) + "m " : "") + seconds % 60 + "s";
}

export function activityTitle(steps: WorkspaceMessage[]) {
  const kind = steps[0]?.activity;
  const count = steps.length;
  if (count === 1 && kind === "command") return "Ran " + steps[0].content;
  const label = steps.every((step) => step.activity === kind)
    ? ({ command: "Ran # command", read: "Read # file", edit: "Edited # file", tool: "Used # tool" }[kind ?? ""] ?? "# step")
    : "# step";
  return label.replace("#", String(count)) + (count === 1 ? "" : "s");
}
