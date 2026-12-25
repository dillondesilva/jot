export const DEFAULT_PORT = 4721;

export type PlannerKind = "openspec" | "none";
/** Which coding agent jot drives: the agent terminals, the Attach and Plan buttons, and @jotai. "auto" picks one that's installed. */
export type AgentSetting = "auto" | "claude" | "opencode" | "cursor";
export type AgentKind = "claude" | "opencode" | "cursor";
export const AGENT_SETTINGS: readonly AgentSetting[] = ["auto", "claude", "opencode", "cursor"];
export const AGENT_NAMES: Record<AgentKind, string> = { claude: "Claude Code", opencode: "OpenCode", cursor: "Cursor" };

/** A model id for `--model`: empty (the agent's default) or e.g. `openrouter/anthropic/claude-sonnet-4.5`. */
export function isValidModel(value: string): boolean {
  return value === "" || (value.length <= 200 && /^[\w.:/@+-]+$/.test(value));
}

/** The config key holding each agent's model (Claude Code has none: it picks its own). */
export const MODEL_KEYS = { opencode: "opencodeModel", cursor: "cursorModel" } as const;
export type ModelKey = (typeof MODEL_KEYS)[keyof typeof MODEL_KEYS];

export function isAgentSetting(value: unknown): value is AgentSetting {
  return typeof value === "string" && (AGENT_SETTINGS as readonly string[]).includes(value);
}

export interface AgentStatus {
  /** The agent jot uses right now (the setting, with "auto" resolved). */
  active: AgentKind;
  setting: AgentSetting;
  claude: { installed: boolean };
  opencode: { installed: boolean };
  /** Cursor's CLI agent (`agent`, formerly `cursor-agent`). */
  cursor: { installed: boolean };
  /** The model the active agent is set to use (OpenCode or Cursor only), if one is set. */
  model?: string;
}

export interface JotConfig {
  port: number;
  /** Planning tool shown alongside jots. Defaults to OpenSpec. */
  planner: PlannerKind;
  agent: AgentSetting;
  /**
   * Model for OpenCode, passed as `--model`: `provider/model`, e.g.
   * `openrouter/anthropic/claude-sonnet-4.5` for OpenRouter. Empty means OpenCode's default.
   */
  opencodeModel: string;
  /** Model for Cursor's agent, passed as `--model` (e.g. `sonnet-4.5`). Empty means Cursor's default. */
  cursorModel: string;
}

export interface JotConfigResponse {
  effective: JotConfig;
  system: Partial<JotConfig>;
  project: Partial<JotConfig>;
  projectRoot: string;
  jotsDir: string;
  skillInstalled: boolean;
}

export interface JotSummary {
  slug: string;
  title: string;
  excerpt: string;
  wordCount: number;
  createdAt: string;
  updatedAt: string;
  diagrams: string[];
  images: string[];
  /** OpenSpec change names linked from this jot (frontmatter `plans:` + mentions in plans). */
  plans: string[];
  /** Targets of `[[wiki-links]]` in the body, as written (resolve with resolveJotLink). */
  links: string[];
}

export interface JotDocument extends JotSummary {
  body: string;
}

export interface SaveJotPayload {
  slug?: string;
  title: string;
  body: string;
}

export interface DiagramSummary {
  name: string;
  hasSvg: boolean;
  updatedAt: string;
}

export interface SaveDiagramPayload {
  name?: string;
  /** First save of a new diagram: pick a free name instead of overwriting. */
  create?: boolean;
  sceneJson: string;
  svg: string;
}

export interface InitResult {
  status: "created" | "already_exists";
  projectRoot: string;
  jotsDir: string;
  diagramsDir: string;
  assetsDir: string;
  configPath: string;
  skillPath: string;
  createdPaths: string[];
}

/* ---------- OpenSpec planning layer ---------- */

export type PlanArtifactKind = "proposal" | "design" | "tasks" | "spec" | "other";

