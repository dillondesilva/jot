import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import * as pty from "node-pty";

const require = createRequire(import.meta.url);

let helperChecked = false;

/**
 * node-pty starts shells on macOS and Linux through a small `spawn-helper`
 * binary. Some node-pty releases ship it without its executable bit, and then
 * every terminal fails with "posix_spawnp failed". Restore the bit once.
 */
export function ensurePtyHelperExecutable(): void {
  if (helperChecked || process.platform === "win32") return;
  helperChecked = true;
  let root: string;
  try {
    root = path.dirname(path.dirname(require.resolve("node-pty")));
  } catch {
    return;
  }
  const candidates = [
    path.join(root, "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper"),
    path.join(root, "build", "Release", "spawn-helper"),
    path.join(root, "build", "Debug", "spawn-helper"),
  ];
  for (const file of candidates) {
    try {
      const mode = fs.statSync(file).mode;
      if ((mode & 0o111) !== 0o111) fs.chmodSync(file, mode | 0o755);
    } catch {
      // Missing, or on a read-only volume: spawning reports the real error
    }
  }
}

/** Shells to try, best first: the user's own, then the usual system ones. */
export function shellCandidates(): string[] {
  if (process.platform === "win32") return ["powershell.exe", "cmd.exe"];
  const list = [process.env.SHELL, "/bin/zsh", "/bin/bash", "/bin/sh"].filter(
    (s): s is string => Boolean(s) && fs.existsSync(s as string)
  );
  return [...new Set(list)];
}

/**
 * Starts the first shell that works. Returns the terminal and the shell used, or
 * throws an error naming every shell that failed.
 */
export function spawnShell(options: pty.IPtyForkOptions): { term: pty.IPty; shell: string; fallbackFrom?: string } {
  ensurePtyHelperExecutable();
  const shells = shellCandidates();
  const failures: string[] = [];
  for (const shell of shells) {
    try {
      const cwd = options.cwd && fs.existsSync(options.cwd) ? options.cwd : (process.env.HOME ?? "/");
      const term = pty.spawn(shell, [], { ...options, cwd });
      return { term, shell, fallbackFrom: failures.length > 0 ? shells[0] : undefined };
    } catch (err) {
      failures.push(`${shell}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  throw new Error(failures.join("; ") || "No shell found.");
}
