import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { JotSummary } from "../shared/types.js";
import type { ProjectPaths } from "./project.js";
import { extractReferencedDiagrams, extractReferencedImages } from "../shared/wordCount.js";

/**
 * Each plan is built in its own git worktree on a `jot/<change>` branch, next to
 * the project (`../<repo>-worktrees/<change>`), so several agents can work on
 * different plans at once without touching each other's files or your checkout.
 */

export interface PlanWorktree {
  /** The project folder inside the worktree (the worktree root, or a subfolder if jots/ isn't at the repo root). */
  projectDir: string;
  /** The worktree's root folder. */
  root: string;
  branch: string;
}

interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

function git(cwd: string, args: string[]): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      "git",
      args,
      { cwd, timeout: 60_000, maxBuffer: 10 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } },
      (err, stdout, stderr) => {
        const errCode = (err as { code?: unknown } | null)?.code;
        if (errCode === "ENOENT") return resolve({ code: 127, stdout: "", stderr: "git isn't installed." });
        resolve({ code: !err ? 0 : typeof errCode === "number" ? errCode : 1, stdout: String(stdout), stderr: String(stderr) });
      }
    );
  });
}

const CHANGE_NAME = /^[a-z0-9][a-z0-9._-]*$/i;

export function planBranch(change: string): string {
  return `jot/${change}`;
}

/** The repository's top folder, or null when the project isn't in a git repository. */
export async function gitTopLevel(cwd: string): Promise<string | null> {
  const res = await git(cwd, ["rev-parse", "--show-toplevel"]);
  return res.code === 0 ? path.resolve(res.stdout.trim()) : null;
}

/** Every worktree of the repository, from `git worktree list --porcelain`. */
export async function listWorktrees(cwd: string): Promise<{ root: string; branch: string | null }[]> {
  const res = await git(cwd, ["worktree", "list", "--porcelain"]);
  if (res.code !== 0) return [];
  const list: { root: string; branch: string | null }[] = [];
  for (const block of res.stdout.split(/\n\s*\n/)) {
    const root = block.match(/^worktree (.+)$/m)?.[1];
    if (!root) continue;
    const branch = block.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? null;
    list.push({ root: path.resolve(root), branch });
  }
  return list;
}

/** Worktrees jot made for plans, keyed by change name. */
export async function planWorktrees(paths: ProjectPaths): Promise<Map<string, PlanWorktree>> {
  const top = await gitTopLevel(paths.projectRoot);
  const map = new Map<string, PlanWorktree>();
  if (!top) return map;
  const rel = path.relative(top, paths.projectRoot);
  for (const wt of await listWorktrees(top)) {
    if (!wt.branch?.startsWith("jot/") || wt.root === top) continue;
    const change = wt.branch.slice("jot/".length);
    map.set(change, { root: wt.root, projectDir: path.join(wt.root, rel), branch: wt.branch });
  }
  return map;
}

/** True when `dir` is inside one of the repository's worktrees (so a terminal may start there). */
export async function isWorktreeDir(paths: ProjectPaths, dir: string): Promise<boolean> {
  const resolved = path.resolve(dir);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) return false;
  const top = await gitTopLevel(paths.projectRoot);
  if (!top) return false;
  return (await listWorktrees(top)).some(
    (wt) => resolved === wt.root || resolved.startsWith(wt.root + path.sep)
  );
}

/** Copies a file or folder into the worktree when the worktree doesn't have it yet (e.g. a plan not committed yet). */
function copyIfMissing(from: string, to: string): void {
  if (!fs.existsSync(from) || fs.existsSync(to)) return;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true, errorOnExist: false, force: false });
}

/**
 * Makes (or finds) the worktree for an active OpenSpec change and makes sure it
 * holds the plan and the jots it came from, even if they aren't committed yet.
 */
