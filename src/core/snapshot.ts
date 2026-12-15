import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { SnapshotChange, SnapshotCommit, SnapshotResult, SnapshotStatus } from "../shared/types.js";
import type { ProjectPaths } from "./project.js";
import { writeFileAtomic } from "./safeWrite.js";

/**
 * Simple version history for jots and plans, kept in the project's own git
 * repository. A snapshot commits only jots/ and openspec/, so code changes
 * you're in the middle of are never swept into it.
 */

const HASH = /^[0-9a-f]{7,40}$/;

interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

function git(cwd: string, args: string[], timeout = 30_000): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      "git",
      args,
      {
        cwd,
        timeout,
        maxBuffer: 20 * 1024 * 1024,
        // Never stop to ask for a password: a push that needs one fails with a message instead
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS: "", GCM_INTERACTIVE: "never" },
      },
      (err, stdout, stderr) => {
        const errCode = (err as { code?: unknown } | null)?.code;
        if (errCode === "ENOENT") {
          resolve({ code: 127, stdout: "", stderr: "git isn't installed." });
          return;
        }
        const code = !err ? 0 : typeof errCode === "number" ? errCode : 1;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      }
    );
  });
}

function firstLine(text: string) {
  return text.trim().split("\n").filter(Boolean).slice(-3).join(" ").slice(0, 400);
}

/** jots/ and openspec/ relative to the project root, whichever exist. */
function trackedDirs(paths: ProjectPaths): string[] {
  const dirs = [path.relative(paths.projectRoot, paths.jotsDir) || "jots"];
  if (fs.existsSync(path.join(paths.projectRoot, "openspec"))) dirs.push("openspec");
  return dirs.map((d) => d.split(path.sep).join("/"));
}

function addSpecs(paths: ProjectPaths): string[] {
  const jots = trackedDirs(paths)[0];
  return [
    ...trackedDirs(paths),
    `:(exclude)${jots}/.trash`,
    `:(exclude,glob)**/.*.tmp`,
  ];
}

async function gitDir(cwd: string): Promise<string | null> {
  const r = await git(cwd, ["rev-parse", "--absolute-git-dir"]);
  return r.code === 0 ? r.stdout.trim() : null;
}

function busyState(dir: string): string | null {
  if (fs.existsSync(path.join(dir, "MERGE_HEAD"))) return "a merge";
  if (fs.existsSync(path.join(dir, "rebase-merge")) || fs.existsSync(path.join(dir, "rebase-apply"))) return "a rebase";
  if (fs.existsSync(path.join(dir, "CHERRY_PICK_HEAD"))) return "a cherry-pick";
  if (fs.existsSync(path.join(dir, "REVERT_HEAD"))) return "a revert";
  return null;
}

async function lastCommit(cwd: string, specs: string[]): Promise<SnapshotCommit | null> {
  const r = await git(cwd, ["log", "-1", "--format=%H%x1f%aI%x1f%s", "--", ...specs]);
  if (r.code !== 0 || !r.stdout.trim()) return null;
  const [hash, date, message] = r.stdout.trim().split("\x1f");
  return { hash, date, message };
}

async function changes(cwd: string, specs: string[]): Promise<SnapshotChange[]> {
  const r = await git(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", ...specs]);
  if (r.code !== 0) return [];
  const out: SnapshotChange[] = [];
  const parts = r.stdout.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    const file = entry.slice(3);
    if (xy[0] === "R" || xy[0] === "C") i++; // skip the rename source
    if (file.includes("/.trash/") || /\/\.[^/]*\.tmp$/.test(file)) continue;
    const kind: SnapshotChange["kind"] =
      xy === "??" || xy.includes("A") ? "added" : xy.includes("D") ? "deleted" : "modified";
    out.push({ path: file, kind });
  }
  return out;
}

export async function getSnapshotStatus(paths: ProjectPaths): Promise<SnapshotStatus> {
  const cwd = paths.projectRoot;
  const empty: SnapshotStatus = {
    gitInstalled: true,
    repo: false,
    branch: null,
    busy: null,
    changes: [],
    last: null,
    canPush: false,
    ahead: 0,
  };
  const version = await git(cwd, ["--version"]);
  if (version.code !== 0) return { ...empty, gitInstalled: false };
  const dir = await gitDir(cwd);
  if (!dir) return empty;

  const specs = trackedDirs(paths);
  const [branch, remotes, upstream] = await Promise.all([
    git(cwd, ["symbolic-ref", "--short", "-q", "HEAD"]),
    git(cwd, ["remote"]),
    git(cwd, ["rev-list", "--count", "@{upstream}..HEAD"]),
  ]);
  return {
    gitInstalled: true,
    repo: true,
    branch: branch.code === 0 ? branch.stdout.trim() : null,
    busy: busyState(dir),
    changes: await changes(cwd, addSpecs(paths)),
    last: await lastCommit(cwd, specs),
    canPush: remotes.stdout.trim().length > 0,
    ahead: upstream.code === 0 ? Number(upstream.stdout.trim()) || 0 : 0,
  };
}

