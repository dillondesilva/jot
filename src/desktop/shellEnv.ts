import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MARKER = "__JOT_PATH__";

/**
 * Apps launched from Finder, the Dock or a Linux desktop menu don't inherit the
 * PATH from the user's shell profile, so `claude`, `git`, Homebrew tools and a
 * global `openspec` would be missing. Ask the login shell for its PATH once at
 * startup and merge it in.
 */
export async function loadLoginShellPath(): Promise<void> {
  if (process.platform === "win32") return;

  const current = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const fromShell = await readLoginShellPath();

  const home = os.homedir();
  const common = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    path.join(home, ".local", "bin"),
    path.join(home, ".claude", "local"),
    path.join(home, ".npm-global", "bin"),
    path.join(home, ".bun", "bin"),
  ].filter((dir) => fs.existsSync(dir));

  const merged: string[] = [];
  for (const dir of [...fromShell, ...current, ...common]) {
    if (!merged.includes(dir)) merged.push(dir);
  }
  process.env.PATH = merged.join(path.delimiter);
}

function readLoginShellPath(): Promise<string[]> {
  const shell =
    process.env.SHELL && fs.existsSync(process.env.SHELL)
      ? process.env.SHELL
      : process.platform === "darwin"
        ? "/bin/zsh"
        : "/bin/bash";

  return new Promise((resolve) => {
    execFile(
      shell,
      ["-ilc", `printf '${MARKER}%s${MARKER}' "$PATH"`],
      {
        timeout: 5000,
        // Keep noisy prompt frameworks quiet while we read PATH
        env: { ...process.env, DISABLE_AUTO_UPDATE: "true", ZSH_TMUX_AUTOSTARTED: "true" },
      },
      (_err, stdout) => {
        const match = String(stdout ?? "").match(new RegExp(`${MARKER}([\\s\\S]*?)${MARKER}`));
        resolve(match ? match[1].split(path.delimiter).filter(Boolean) : []);
      }
    );
  });
}
