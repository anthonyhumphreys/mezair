// One-shot print-mode invocations for ACP providers (H6/H7).
//
// Background execution paths (workflows, automations) cannot drive the
// interactive ACP stdio handshake — they run `cursor-agent -p` /
// `devin --print` instead. This module owns the argv so every caller maps
// the resolved access policy the same way instead of hard-coding a mode.
//
// Devin --permission-mode values (from `devin --help`):
//   auto         auto-approves read-only tools only
//   accept-edits also auto-approves workspace edits
//   smart        additionally auto-runs actions a fast model judges safe
//   dangerous    auto-approves all tools
// Cursor print mode flags (from `cursor-agent --help`):
//   --mode ask|plan  read-only modes
//   --auto-review    server classifier auto-runs safe tool calls
//   --force          allow commands unless explicitly denied

import { resolveClaudeModel } from '../../shared/claude-models.js';
import {
  isDesktopChatOnlyProvider,
  agentProviderLabel,
  type AcpAgentProvider,
} from '../../shared/agent-providers.js';
import type { CodexMode } from '../../shared/types.js';
import type { CursorRuntime } from './cursor-runtime.js';

/** The persona-clamped policy shape produced by resolvePersonaCodexPolicy. */
export interface AcpAccessPolicy {
  approvalPolicy: 'on-request' | 'never';
  sandbox: 'read-only' | 'workspace-write' | 'danger-full-access';
}

export interface AcpPrintInvocation {
  executable: string;
  args: string[];
  label: string;
}

/**
 * Map Mezair's access level + persona clamp onto Devin's --permission-mode.
 * A read-only policy (persona canWriteFiles:false, plan mode, or the
 * read-only level) lands on `auto`, which auto-approves only read-only
 * tools — in print mode anything else simply cannot be approved.
 */
export function resolveDevinCliPermissionMode(mode: CodexMode, policy: AcpAccessPolicy): string {
  if (policy.sandbox === 'read-only' || mode === 'read-only') return 'auto';
  switch (mode) {
    case 'workspace-auto':
      return 'smart';
    case 'full-access':
      return 'dangerous';
    case 'on-request':
    default:
      return 'accept-edits';
  }
}

/** Print-mode flags that honour the resolved policy for Cursor. */
export function resolveCursorPrintModeArgs(mode: CodexMode, policy: AcpAccessPolicy): string[] {
  if (policy.sandbox === 'read-only' || mode === 'read-only') return ['--mode', 'ask'];
  switch (mode) {
    case 'workspace-auto':
      return ['--auto-review'];
    case 'full-access':
      return ['--force'];
    default:
      return [];
  }
}

/** Grok's Ask mode preserves the persona's file and shell restriction. */
function grokPrintModeArgs(
  mode: CodexMode,
  policy: AcpAccessPolicy,
  profile: import('../../shared/agent-access.js').PermissionProfile | undefined,
): string[] {
  if (policy.sandbox === 'read-only' || mode === 'read-only') return ['--mode', 'ask'];
  if (mode === 'full-access') return ['--always-approve'];
  if (profile === 'accept-edits') return ['--permission-mode', 'acceptEdits'];
  return [
    '--permission-mode',
    profile === 'auto-review' || mode === 'workspace-auto' ? 'auto' : 'default',
  ];
}

export function buildGrokPrintArgs(
  prompt: string,
  model?: string,
  modeArgs: string[] = [],
): string[] {
  const selectedModel = model?.trim();
  return [
    '--no-auto-update',
    '--output-format',
    'plain',
    ...(selectedModel && selectedModel !== 'auto' ? ['--model', selectedModel] : []),
    ...modeArgs,
    `--single=${prompt}`,
  ];
}

export function acpProviderLabel(provider: AcpAgentProvider): string {
  if (isDesktopChatOnlyProvider(provider)) return agentProviderLabel(provider)!;
  return provider === 'claude' ? 'Claude Code' : provider === 'devin' ? 'Devin' : 'Grok Build';
}

/** Build the print-mode argv for a one-shot ACP run. */
export function buildAcpPrintInvocation(input: {
  provider: AcpAgentProvider;
  cursorRuntime?: CursorRuntime;
  model?: string;
  mode: CodexMode;
  permissionProfile?: import('../../shared/agent-access.js').PermissionProfile;
  policy: AcpAccessPolicy;
  prompt: string;
}): AcpPrintInvocation {
  if (isDesktopChatOnlyProvider(input.provider))
    throw new Error(`${agentProviderLabel(input.provider)} supports local interactive chat only.`);
  const label = acpProviderLabel(input.provider);
  if (
    input.provider !== 'claude' &&
    (input.mode === 'read-only' || input.policy.sandbox === 'read-only')
  )
    throw new Error(
      `${label} print mode cannot guarantee a read-only sandbox. Choose a Codex provider for restricted reviews.`,
    );
  const profile =
    input.mode === 'on-request' && input.policy.sandbox !== 'read-only'
      ? input.permissionProfile
      : undefined;
  if (profile === 'dont-ask' && input.provider !== 'claude')
    throw new Error('Only Claude can enforce its configured allowlist-only permissions.');
  if (input.provider === 'claude') {
    const model = resolveClaudeModel(input.model);
    const readOnly = input.policy.sandbox === 'read-only' || input.mode === 'read-only';
    return {
      executable: 'claude',
      label,
      args: [
        '--print',
        '--output-format',
        'text',
        '--permission-mode',
        readOnly
          ? 'plan'
          : profile === 'auto-review'
            ? 'auto'
            : profile === 'dont-ask'
              ? 'dontAsk'
              : profile === 'accept-edits'
                ? 'acceptEdits'
                : input.mode === 'full-access'
                  ? 'bypassPermissions'
                  : input.mode === 'workspace-auto'
                    ? 'acceptEdits'
                    : 'default',
        ...(readOnly
          ? [
              '--tools',
              'Read,Glob,Grep',
              '--strict-mcp-config',
              '--mcp-config',
              '{"mcpServers":{}}',
            ]
          : []),
        ...(model ? ['--model', model] : []),
        '--',
        input.prompt,
      ],
    };
  }
  if (input.provider === 'devin') {
    return {
      executable: 'devin',
      label,
      args: [
        '--print',
        '--permission-mode',
        profile === 'auto-review'
          ? 'smart'
          : resolveDevinCliPermissionMode(input.mode, input.policy),
        '--respect-workspace-trust',
        'false',
        ...(input.model && input.model !== 'auto' ? ['--model', input.model] : []),
        '--',
        input.prompt,
      ],
    };
  }
  if (input.cursorRuntime?.kind === 'unified') {
    return {
      executable: input.cursorRuntime.executable,
      label,
      args: buildGrokPrintArgs(
        input.prompt,
        input.model,
        grokPrintModeArgs(input.mode, input.policy, profile),
      ),
    };
  }
  if (profile === 'accept-edits')
    throw new Error(
      'Legacy Cursor print mode cannot preserve Accept edits. Choose a supported approval profile.',
    );
  return {
    executable: 'cursor-agent',
    label,
    args: [
      '-p',
      '--output-format',
      'text',
      '--model',
      input.model?.trim() || 'auto',
      ...(profile === 'auto-review'
        ? ['--auto-review']
        : resolveCursorPrintModeArgs(input.mode, input.policy)),
      input.prompt,
    ],
  };
}