export interface PlanArtifact {
  /** Path relative to the openspec/ root, e.g. `changes/add-auth/tasks.md`. */
  path: string;
  /** Short label for tabs, e.g. `proposal.md` or `specs/auth/spec.md`. */
  label: string;
  kind: PlanArtifactKind;
}

/**
 * Where a plan is in its life, derived from its files:
 * proposed (no tasks ticked) → in-progress → done (all tasks ticked) → archived.
 */
export type PlanStatus = "proposed" | "in-progress" | "done" | "archived";

export interface PlanSummary {
  /** Unique key: the folder under openspec/changes (`add-x` or `archive/2026-01-31-add-x`). */
  id: string;
  /** The change name (`add-x`), also for archived changes. */
  name: string;
  status: PlanStatus;
  /** YYYY-MM-DD the change was proposed: `.openspec.yaml` `created:`, else the folder's creation time. */
  createdAt: string;
  /** YYYY-MM-DD the change was archived (from the archive folder name). */
  archivedAt: string | null;
  title: string;
  excerpt: string;
  tasksDone: number;
  tasksTotal: number;
  artifacts: PlanArtifact[];
  updatedAt: string;
  /** Jot slugs that link to this plan (either direction). */
  sourceJots: string[];
  /** Spec capabilities this change edits (from its `specs/<capability>/spec.md` deltas). */
  capabilities: string[];
  /** Set while the plan is being built in its own git worktree; task progress is read from there. */
  worktree?: { path: string; branch: string };
}

export interface SpecSummary {
  /** Capability path relative to openspec/specs, e.g. `auth` or `identity/auth`. */
  name: string;
  path: string;
  title: string;
  updatedAt: string;
}

export interface PlannerStatus {
  /** Planner configured for this project (`openspec`, or `none` to hide plans). */
  planner: PlannerKind;
  installed: boolean;
  version: string | null;
  /** True when `openspec/` exists at the project root. */
  initialized: boolean;
  openspecDir: string;
}

export interface PlansResponse {
  status: PlannerStatus;
  plans: PlanSummary[];
  specs: SpecSummary[];
}

export interface OpenSpecFile {
  path: string;
  content: string;
  updatedAt: string;
}

export interface ValidationResult {
  ok: boolean;
  output: string;
}

/** Server-sent workspace change event (from the file watcher). */
export interface WorkspaceEvent {
  scope: "jots" | "diagrams" | "assets" | "plans";
  path: string;
}

/* ---------------- git snapshots ---------------- */

export interface SnapshotChange {
  /** Path relative to the project, e.g. `jots/api-rate-limiter.md`. */
  path: string;
  kind: "added" | "modified" | "deleted";
}

export interface SnapshotCommit {
  hash: string;
  /** ISO date. */
  date: string;
  message: string;
}

export interface SnapshotStatus {
  /** git is installed. */
  gitInstalled: boolean;
  /** The project is inside a git repository. */
  repo: boolean;
  branch: string | null;
  /** A merge, rebase, cherry-pick or revert in progress blocks snapshots. */
  busy: string | null;
  /** Unsnapshotted changes in jots/ and openspec/. */
  changes: SnapshotChange[];
  last: SnapshotCommit | null;
  /** The repository has a remote to push to. */
  canPush: boolean;
  /** Snapshots not pushed yet (0 when there is no upstream). */
  ahead: number;
}

export interface SnapshotResult {
  commit: SnapshotCommit | null;
  pushed: boolean;
  /** Set when the commit worked but the push didn't. */
  pushError: string | null;
  status: SnapshotStatus;
}

/** A file from the project opened in the read-only code viewer. */
export interface CodeFile {
  /** Path shown to the user: relative to the project (or `<change>/…` in a plan's worktree). */
  path: string;
  absPath: string;
  size: number;
  /** text and notebook come with content; an image is fetched from /api/code/raw. */
  kind: "text" | "notebook" | "image" | "binary" | "too-large";
  content?: string;
}
