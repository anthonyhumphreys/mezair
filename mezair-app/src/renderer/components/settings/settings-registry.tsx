import { lazy } from 'react';
import type { ComponentType, LazyExoticComponent } from 'react';
import {
  Bot,
  ChartColumn,
  ClipboardCheck,
  Cloud,
  FolderGit2,
  Layers,
  MessageSquare,
  MonitorSmartphone,
  ShieldCheck,
  SlidersHorizontal,
  UserRound,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { AppSettings, Feature } from '../../../shared/types';
import {
  DOCS_CREDENTIAL_KEYS,
  GIT_CREDENTIAL_KEYS,
  AZURE_WORKER_CREDENTIAL_KEYS,
  PROVIDER_CREDENTIAL_KEYS,
  WORK_ITEM_CREDENTIAL_KEYS,
} from './settings-keys';

/**
 * Category registry for Settings (ST4/ST6/ST7).
 *
 * Each entry is a lazily-mounted component — only the active category mounts.
 * Panel metadata (`panels`) powers ⌘F search and `#panel` deep-link anchors;
 * keep it in sync with the `panelId` props each category renders.
 */

export interface SettingsPanelMeta {
  /** Anchor id — deep-linked as `/settings/:category#<id>`. */
  id: string;
  title: string;
  description?: string;
  keywords?: string[];
  fields?: { key: keyof AppSettings; label: string; aliases?: string[] }[];
}

export interface SettingsCategoryMeta {
  id: string;
  label: string;
  /** Heading this category sits under. Categories in a group stay adjacent. */
  group: string;
  description: string;
  icon: LucideIcon;
  keywords?: string[];
  panels: SettingsPanelMeta[];
  /**
   * Credential keys owned by this category's forms. The shell uses them for
   * the "Discard changes?" navigation guard (ST5) — leaving the category with
   * these dirty asks first.
   */
  credentialKeys?: ReadonlyArray<keyof AppSettings>;
  /**
   * When the whole category backs a role-gated feature (ST8), the shell
   * renders a "Hidden by your role" notice instead of the panels unless the
   * user has enabled "Show all tools".
   */
  feature?: Feature;
  component: LazyExoticComponent<ComponentType>;
}

const ProfileCategory = lazy(() =>
  import('./categories/ProfileCategory').then((module) => ({
    default: module.ProfileCategory,
  })),
);
const ProvidersCategory = lazy(() =>
  import('./categories/ProvidersCategory').then((module) => ({
    default: module.ProvidersCategory,
  })),
);
const AgentsCategory = lazy(() =>
  import('./categories/AgentsCategory').then((module) => ({
    default: module.AgentsCategory,
  })),
);
const DeliveryCategory = lazy(() =>
  import('./categories/DeliveryCategory').then((module) => ({
    default: module.DeliveryCategory,
  })),
);
const ReviewCategory = lazy(() =>
  import('./categories/ReviewCategory').then((module) => ({
    default: module.ReviewCategory,
  })),
);
const DevicesCategory = lazy(() =>
  import('./categories/DevicesCategory').then((module) => ({
    default: module.DevicesCategory,
  })),
);
const SyncCategory = lazy(() =>
  import('./categories/SyncCategory').then((module) => ({ default: module.SyncCategory })),
);
const PrivacyCategory = lazy(() =>
  import('./categories/PrivacyCategory').then((module) => ({
    default: module.PrivacyCategory,
  })),
);
const WorkspaceCategory = lazy(() =>
  import('./categories/WorkspaceCategory').then((module) => ({
    default: module.WorkspaceCategory,
  })),
);
const ChatCategory = lazy(() =>
  import('./categories/ChatCategory').then((module) => ({ default: module.ChatCategory })),
);
const UsageCategory = lazy(() =>
  import('./categories/UsageCategory').then((module) => ({ default: module.UsageCategory })),
);

export const SETTINGS_CATEGORIES: SettingsCategoryMeta[] = [
  {
    id: 'profile',
    label: 'Appearance & tools',
    group: 'You',
    description: 'Role, visible tools, theme and shortcuts.',
    icon: UserRound,
    panels: [
      {
        id: 'role',
        title: 'Role',
        description: 'Controls which tools are visible in the sidebar.',
        keywords: ['role', 'developer', 'ba', 'brm', 'design', 'itsm', 'hidden tools'],
      },
      {
        id: 'theme',
        title: 'Theme',
        description: 'Built-in palettes, VS Code imports, custom colors, and theme design.',
        keywords: [
          'theme',
          'dark',
          'light',
          'appearance',
          'colour',
          'color',
          'custom theme',
          'palette',
          'vscode',
          'visual studio code',
          'json',
          'jsonc',
          'import',
          'syntax highlighting',
          'terminal colors',
          'theme designer',
        ],
      },
      {
        id: 'keyboard-shortcuts',
        title: 'Keyboard shortcuts',
        description: 'Change shortcut keys for this device.',
        keywords: ['hotkeys', 'keyboard', 'shortcuts', 'keys'],
      },
    ],
    component: ProfileCategory,
  },
  {
    id: 'chat',
    label: 'Chat',
    group: 'You',
    description: 'How the composer, model picker and chat list behave.',
    icon: MessageSquare,
    panels: [
      {
        id: 'composer-enter',
        title: 'Sending while an agent works',
        description:
          'Choose whether Enter guides the running turn, queues the next one, or adds a line.',
        keywords: ['enter', 'guide', 'steer', 'queue', 'composer', 'keyboard', 'send'],
      },
      {
        id: 'model-picker',
        title: 'Model picker',
        description:
          'Searchable dropdown or a slider with custom provider, model, and reasoning presets.',
        keywords: ['slider', 'dropdown', 'search', 'preset', 'picker'],
      },
      {
        id: 'thread-assist',
        title: 'Chat titles and summaries',
        description: 'Name chats and summarise them in the sidebar.',
        keywords: ['title', 'summary', 'thread', 'thread assistance'],
      },
    ],
    component: ChatCategory,
  },
  {
    id: 'providers',
    label: 'Providers & models',
    group: 'Agents',
    description: 'Your agents, sign-ins and default model.',
    icon: SlidersHorizontal,
    keywords: [
      'ai',
      'llm',
      'model',
      'codex',
      'cursor',
      'devin',
      'antigravity',
      'agy',
      'muse code',
      'meta',
      'openai',
      'azure',
      'llmgateway',
    ],
    panels: [
      {
        id: 'agent-providers',
        title: 'Providers',
        description: 'Check sign-in, change your main agent or add another provider.',
        keywords: [
          'ai connections',
          'codex',
          'cursor',
          'devin',
          'antigravity',
          'agy',
          'muse code',
          'meta',
          'openai',
          'azure',
          'llmgateway',
          'api key',
          'grok build',
          'claude code',
          'login',
          'test connection',
        ],
      },
      {
        id: 'openai-key',
        title: 'OpenAI API key',
        description: 'An optional saved key for the OpenAI API or a Codex worker.',
        keywords: ['api key', 'worker', 'codex', 'cloud'],
      },
      {
        id: 'azure-worker',
        fields: [
          {
            key: 'foundryEndpoint',
            label: 'Resource URL',
            aliases: ['Azure endpoint', 'Foundry URL'],
          },
          { key: 'foundryDeploymentName', label: 'Deployment name' },
          { key: 'foundryApiKey', label: 'Azure API key' },
        ],
        title: 'Azure worker connection',
        description: 'Azure credentials for cloud agents and the theme designer.',
        keywords: ['azure', 'foundry', 'endpoint', 'deployment', 'api key', 'worker'],
      },
      {
        id: 'model',
        title: 'Default model',
        description: 'Model, reasoning effort and agent limit.',
        keywords: ['model', 'reasoning', 'effort', 'threads', 'gpt'],
      },
      {
        id: 'local-model',
        fields: [
          { key: 'ollamaEndpoint', label: 'Ollama endpoint', aliases: ['Ollama URL'] },
          { key: 'ollamaModel', label: 'Ollama model' },
          { key: 'lmStudioEndpoint', label: 'LM Studio endpoint', aliases: ['LM Studio URL'] },
          { key: 'lmStudioModel', label: 'LM Studio model' },
        ],
        title: 'Local model',
        description: 'Route simple prompts through a local model.',
        keywords: ['ollama', 'lm studio', 'apple intelligence', 'local'],
      },
    ],
    credentialKeys: [...PROVIDER_CREDENTIAL_KEYS, ...AZURE_WORKER_CREDENTIAL_KEYS],
    component: ProvidersCategory,
  },
  {
    id: 'agents',
    label: 'Agents & skills',
    group: 'Agents',
    description: 'Skills, MCP servers, custom agents and instructions.',
    icon: Bot,
    keywords: ['ai', 'agents', 'skills', 'mcp', 'codex'],
    panels: [
      {
        id: 'codex-registry',
        title: 'Skills & MCP servers',
        description: 'Skills and tools that Codex can use.',
        keywords: ['skills', 'mcp', 'codex registry'],
      },
      {
        id: 'custom-agents',
        title: 'Custom agents',
        description: 'User-defined agents usable anywhere personas are selected.',
        keywords: ['persona', 'custom agent'],
      },
      {
        id: 'codex-agents-md',
        title: 'Personal Codex instructions',
        description: 'Global AGENTS.md read from your home configuration.',
        keywords: ['agents.md', 'instructions'],
      },
      {
        id: 'mezair-cloud',
        title: 'Cloud workbench',
        description: 'Local Cloud workbench, CLI diagnostics, Cell checks and Lens.',
        keywords: ['mezair cloud cli', 'cloud', 'lens', 'cell'],
      },
    ],
    component: AgentsCategory,
  },
  {
    id: 'usage',
    label: 'Usage',
    group: 'Agents',
    description: 'Plan limits, tokens and cost across your agents.',
    icon: ChartColumn,
    panels: [
      {
        id: 'usage',
        title: 'Usage',
        description: 'Plan limits, tokens, cost and activity for every provider.',
        keywords: [
          'usage',
          'quota',
          'limits',
          'rate limit',
          'tokens',
          'cost',
          'spend',
          'rates',
          'codex usage',
          'claude usage',
        ],
      },
    ],
    component: UsageCategory,
  },
  {
    // ST9 / first-plan S3+4.1: workspace-scoped settings — name, repo
    // management, integration pointers, and the per-workspace chat access
    // default consumed by `useThreadAccess`.
    id: 'workspace',
    label: 'Workspace',
    group: 'Work',
    description: 'Active workspace name, repositories, connections, and chat defaults.',
    icon: Layers,
    keywords: ['workspace', 'repos', 'repositories', 'index', 'access', 'chat access'],
    panels: [
      {
        id: 'workspace',
        title: 'Workspace',
        description: 'Name of the active workspace.',
        keywords: ['workspace', 'name', 'rename'],
      },
      {
        id: 'repositories',
        title: 'Repositories',
        description: 'Repositories in this workspace — add, remove, re-index.',
        keywords: ['repo', 'repository', 'index', 're-index', 'remove', 'forget'],
      },
      {
        id: 'chat-access',
        title: 'Chat access default',
        description: 'Access level new threads in this workspace start with.',
        keywords: ['access', 'sandbox', 'approve', 'read only', 'full access', 'codex mode'],
      },
      {
        id: 'connections',
        title: 'Connections & preferences',
        description: 'Links to the integration panels this workspace uses.',
        keywords: ['work items', 'docs', 'confluence', 'git', 'credentials'],
      },
    ],
    component: WorkspaceCategory,
  },
  {
    id: 'delivery',
    label: 'Integrations',
    group: 'Work',
    description: 'Work items, documentation and Git.',
    icon: FolderGit2,
    keywords: ['connections', 'integrations', 'credentials'],
    panels: [
      {
        id: 'work-items',
        title: 'Work Items',
        description: 'Backlog and issue connections (GitHub Issues, ADO, Linear, Jira).',
        keywords: ['github issues', 'ado', 'azure devops', 'linear', 'jira', 'tickets', 'backlog'],
      },
      {
        id: 'docs',
        title: 'Documentation',
        description: 'Confluence, Notion, and Linear documentation providers.',
        keywords: ['confluence', 'notion', 'linear', 'docs'],
      },
      {
        id: 'git',
        title: 'Git provider',
        description: 'Credentials used to browse and clone remote repositories.',
        keywords: ['github', 'ado', 'clone', 'pat'],
      },
    ],
    credentialKeys: [...WORK_ITEM_CREDENTIAL_KEYS, ...DOCS_CREDENTIAL_KEYS, ...GIT_CREDENTIAL_KEYS],
    component: DeliveryCategory,
  },
  {
    id: 'review',
    label: 'Code review',
    group: 'Work',
    description: 'Rubrics used by code review workflows.',
    icon: ClipboardCheck,
    feature: 'codereview',
    panels: [
      {
        id: 'rubrics',
        title: 'Code review rubrics',
        description: 'Custom review criteria per review mode.',
        keywords: ['rubric', 'review', 'criteria'],
      },
    ],
    component: ReviewCategory,
  },
  {
    id: 'devices',
    label: 'Devices & local setup',
    group: 'This computer',
    description:
      'Manage access to this computer, direct pairings and the default repository folder.',
    icon: MonitorSmartphone,
    panels: [
      {
        id: 'account-device-access',
        title: 'Account device access',
        description:
          'Review requests from signed-in devices and choose what each can do on this computer.',
        keywords: [
          'device',
          'devices',
          'access request',
          'iPhone',
          'Mezair Mobile',
          'phone access',
          'phone approval',
          'connect phone',
          'approve device',
          'approval requested',
          'pending',
          'control',
        ],
      },
      {
        id: 'mobile',
        title: 'Mobile Companion',
        description: 'Pair directly by QR code or manage local connections and Raycast access.',
        keywords: [
          'mobile',
          'raycast',
          'watch',
          'widget',
          'pairing',
          'qr',
          'tailscale',
          'direct pairings',
        ],
      },
      {
        id: 'general',
        title: 'Local repositories',
        description: 'Set the default folder for repositories on this computer.',
        keywords: ['general'],
        fields: [
          {
            key: 'defaultRepoPath',
            label: 'Default repository folder',
            aliases: ['repo path', 'default repo path', 'repository location'],
          },
        ],
      },
    ],
    component: DevicesCategory,
  },
  {
    id: 'sync',
    label: 'Sync & Mesh',
    group: 'This computer',
    description: 'Sync selected workspaces and choose which devices can run jobs.',
    icon: Cloud,
    keywords: ['sync', 'mesh', 'devices', 'environments', 'cloud environments'],
    panels: [
      {
        id: 'sync-mesh',
        title: 'Sync & Mesh',
        description: 'Backend connection, enrolled devices, and cloud environments.',
        keywords: [
          'sync',
          'mesh',
          'environments',
          'devices',
          'security',
          'encrypted sync',
          'end-to-end encryption',
          'recovery code',
          'device vault',
          'pairing',
          'trust',
        ],
      },
      {
        id: 'cloud-agents',
        title: 'Cloud agents',
        description: 'Worker permissions and provider cloud sessions in Chat setup.',
        keywords: [
          'cloud',
          'agents',
          'cursor',
          'grok',
          'grok build cloud',
          'run on',
          'mezair cloud agents',
          'codex cloud',
          'claude code on the web',
          'devin cloud',
          'provider cloud',
          'devin',
          'provider',
          'connection',
        ],
      },
    ],
    component: SyncCategory,
  },
  {
    id: 'privacy',
    label: 'Privacy & system',
    group: 'This computer',
    description: 'Background work, saved credentials, reporting and setup.',
    icon: ShieldCheck,
    panels: [
      {
        id: 'background-work',
        title: 'Background work',
        description: 'Run scheduled work and factories after quitting Mezair.',
        keywords: [
          'daemon',
          'login',
          'quit',
          'watchtower',
          'automations',
          'dojo',
          'factory',
          'restart',
        ],
      },
      {
        id: 'credential-storage',
        title: 'Credential storage',
        description: 'Keychain, encrypted vault and saved key access.',
        keywords: ['credentials', 'keychain', 'vault', 'passphrase', 'keys', 'tokens', 'locked'],
      },
      {
        id: 'telemetry',
        title: 'Help improve Mezair',
        description: 'Optional crash reports and anonymous usage statistics.',
        keywords: ['telemetry', 'crash', 'sentry', 'privacy', 'analytics', 'posthog', 'statistics'],
      },
      {
        id: 'reset',
        title: 'First-run setup',
        description: 'Preview the welcome screens or reset them.',
        keywords: ['reset onboarding', 'preview onboarding', 'welcome', 'setup', 'danger'],
      },
    ],
    component: PrivacyCategory,
  },
];

/** The categories in display order, split under their headings. */
export const SETTINGS_GROUPS = [...new Set(SETTINGS_CATEGORIES.map(({ group }) => group))].map(
  (label) => ({
    label,
    categories: SETTINGS_CATEGORIES.filter(({ group }) => group === label),
  }),
);

/** Categories that were split or merged, kept so saved links still work. */
const CATEGORY_ALIASES: Record<string, string> = {
  ai: 'providers',
  danger: 'privacy',
};

export function getSettingsCategory(id: string): SettingsCategoryMeta | undefined {
  return SETTINGS_CATEGORIES.find((category) => category.id === id);
}

export function resolveSettingsCategoryId(id: string | undefined): string | undefined {
  if (!id) return undefined;
  if (getSettingsCategory(id)) return id;
  const alias = CATEGORY_ALIASES[id];
  return alias && getSettingsCategory(alias) ? alias : undefined;
}

/** Panels that moved to another category, keyed by their previous `category#panel` address. */
const MOVED_PANELS: Record<string, { category: string; panel: string }> = {
  'providers#model-picker': { category: 'chat', panel: 'model-picker' },
  'providers#composer-enter': { category: 'chat', panel: 'composer-enter' },
  'providers#thread-assist': { category: 'chat', panel: 'thread-assist' },
  'agents#codex-usage': { category: 'usage', panel: 'usage' },
};

export function resolveMovedPanel(
  category: string | undefined,
  panel: string | undefined,
): { category: string; panel: string } | undefined {
  return category && panel ? MOVED_PANELS[`${category}#${panel}`] : undefined;
}
