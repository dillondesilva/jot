import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import type {
  JotSummary,
  OpenSpecFile,
  PlanArtifact,
  PlannerStatus,
  PlanSummary,
  SpecSummary,
  ValidationResult,
} from "../shared/types.js";
import type { ProjectPaths } from "./project.js";
import { writeFileAtomic } from "./safeWrite.js";

const require = createRequire(import.meta.url);

export const OPENSPEC_DIR_NAME = "openspec";
const CHANGE_NAME_REGEX = /^[a-z0-9][a-z0-9-]{0,79}$/;
const EDITABLE_EXTENSIONS = new Set([".md", ".yaml", ".yml"]);
const STANDARD_ARTIFACTS: { file: string; kind: PlanArtifact["kind"] }[] = [
  { file: "proposal.md", kind: "proposal" },
  { file: "design.md", kind: "design" },
  { file: "tasks.md", kind: "tasks" },
];

export function openspecDir(paths: ProjectPaths): string {
  return path.join(paths.projectRoot, OPENSPEC_DIR_NAME);
}

/* ---------------- CLI resolution ---------------- */

/** True inside the jot desktop app, where `process.execPath` is Electron, not node. */
const isElectron = Boolean(process.versions.electron);

export interface OpenSpecCli {
  /** Executable to spawn (`node` when using the bundled package). */
  command: string;
  /** Args to prepend (the bundled bin script path). */
  prefixArgs: string[];
  /** Directory to prepend to PATH so `openspec` works in the terminal. */
  binDir: string | null;
}

function findOnPath(name: string): string | null {
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const exts = process.platform === "win32" ? [".cmd", ".exe", ""] : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext);
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        // keep looking
      }
    }
  }
  return null;
}

let cachedCli: OpenSpecCli | null | undefined;

/**
 * Path to the `openspec` bin script of the copy installed as jot's dependency.
 * The package's `exports` map hides package.json, so resolve its entry point
 * and walk up to the package root.
 */
export function resolveBundledOpenSpecBin(): string | null {
  try {
    let dir = path.dirname(require.resolve("@fission-ai/openspec"));
    for (let i = 0; i < 6; i++) {
      const pkgJsonPath = path.join(dir, "package.json");
      if (fs.existsSync(pkgJsonPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8")) as {
          name?: string;
          bin?: string | Record<string, string>;
        };
        if (pkg.name === "@fission-ai/openspec") {
          const binRel = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.openspec;
          return binRel ? path.resolve(dir, binRel) : null;
        }
      }
      dir = path.dirname(dir);
    }
  } catch {
    // not installed
  }
  return null;
}

/**
 * Prefers a globally installed `openspec`, falling back to the copy bundled
 * as a dependency of jot (so `npm i -g jot-cli` brings OpenSpec along).
 */
export function resolveOpenSpecCli(): OpenSpecCli | null {
  if (cachedCli !== undefined) return cachedCli;
  const onPath = findOnPath("openspec");
  if (onPath) {
    cachedCli = { command: onPath, prefixArgs: [], binDir: null };
    return cachedCli;
  }
  const binPath = resolveBundledOpenSpecBin();
  if (binPath) {
    // node_modules/.bin next to the package, when npm created it
    const dotBin = path.resolve(path.dirname(binPath), "..", "..", "..", ".bin");
    cachedCli = {
      // Under Electron this is the app binary, run in Node mode (see runOpenSpec)
      command: process.execPath,
      prefixArgs: [binPath],
      // npm's .bin shims need a system `node`; the desktop app provides its own shim instead
      binDir: !isElectron && fs.existsSync(path.join(dotBin, "openspec")) ? dotBin : null,
    };
    return cachedCli;
  }
  cachedCli = null;
  return cachedCli;
}

