import fs from "node:fs";
import path from "node:path";

export const JOTS_DIR_NAME = "jots";
export const DIAGRAMS_DIR_NAME = "diagrams";
export const ASSETS_DIR_NAME = "assets";
export const CONFIG_FILE_NAME = "config.json";

export interface ProjectPaths {
  projectRoot: string;
  jotsDir: string;
  diagramsDir: string;
  assetsDir: string;
  configPath: string;
  skillPath: string;
}

export function buildProjectPaths(projectRoot: string): ProjectPaths {
  const jotsDir = path.join(projectRoot, JOTS_DIR_NAME);
  return {
    projectRoot,
    jotsDir,
    diagramsDir: path.join(jotsDir, DIAGRAMS_DIR_NAME),
    assetsDir: path.join(jotsDir, ASSETS_DIR_NAME),
    configPath: path.join(jotsDir, CONFIG_FILE_NAME),
    skillPath: path.join(projectRoot, ".claude", "skills", "jot-attach", "SKILL.md"),
  };
}

/**
 * Finds the enclosing git repository root, or returns null if not in a git repo.
 */
export function findGitRoot(startDir: string): string | null {
  let current = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(current, ".git"))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

/**
 * Searches upward from startDir (stopping at the git root if inside a git repo)
 * for an existing `jots/` folder, enforcing the single-jots-per-project invariant.
 */
export function findExistingJotsProject(startDir: string): ProjectPaths | null {
  const resolvedStart = path.resolve(startDir);
  const gitRoot = findGitRoot(resolvedStart);
  let current = resolvedStart;

  while (true) {
    const candidate = path.join(current, JOTS_DIR_NAME);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
      return buildProjectPaths(current);
    }

    if (gitRoot && current === gitRoot) {
      break;
    }

    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }

    // Without a git root, only check the current directory to avoid walking into unrelated parent folders
    if (!gitRoot) {
      break;
    }
    current = parent;
  }

  return null;
}

/**
 * Resolves the target project root where `jot init` should place the single `jots/` folder.
 * Uses git root when inside a git repo (so nested subdirectories don't create duplicate jots folders),
 * or `startDir` when not inside a git repo.
 */
export function resolveInitRoot(startDir: string): string {
  const resolvedStart = path.resolve(startDir);
  return findGitRoot(resolvedStart) ?? resolvedStart;
}
