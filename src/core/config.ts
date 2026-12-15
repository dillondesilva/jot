import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_PORT, type JotConfig } from "../shared/types.js";
import { writeFileAtomic } from "./safeWrite.js";

export function getSystemConfigPath(): string {
  const xdgConfig = process.env.XDG_CONFIG_HOME;
  const baseDir = xdgConfig && xdgConfig.trim() ? xdgConfig : path.join(os.homedir(), ".config");
  return path.join(baseDir, "jot", "config.json");
}

function readJsonConfig(filePath: string): Partial<JotConfig> {
  if (!fs.existsSync(filePath)) {
    return {};
  }
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const result: Partial<JotConfig> = {};
    if (typeof parsed.port === "number" && Number.isInteger(parsed.port) && parsed.port > 0 && parsed.port < 65536) {
      result.port = parsed.port;
    }
    if (parsed.planner === "openspec" || parsed.planner === "none") {
      result.planner = parsed.planner;
    }
    if (parsed.agent === "auto" || parsed.agent === "claude" || parsed.agent === "opencode") {
      result.agent = parsed.agent;
    }
    return result;
  } catch {
    return {};
  }
}

function writeJsonConfig(filePath: string, data: Partial<JotConfig>): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileAtomic(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

export function readSystemConfig(): Partial<JotConfig> {
  return readJsonConfig(getSystemConfigPath());
}

export function writeSystemConfig(patch: Partial<JotConfig>): Partial<JotConfig> {
  const current = readSystemConfig();
  const next: Partial<JotConfig> = { ...current };
  if (patch.port !== undefined) {
    next.port = patch.port;
  }
  if (patch.planner !== undefined) {
    next.planner = patch.planner;
  }
  if (patch.agent !== undefined) {
    next.agent = patch.agent;
  }
  writeJsonConfig(getSystemConfigPath(), next);
  return next;
}

export function readProjectConfig(configPath: string): Partial<JotConfig> {
  return readJsonConfig(configPath);
}

export function writeProjectConfig(configPath: string, patch: Partial<JotConfig>): Partial<JotConfig> {
  const current = readProjectConfig(configPath);
  const next: Partial<JotConfig> = { ...current };
  if (patch.port !== undefined) {
    next.port = patch.port;
  }
  if (patch.planner !== undefined) {
    next.planner = patch.planner;
  }
  if (patch.agent !== undefined) {
    next.agent = patch.agent;
  }
  writeJsonConfig(configPath, next);
  return next;
}

/**
 * Effective settings: defaults <- system config (~/.config/jot/config.json) <- project config (jots/config.json)
 */
export function resolveEffectiveConfig(projectConfigPath: string): {
  effective: JotConfig;
  system: Partial<JotConfig>;
  project: Partial<JotConfig>;
} {
  const system = readSystemConfig();
  const project = readProjectConfig(projectConfigPath);
  return {
    effective: {
      port: project.port ?? system.port ?? DEFAULT_PORT,
      planner: project.planner ?? system.planner ?? "openspec",
      agent: project.agent ?? system.agent ?? "auto",
    },
    system,
    project,
  };
}