export function runOpenSpec(
  args: string[],
  cwd: string,
  timeoutMs = 60_000
): Promise<{ code: number; stdout: string; stderr: string }> {
  const cli = resolveOpenSpecCli();
  if (!cli) {
    return Promise.reject(new Error("OpenSpec is not installed. Run `npm i -g @fission-ai/openspec`."));
  }
  return new Promise((resolve) => {
    execFile(
      cli.command,
      [...cli.prefixArgs, ...args],
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        env: {
          ...process.env,
          NO_COLOR: "1",
          FORCE_COLOR: "0",
          CI: "1",
          ...(isElectron && cli.command === process.execPath ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
        },
      },
      (err, stdout, stderr) => {
        const code = err && typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === "number"
          ? ((err as unknown as { code: number }).code)
          : err
            ? 1
            : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      }
    );
  });
}

let cachedVersion: string | null | undefined;

async function openSpecVersion(cwd: string): Promise<string | null> {
  if (cachedVersion !== undefined) return cachedVersion;
  try {
    const res = await runOpenSpec(["--version"], cwd, 15_000);
    cachedVersion = res.code === 0 ? res.stdout.trim().split(/\s+/).pop() ?? null : null;
  } catch {
    cachedVersion = null;
  }
  return cachedVersion;
}

export async function getPlannerStatus(
  paths: ProjectPaths,
  planner: "openspec" | "none"
): Promise<PlannerStatus> {
  const dir = openspecDir(paths);
  const installed = resolveOpenSpecCli() !== null;
  return {
    planner,
    installed,
    version: installed ? await openSpecVersion(paths.projectRoot) : null,
    initialized: fs.existsSync(dir) && fs.statSync(dir).isDirectory(),
    openspecDir: dir,
  };
}

/* ---------------- safe file access inside openspec/ ---------------- */

/** Resolves a path relative to openspec/, rejecting traversal and non-text files. */
export function resolveOpenSpecPath(paths: ProjectPaths, relPath: string): string {
  if (typeof relPath !== "string" || !relPath || relPath.includes("\0")) {
    throw new Error("A file path is required.");
  }
  const normalized = path.posix.normalize(relPath.replace(/\\/g, "/"));
  if (normalized.startsWith("../") || normalized === ".." || path.posix.isAbsolute(normalized)) {
    throw new Error("Path must stay inside openspec/.");
  }
  if (normalized.split("/").some((seg) => seg.startsWith(".") && seg !== ".openspec.yaml")) {
    throw new Error("Hidden paths are not editable.");
  }
  if (!EDITABLE_EXTENSIONS.has(path.extname(normalized))) {
    throw new Error("Only Markdown and YAML files can be edited.");
  }
  const base = path.resolve(openspecDir(paths));
  const target = path.resolve(base, normalized);
  if (!target.startsWith(base + path.sep)) {
    throw new Error("Path must stay inside openspec/.");
  }
  // Follow symlinks: the real file must still live inside openspec/
  if (fs.existsSync(target)) {
    const real = fs.realpathSync(target);
    if (!real.startsWith(fs.realpathSync(base) + path.sep)) {
      throw new Error("Path must stay inside openspec/.");
    }
  }
  return target;
}

export function readOpenSpecFile(paths: ProjectPaths, relPath: string): OpenSpecFile {
  const target = resolveOpenSpecPath(paths, relPath);
  if (!fs.existsSync(target)) {
    // Standard artifacts that haven't been written yet open as empty files
    return { path: relPath, content: "", updatedAt: "" };
  }
  return {
    path: relPath,
    content: fs.readFileSync(target, "utf8"),
    updatedAt: fs.statSync(target).mtime.toISOString(),
  };
}

