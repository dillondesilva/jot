import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { ProjectPaths } from "./project.js";
import { isWorktreeDir } from "./worktree.js";
import type { CodeFile } from "../shared/types.js";

/**
 * Read-only access to the project's own files (and its plans' worktrees), so code
 * an agent wrote can be looked at without leaving jot.
 */

const MAX_FILES = 50_000;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_NOTEBOOK_BYTES = 25 * 1024 * 1024;
/** Folders never worth listing when the project isn't a git repository. */
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "out",
  "target",
  "venv",
  "__pycache__",
  "coverage",
  "release",
]);

export const IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
};

function gitListFiles(root: string): Promise<string[] | null> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
      { cwd: root, timeout: 20_000, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } },
      (err, stdout) => {
        if (err) return resolve(null);
        resolve(String(stdout).split("\0").filter(Boolean));
      }
    );
  });
}

function walkFiles(root: string): string[] {
  const out: string[] = [];
  const stack = [""];
  while (stack.length > 0 && out.length < MAX_FILES) {
    const rel = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) stack.push(child);
      } else if (entry.isFile()) {
        out.push(child);
      }
    }
  }
  return out;
}

/** Files in the project, relative to its folder: what git tracks or would (so .gitignore applies), else a walk. */
export async function listCodeFiles(paths: ProjectPaths): Promise<{ files: string[]; truncated: boolean }> {
  const root = paths.projectRoot;
  const listed = (await gitListFiles(root)) ?? walkFiles(root);
  const files = listed.filter((f) => fs.existsSync(path.join(root, f)));
  files.sort();
  return { files: files.slice(0, MAX_FILES), truncated: files.length > MAX_FILES };
}

function isInside(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);
}

/**
 * Resolves a path typed or clicked anywhere in jot (relative to the project, or to
 * a terminal's folder, or absolute, or a file:// URL) to a file in the project or in
 * one of its plans' worktrees. Anything outside those is refused.
 */
export async function resolveCodePath(
  paths: ProjectPaths,
  input: string,
  cwd?: string
): Promise<{ abs: string; display: string }> {
  let raw = input.trim();
  if (raw.startsWith("file://")) {
    try {
      raw = decodeURIComponent(new URL(raw).pathname);
      // file:///C:/x on Windows
      if (process.platform === "win32" && /^\/[A-Za-z]:/.test(raw)) raw = raw.slice(1);
    } catch {
      throw new Error("Not a valid file link.");
    }
  }
  if (raw.startsWith("~/") && process.env.HOME) raw = path.join(process.env.HOME, raw.slice(2));
  if (!raw) throw new Error("No file given.");

  const projectRoot = fs.realpathSync(paths.projectRoot);
  let base = projectRoot;
  if (cwd && path.isAbsolute(cwd) && fs.existsSync(cwd)) {
    const realCwd = fs.realpathSync(cwd);
    if (isInside(realCwd, projectRoot) || (await isWorktreeDir(paths, realCwd))) base = realCwd;
  }
  const candidate = path.resolve(base, raw);
  const refused = "Only files in this project (or its plans' worktrees) can be opened here.";
  if (!fs.existsSync(candidate)) {
    // Say nothing about files outside the project
    throw new Error(isInside(candidate, projectRoot) || isInside(candidate, base) ? `${raw} doesn't exist.` : refused);
  }
  // Follow links, so one can't point outside the project
  const real = fs.realpathSync(candidate);
  if (isInside(real, projectRoot)) {
    return { abs: real, display: path.relative(projectRoot, real).split(path.sep).join("/") };
  }
  if (await isWorktreeDir(paths, path.dirname(real))) {
    // Name worktree files after their worktree: `<change>/src/x.py`
    const parent = path.dirname(projectRoot);
    const rel = path.relative(parent, real).split(path.sep).join("/");
    return { abs: real, display: rel.split("/").slice(1).join("/") || rel };
  }
  throw new Error(refused);
}

export async function readCodeFile(paths: ProjectPaths, input: string, cwd?: string): Promise<CodeFile> {
  const { abs, display } = await resolveCodePath(paths, input, cwd);
  const stat = fs.statSync(abs);
  if (stat.isDirectory()) throw new Error(`${display} is a folder.`);
  const ext = path.extname(abs).toLowerCase();
  const base: CodeFile = { path: display, absPath: abs, size: stat.size, kind: "text" };
  if (IMAGE_TYPES[ext]) return { ...base, kind: "image" };
  const isNotebook = ext === ".ipynb";
  if (stat.size > (isNotebook ? MAX_NOTEBOOK_BYTES : MAX_TEXT_BYTES)) return { ...base, kind: "too-large" };
  const buffer = fs.readFileSync(abs);
  // A NUL byte early on means it isn't text
  if (buffer.subarray(0, 8000).includes(0)) return { ...base, kind: "binary" };
  const content = buffer.toString("utf8");
  if (isNotebook) {
    try {
      JSON.parse(content);
      return { ...base, kind: "notebook", content };
    } catch {
      // Not valid JSON: show it as text
    }
  }
  return { ...base, content };
}