export async function startPlanWorktree(
  paths: ProjectPaths,
  change: string,
  jots: JotSummary[]
): Promise<PlanWorktree & { created: boolean }> {
  if (!CHANGE_NAME.test(change)) throw new Error(`"${change}" isn't a valid change name.`);
  const changeDir = path.join(paths.projectRoot, "openspec", "changes", change);
  if (!fs.existsSync(changeDir)) throw new Error(`There's no active OpenSpec change called "${change}".`);

  const top = await gitTopLevel(paths.projectRoot);
  if (!top) {
    throw new Error(
      "Applying a plan builds it on its own branch, so the project needs to be a git repository. Run `git init` and make a first commit, then try again."
    );
  }
  if ((await git(top, ["rev-parse", "--verify", "HEAD"])).code !== 0) {
    throw new Error("The repository has no commits yet. Make a first commit, then apply the plan.");
  }

  const branch = planBranch(change);
  const rel = path.relative(top, paths.projectRoot);
  let root: string | undefined = (await listWorktrees(top)).find((wt) => wt.branch === branch)?.root;
  let created = false;

  if (!root) {
    root = path.join(path.dirname(top), `${path.basename(top)}-worktrees`, change);
    if (fs.existsSync(root) && fs.readdirSync(root).length > 0) {
      throw new Error(`${root} already exists and isn't the worktree for this plan. Move it away, then try again.`);
    }
    fs.mkdirSync(path.dirname(root), { recursive: true });
    const branchExists = (await git(top, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).code === 0;
    const res = await git(
      top,
      branchExists ? ["worktree", "add", root, branch] : ["worktree", "add", "-b", branch, root, "HEAD"]
    );
    if (res.code !== 0) throw new Error(`Couldn't create the worktree: ${(res.stderr || res.stdout).trim()}`);
    created = true;
  }

  const projectDir = path.join(root, rel);
  const inWorktree = (p: string) => path.join(projectDir, path.relative(paths.projectRoot, p));

  // The plan, its source jots (with their diagrams and images) and jot's skills
  copyIfMissing(changeDir, inWorktree(changeDir));
  const sources = jots.filter((j) => j.plans.includes(change));
  const proposal = path.join(changeDir, "proposal.md");
  const mentioned = fs.existsSync(proposal) ? fs.readFileSync(proposal, "utf8") : "";
  for (const jot of jots) {
    if (mentioned.includes(`jots/${jot.slug}.md`) && !sources.includes(jot)) sources.push(jot);
  }
  for (const jot of sources) {
    const file = path.join(paths.jotsDir, `${jot.slug}.md`);
    copyIfMissing(file, inWorktree(file));
    const body = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    for (const d of extractReferencedDiagrams(body)) {
      for (const ext of [".excalidraw", ".svg"]) {
        const f = path.join(paths.diagramsDir, d + ext);
        copyIfMissing(f, inWorktree(f));
      }
    }
    for (const img of extractReferencedImages(body)) {
      const f = path.join(paths.assetsDir, path.basename(img));
      copyIfMissing(f, inWorktree(f));
    }
  }
  // Skills for every agent (Claude Code, OpenCode, Cursor), in case they aren't committed
  for (const agentDir of [".claude", ".opencode", ".cursor"]) {
    const skillsDir = path.join(paths.projectRoot, agentDir, "skills");
    if (!fs.existsSync(skillsDir)) continue;
    for (const name of fs.readdirSync(skillsDir)) {
      if (name.startsWith("jot-") || name.startsWith("openspec-")) {
        copyIfMissing(path.join(skillsDir, name), inWorktree(path.join(skillsDir, name)));
      }
    }
  }

  return { root, projectDir, branch, created };
}

/** Removes a plan's worktree (keeping its branch). Refuses if it has uncommitted changes. */
export async function removePlanWorktree(paths: ProjectPaths, change: string): Promise<boolean> {
  const wt = (await planWorktrees(paths)).get(change);
  if (!wt) return false;
  const top = (await gitTopLevel(paths.projectRoot)) ?? paths.projectRoot;
  const res = await git(top, ["worktree", "remove", wt.root]);
  if (res.code !== 0) {
    throw new Error(
      `Couldn't remove the worktree at ${wt.root}: ${(res.stderr || res.stdout).trim()}\nCommit or discard its changes first.`
    );
  }
  return true;
}