export function writeOpenSpecFile(paths: ProjectPaths, relPath: string, content: string): OpenSpecFile {
  if (!fs.existsSync(openspecDir(paths))) {
    throw new Error("OpenSpec is not set up in this project yet.");
  }
  const target = resolveOpenSpecPath(paths, relPath);
  // Archived changes are the record of what shipped: never rewrite them from jot
  const normalized = path.posix.normalize(relPath.replace(/\\/g, "/"));
  if (normalized.startsWith("changes/archive/")) {
    throw new Error("Archived changes are read-only.");
  }
  if (Buffer.byteLength(content, "utf8") > 2 * 1024 * 1024) {
    throw new Error("File is too large (2 MB max).");
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  writeFileAtomic(target, content, "utf8");
  return readOpenSpecFile(paths, relPath);
}

/* ---------------- listing plans & specs ---------------- */

function walkMarkdown(dir: string, base: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkMarkdown(full, base, out);
    else if (entry.isFile() && entry.name.endsWith(".md")) out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out;
}

function humanize(name: string): string {
  const words = name.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function headingTitle(markdown: string): string | null {
  const heading = markdown.match(/^#\s+(.+)$/m)?.[1]?.trim();
  if (!heading) return null;
  const stripped = heading.replace(/^(change|proposal|spec(ification)?)\s*[:\-–—]\s*/i, "").trim();
  // The stock template heading is just "Proposal"; that's not a useful title
  if (!stripped || /^(proposal|spec(ification)?)$/i.test(stripped)) return null;
  return stripped;
}

function sectionExcerpt(markdown: string, heading: string): string {
  const re = new RegExp(`^##\\s+${heading}\\s*$([\\s\\S]*?)(?=^##\\s|$(?![\\s\\S]))`, "mi");
  const section = markdown.match(re)?.[1] ?? "";
  const plain = section
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/[#*_`>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > 160 ? `${plain.slice(0, 157)}...` : plain;
}

export function countTasks(markdown: string): { done: number; total: number } {
  const done = (markdown.match(/^\s*[-*]\s+\[[xX]\]/gm) ?? []).length;
  const open = (markdown.match(/^\s*[-*]\s+\[ \]/gm) ?? []).length;
  return { done, total: done + open };
}

const JOT_MENTION_REGEX = /jots\/([a-z0-9][a-z0-9-_]{0,79})\.md/g;

const ARCHIVE_DIR_REGEX = /^(\d{4}-\d{2}-\d{2})-(.+)$/;

/** `created: 2026-01-31` from a change's .openspec.yaml. */
function readCreatedDate(dir: string): string | null {
  const meta = path.join(dir, ".openspec.yaml");
  if (!fs.existsSync(meta)) return null;
  const created = fs.readFileSync(meta, "utf8").match(/^created:\s*["']?(\d{4}-\d{2}-\d{2})/m)?.[1];
  return created ?? null;
}

function readChange(
  dir: string,
  id: string,
  name: string,
  archivedAt: string | null,
  jots: JotSummary[]
): PlanSummary {
  const jotSlugs = new Set(jots.map((j) => j.slug));
  const rel = (f: string) => `changes/${id}/${f}`;

  const artifacts: PlanArtifact[] = STANDARD_ARTIFACTS.map(({ file, kind }) => ({
    path: rel(file),
    label: file,
    kind,
  }));
  const specFiles = walkMarkdown(path.join(dir, "specs"), dir);
  for (const f of specFiles) {
    artifacts.push({ path: rel(f), label: f, kind: "spec" });
  }
  const otherFiles = walkMarkdown(dir, dir).filter(
    (f) => !f.startsWith("specs/") && !STANDARD_ARTIFACTS.some((a) => a.file === f)
  );
  for (const f of otherFiles) {
    artifacts.push({ path: rel(f), label: f, kind: "other" });
  }

  const read = (f: string) => {
    const p = path.join(dir, f);
    return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : "";
  };
  const proposal = read("proposal.md");
  const tasks = countTasks(read("tasks.md"));

  const dirStat = fs.statSync(dir);
  let updatedAt = dirStat.mtime.getTime();
  const sourceJots = new Set<string>();
  for (const f of [...STANDARD_ARTIFACTS.map((a) => a.file), ...specFiles, ...otherFiles]) {
    const p = path.join(dir, f);
    if (!fs.existsSync(p)) continue;
    updatedAt = Math.max(updatedAt, fs.statSync(p).mtime.getTime());
    for (const m of fs.readFileSync(p, "utf8").matchAll(JOT_MENTION_REGEX)) {
      if (jotSlugs.has(m[1])) sourceJots.add(m[1]);
    }
  }
  for (const jot of jots) {
    if (jot.plans.includes(name)) sourceJots.add(jot.slug);
  }

  const status: PlanSummary["status"] = archivedAt
    ? "archived"
    : tasks.total > 0 && tasks.done === tasks.total
      ? "done"
      : tasks.done > 0
        ? "in-progress"
        : "proposed";

  return {
    id,
    name,
    status,
    createdAt: readCreatedDate(dir) ?? new Date(dirStat.birthtimeMs || dirStat.mtimeMs).toISOString().slice(0, 10),
    archivedAt,
    title: headingTitle(proposal) ?? humanize(name),
    excerpt: sectionExcerpt(proposal, "Why"),
    tasksDone: tasks.done,
    tasksTotal: tasks.total,
    artifacts,
    capabilities: specFiles
      .filter((f) => f.endsWith("/spec.md"))
      .map((f) => f.slice("specs/".length, -"/spec.md".length)),
    updatedAt: new Date(updatedAt).toISOString(),
    sourceJots: [...sourceJots],
  };
}

/** Active changes, then archived ones (`changes/archive/<date>-<name>`), newest first. */
export function listPlans(paths: ProjectPaths, jots: JotSummary[]): PlanSummary[] {
  const changesDir = path.join(openspecDir(paths), "changes");
  if (!fs.existsSync(changesDir)) return [];
  const active: PlanSummary[] = [];
  const archived: PlanSummary[] = [];

  for (const entry of fs.readdirSync(changesDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === "archive" || entry.name.startsWith(".")) continue;
    active.push(readChange(path.join(changesDir, entry.name), entry.name, entry.name, null, jots));
  }

  const archiveDir = path.join(changesDir, "archive");
  if (fs.existsSync(archiveDir)) {
    for (const entry of fs.readdirSync(archiveDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const match = entry.name.match(ARCHIVE_DIR_REGEX);
      const name = match ? match[2] : entry.name;
      const archivedAt = match
        ? match[1]
        : fs.statSync(path.join(archiveDir, entry.name)).mtime.toISOString().slice(0, 10);
      archived.push(readChange(path.join(archiveDir, entry.name), `archive/${entry.name}`, name, archivedAt, jots));
    }
  }

  active.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  archived.sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? ""));
  return [...active, ...archived];
}

export function listSpecs(paths: ProjectPaths): SpecSummary[] {
  const specsDir = path.join(openspecDir(paths), "specs");
  return walkMarkdown(specsDir, specsDir)
    .filter((f) => f.endsWith("/spec.md"))
    .map((f) => {
      const full = path.join(specsDir, f);
      const name = f.slice(0, -"/spec.md".length);
      return {
        name,
        path: `specs/${f}`,
        title: headingTitle(fs.readFileSync(full, "utf8")) ?? humanize(name.split("/").pop() ?? name),
        updatedAt: fs.statSync(full).mtime.toISOString(),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Adds plan links to jot summaries in both directions: the jot's own
 * `plans:` frontmatter plus any plan whose artifacts mention `jots/<slug>.md`.
 */
export function withPlanLinks(jots: JotSummary[], plans: PlanSummary[]): JotSummary[] {
  return jots.map((jot) => {
    const linked = new Set(jot.plans);
    for (const plan of plans) {
      if (plan.sourceJots.includes(jot.slug)) linked.add(plan.name);
    }
    return { ...jot, plans: [...linked] };
  });
}

/* ---------------- mutations via the CLI ---------------- */

export async function initOpenSpec(paths: ProjectPaths): Promise<string> {
  // Set up OpenSpec's workflows for OpenCode and Cursor too when they're installed
  const tools = [
    "claude",
    ...(findOnPathSimple("opencode") ? ["opencode"] : []),
    ...(findOnPathSimple("agent") || findOnPathSimple("cursor-agent") ? ["cursor"] : []),
  ].join(",");
  const res = await runOpenSpec(["init", "--tools", tools, "--no-animation", paths.projectRoot], paths.projectRoot, 120_000);
  const output = `${res.stdout}\n${res.stderr}`.trim();
  if (res.code !== 0 || !fs.existsSync(openspecDir(paths))) {
    throw new Error(output || "openspec init failed.");
  }
  return output;
}

function proposalStub(name: string, sourceJot?: { slug: string; title: string }): string {
  const source = sourceJot
    ? `\n> Source jot: [${sourceJot.title}](../../../jots/${sourceJot.slug}.md) (\`jots/${sourceJot.slug}.md\`)\n`
    : "";
  return `# ${humanize(name)}
${source}
## Why

<!-- What problem does this solve? Why now? -->

## What Changes

-

## Capabilities

### New Capabilities

- \`<capability-path>\`: <what this capability covers>

### Modified Capabilities

## Impact

<!-- Affected code, APIs, dependencies -->
`;
}

const TASKS_STUB = `# Tasks

## 1. Implementation

- [ ] 1.1
`;

export async function createPlan(
  paths: ProjectPaths,
  name: string,
  sourceJot?: { slug: string; title: string }
): Promise<void> {
  if (!CHANGE_NAME_REGEX.test(name)) {
    throw new Error("Use a kebab-case change name, e.g. add-rate-limiter.");
  }
  if (!fs.existsSync(openspecDir(paths))) {
    throw new Error("OpenSpec is not set up in this project yet.");
  }
  const dir = path.join(openspecDir(paths), "changes", name);
  if (fs.existsSync(dir)) {
    throw new Error(`A change named "${name}" already exists.`);
  }

  if (resolveOpenSpecCli()) {
    const res = await runOpenSpec(["new", "change", name], paths.projectRoot);
    if (res.code !== 0 && !fs.existsSync(dir)) {
      throw new Error(`${res.stdout}\n${res.stderr}`.trim() || "openspec new change failed.");
    }
  }
  fs.mkdirSync(dir, { recursive: true });

  const proposalPath = path.join(dir, "proposal.md");
  if (!fs.existsSync(proposalPath)) writeFileAtomic(proposalPath, proposalStub(name, sourceJot), "utf8");
  const tasksPath = path.join(dir, "tasks.md");
  if (!fs.existsSync(tasksPath)) writeFileAtomic(tasksPath, TASKS_STUB, "utf8");
}

export async function validatePlan(paths: ProjectPaths, name: string): Promise<ValidationResult> {
  if (!CHANGE_NAME_REGEX.test(name)) throw new Error("Invalid change name.");
  const res = await runOpenSpec(["validate", name, "--type", "change", "--json", "--no-interactive"], paths.projectRoot);
  try {
    const json = JSON.parse(res.stdout) as {
      items?: { valid: boolean; issues?: { level: string; path?: string; message: string }[] }[];
    };
    const item = json.items?.[0];
    if (item) {
      const output = (item.issues ?? [])
        .map((i) => `${i.level}${i.path && i.path !== "file" ? ` (${i.path})` : ""}: ${i.message}`)
        .join("\n");
      return { ok: item.valid, output: output || (item.valid ? "Change is valid." : "") };
    }
  } catch {
    // fall through to raw output
  }
  return { ok: res.code === 0, output: `${res.stdout}\n${res.stderr}`.trim() };
}

function findOnPathSimple(command: string): boolean {
  const exts = process.platform === "win32" ? [".exe", ".cmd", ""] : [""];
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    for (const ext of exts) {
      if (dir && fs.existsSync(path.join(dir, command + ext))) return true;
    }
  }
  return false;
}
