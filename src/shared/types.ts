export const DEFAULT_MAX_WORDS = 800;
export const DEFAULT_PORT = 4721;
export const MIN_MAX_WORDS = 50;
export const MAX_MAX_WORDS = 5000;

export type PlannerKind = "openspec" | "none";

export interface JotConfig {
  maxWords: number;
  port: number;
  /** Planning tool shown alongside jots. Defaults to OpenSpec. */
  planner: PlannerKind;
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

export interface PlanSummary {
  name: string;
  title: string;
  excerpt: string;
  tasksDone: number;
  tasksTotal: number;
  artifacts: PlanArtifact[];
  updatedAt: string;
  /** Jot slugs that link to this plan (either direction). */
  sourceJots: string[];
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