function describe(list: SnapshotChange[]): string {
  const name = (p: string) => path.posix.basename(p).replace(/\.md$/, "");
  const jots = list.filter((c) => /^[^/]+\/[^/]+\.md$/.test(c.path) && !c.path.startsWith("openspec/"));
  const plans = new Set(
    list.filter((c) => c.path.startsWith("openspec/changes/")).map((c) => c.path.split("/").slice(-2, -1)[0])
  );
  const parts: string[] = [];
  const named = [...jots.map((c) => name(c.path)), ...[...plans].map((p) => `plan ${p}`)];
  if (named.length > 0) {
    parts.push(named.slice(0, 3).join(", ") + (named.length > 3 ? ` and ${named.length - 3} more` : ""));
  } else {
    parts.push(`${list.length} file${list.length === 1 ? "" : "s"}`);
  }
  return `jot: snapshot ${parts.join("")}`;
}

export async function initRepo(paths: ProjectPaths): Promise<SnapshotStatus> {
  const r = await git(paths.projectRoot, ["init"]);
  if (r.code !== 0) throw new Error(`git init failed: ${firstLine(r.stderr)}`);
  return getSnapshotStatus(paths);
}

export async function takeSnapshot(
  paths: ProjectPaths,
  options: { push?: boolean; message?: string } = {}
): Promise<SnapshotResult> {
  const cwd = paths.projectRoot;
  const before = await getSnapshotStatus(paths);
  if (!before.gitInstalled) throw new Error("git isn't installed, so jot can't take snapshots.");
  if (!before.repo) throw new Error("This project isn't a git repository yet.");
  if (before.busy) throw new Error(`git is in the middle of ${before.busy}. Finish it, then snapshot.`);

  let commit: SnapshotCommit | null = null;
  if (before.changes.length > 0) {
    const add = await git(cwd, ["add", "-A", "--", ...addSpecs(paths)]);
    if (add.code !== 0) throw new Error(`Couldn't add files: ${firstLine(add.stderr)}`);
    const message = options.message?.trim() || describe(before.changes);
    const body = before.changes.map((c) => `- ${c.kind} ${c.path}`).join("\n");
    // Commit only jots/ and openspec/: anything else you had staged stays staged
    const result = await git(cwd, ["commit", "-q", "-m", message, "-m", body, "--only", "--", ...trackedDirs(paths)], 60_000);
    if (result.code !== 0) {
      const why = firstLine(result.stderr || result.stdout);
      if (/Please tell me who you are|user\.email|user\.name/i.test(why)) {
        throw new Error('git doesn\'t know who you are yet. Run `git config --global user.name "Your Name"` and `git config --global user.email you@example.com`, then try again.');
      }
      throw new Error(`Snapshot failed: ${why}`);
    }
    commit = await lastCommit(cwd, trackedDirs(paths));
  } else if (!options.push) {
    throw new Error("Nothing has changed since the last snapshot.");
  }

  let pushed = false;
  let pushError: string | null = null;
  if (options.push) {
    if (!before.canPush) {
      pushError = "This repository has no remote to push to.";
    } else {
      const upstream = await git(cwd, ["rev-parse", "--abbrev-ref", "@{upstream}"]);
      const args = upstream.code === 0 ? ["push", "-q"] : ["push", "-q", "-u", "origin", "HEAD"];
      const r = await git(cwd, args, 120_000);
      if (r.code === 0) pushed = true;
      else pushError = firstLine(r.stderr) || "git push failed.";
    }
  }
  return { commit, pushed, pushError, status: await getSnapshotStatus(paths) };
}

function jotRelPath(paths: ProjectPaths, slug: string): string {
  if (!/^[a-z0-9][a-z0-9-_]{0,79}$/.test(slug)) throw new Error("Invalid jot.");
  return path.relative(paths.projectRoot, path.join(paths.jotsDir, `${slug}.md`)).split(path.sep).join("/");
}

export async function jotHistory(paths: ProjectPaths, slug: string): Promise<SnapshotCommit[]> {
  const rel = jotRelPath(paths, slug);
  const r = await git(paths.projectRoot, ["log", "-n", "50", "--follow", "--format=%H%x1f%aI%x1f%s", "--", rel]);
  if (r.code !== 0) return [];
  return r.stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [hash, date, message] = line.split("\x1f");
      return { hash, date, message };
    });
}

export async function jotAtVersion(paths: ProjectPaths, slug: string, hash: string): Promise<string> {
  if (!HASH.test(hash)) throw new Error("Invalid version.");
  const rel = jotRelPath(paths, slug);
  // --follow history can include older names; try the current path first
  const r = await git(paths.projectRoot, ["show", `${hash}:./${rel}`]);
  if (r.code !== 0) throw new Error("That version of the jot couldn't be read.");
  return r.stdout;
}

/** Restores a jot to an earlier snapshot. Unsnapshotted edits are snapshotted first, so nothing is lost. */
export async function restoreJot(paths: ProjectPaths, slug: string, hash: string): Promise<void> {
  const content = await jotAtVersion(paths, slug, hash);
  const rel = jotRelPath(paths, slug);
  const status = await getSnapshotStatus(paths);
  if (status.repo && !status.busy && status.changes.some((c) => c.path.endsWith(rel))) {
    const add = await git(paths.projectRoot, ["add", "--", rel]);
    if (add.code === 0) {
      await git(paths.projectRoot, ["commit", "-q", "-m", `jot: before restoring ${slug}`, "--only", "--", rel]);
    }
  }
  writeFileAtomic(path.join(paths.jotsDir, `${slug}.md`), content);
}
