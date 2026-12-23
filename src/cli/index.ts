#!/usr/bin/env node
import path from "node:path";
import { Command } from "commander";
import open from "open";
import { initJotProject } from "../core/init.js";
import { findExistingJotsProject } from "../core/project.js";
import {
  getSystemConfigPath,
  resolveEffectiveConfig,
  writeProjectConfig,
  writeSystemConfig,
} from "../core/config.js";
import { JotStorage } from "../core/storage.js";
import { initOpenSpec, listPlans, openspecDir, resolveOpenSpecCli } from "../core/openspec.js";
import type { ProjectPaths } from "../core/project.js";
import fs from "node:fs";
import readline from "node:readline/promises";
import { startJotServer } from "../server/index.js";
import { isAgentSetting, isValidModel, type ModelKey } from "../shared/types.js";

const program = new Command();

program
  .name("jot")
  .description("Minimal markdown jots with Excalidraw diagrams, equations, and a Claude Code terminal")
  .version("0.1.0");

/**
 * Sets up OpenSpec next to jots/ so jots can be turned into plans. Asks first
 * on an interactive terminal; `--openspec` / `--no-openspec` skip the question.
 */
async function maybeInitOpenSpec(paths: ProjectPaths, choice: boolean | undefined): Promise<void> {
  const { effective } = resolveEffectiveConfig(paths.configPath);
  if (effective.planner === "none" || fs.existsSync(openspecDir(paths))) return;
  if (!resolveOpenSpecCli()) {
    console.log("\nTip: install OpenSpec (npm i -g @fission-ai/openspec) to turn jots into plans.");
    return;
  }

  let setUp = choice;
  if (setUp === undefined) {
    if (!process.stdin.isTTY) {
      console.log("\nOpenSpec is available: run `jot init --openspec` to set up planning.");
      return;
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await rl.question("\nSet up OpenSpec so jots can be turned into plans? (Y/n) ")).trim().toLowerCase();
    rl.close();
    setUp = answer === "" || answer === "y" || answer === "yes";
  }
  if (!setUp) {
    writeProjectConfig(paths.configPath, { planner: "none" });
    console.log("Skipped. Plans are hidden; re-enable with `jot config planner openspec`.");
    return;
  }

  console.log("Setting up OpenSpec…");
  try {
    await initOpenSpec(paths);
    console.log(`  openspec/                        Specs & change proposals (Plans sidebar)`);
    console.log(`  .claude/skills/jot-plan/         Claude Code /jot-plan skill`);
  } catch (err) {
    console.error(`OpenSpec setup failed: ${err instanceof Error ? err.message : String(err)}`);
    console.error("You can retry from the Plans sidebar in `jot open`, or run `openspec init` yourself.");
  }
}

program
  .command("init")
  .description("Initialize a single jots/ folder (with diagrams/, assets/, config, skills) and optionally OpenSpec")
  .option("--openspec", "Also set up OpenSpec planning without asking")
  .option("--no-openspec", "Don't set up OpenSpec")
  .action(async (cmdOpts: { openspec?: boolean }) => {
    const result = initJotProject(process.cwd());
    const rel = (target: string) => path.relative(process.cwd(), target) || ".";

    if (result.status === "already_exists") {
      console.log(`jot is already initialized in this project at: ${rel(result.jotsDir)}`);
      console.log("Only one jots/ folder is allowed per project.");
      if (result.createdPaths.length > 0) {
        console.log("\nRestored missing files:");
        for (const p of result.createdPaths) {
          console.log(`  + ${rel(p)}`);
        }
      }
      await maybeInitOpenSpec(result, cmdOpts.openspec);
      console.log("\nNext step: run `jot new` to open the editor and Claude Code terminal.");
      return;
    }

    console.log("Initialized jot workspace:\n");
    console.log(`  jots/                            ${rel(result.jotsDir)}`);
    console.log(`  jots/diagrams/                   Excalidraw diagrams (.excalidraw + .svg)`);
    console.log(`  jots/assets/                     Pasted & uploaded images`);
    console.log(`  jots/config.json                 Project settings (port, planner)`);
    console.log(`  .claude/skills/jot-attach/       Claude Code /jot-attach skill`);
    await maybeInitOpenSpec(result, cmdOpts.openspec);
    console.log("\nNext steps:");
    console.log("  1. Run `jot new` to compose a short jot alongside a Claude Code terminal.");
    console.log("  2. In Claude Code, run `/jot-attach <slug>` (or `/jot-attach latest`) to pass a jot as context.");
  });

async function launchWorkspace(opts: {
  mode: "new" | "open";
  titleOrSlug?: string;
  port?: string;
  openBrowser: boolean;
  autoInit?: boolean;
}): Promise<void> {
  let paths = findExistingJotsProject(process.cwd());
  if (!paths) {
    if (opts.autoInit) {
      const initResult = initJotProject(process.cwd());
      paths = {
        projectRoot: initResult.projectRoot,
        jotsDir: initResult.jotsDir,
        diagramsDir: initResult.diagramsDir,
        assetsDir: initResult.assetsDir,
        configPath: initResult.configPath,
        skillPath: initResult.skillPath,
      };
      console.log(`Initialized jots/ at ${paths.jotsDir}`);
    } else {
      console.error("No jots/ folder found in this project.");
      console.error("Run `jot init` first (or pass `--init` to initialize automatically).");
      process.exit(1);
    }
  }

  const { effective } = resolveEffectiveConfig(paths.configPath);
  const requestedPort = opts.port ? Number.parseInt(opts.port, 10) : effective.port;
  if (!Number.isInteger(requestedPort) || requestedPort <= 0 || requestedPort > 65535) {
    console.error(`Invalid port: ${opts.port}`);
    process.exit(1);
  }

  const running = await startJotServer({ paths, port: requestedPort });
  const targetUrl = new URL(running.url);
  if (opts.mode === "new") {
    targetUrl.searchParams.set("mode", "new");
    if (opts.titleOrSlug) {
      targetUrl.searchParams.set("title", opts.titleOrSlug);
    }
  } else if (opts.titleOrSlug) {
    targetUrl.searchParams.set("slug", opts.titleOrSlug);
  }

  console.log(`\njot studio running at ${targetUrl.toString()}`);
  console.log(`  workspace : ${paths.jotsDir}`);
  console.log(`  skill     : /jot-attach`);
  console.log("\nPress Ctrl+C to stop.\n");

  if (opts.openBrowser) {
    try {
      await open(targetUrl.toString());
    } catch {
      // Headless or browser unavailable; URL is printed above
    }
  }

  const shutdown = async () => {
    await running.close();
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

program
  .command("new [title]")
  .description("Launch the minimal jot editor (with side-by-side terminal) for a new jot")
  .option("-p, --port <port>", "Port for the local jot server")
  .option("--no-open", "Do not automatically open the browser")
  .option("--init", "Initialize jots/ automatically if not yet present")
  .action(async (title: string | undefined, cmdOpts: { port?: string; open: boolean; init?: boolean }) => {
    await launchWorkspace({
      mode: "new",
      titleOrSlug: title,
      port: cmdOpts.port,
      openBrowser: cmdOpts.open,
      autoInit: cmdOpts.init,
    });
  });

program
  .command("open [slug]")
  .description("Open the jot editor and side-by-side terminal for existing jots")
  .option("-p, --port <port>", "Port for the local jot server")
  .option("--no-open", "Do not automatically open the browser")
  .option("--init", "Initialize jots/ automatically if not yet present")
  .action(async (slug: string | undefined, cmdOpts: { port?: string; open: boolean; init?: boolean }) => {
    await launchWorkspace({
      mode: "open",
      titleOrSlug: slug,
      port: cmdOpts.port,
      openBrowser: cmdOpts.open,
      autoInit: cmdOpts.init,
    });
  });

program
  .command("list")
  .alias("ls")
  .description("List jots in the project's jots/ folder")
  .action(() => {
    const paths = findExistingJotsProject(process.cwd());
    if (!paths) {
      console.error("No jots/ folder found. Run `jot init` first.");
      process.exit(1);
    }
    const storage = new JotStorage(paths);
    const jots = storage.listJots();
    if (jots.length === 0) {
      console.log("No jots yet. Run `jot new` to write your first jot.");
      return;
    }
    console.log(`Jots in ${path.relative(process.cwd(), paths.jotsDir) || "jots/"}:\n`);
    const plans = listPlans(paths, jots);
    for (const j of jots) {
      const diag = j.diagrams.length > 0 ? `  [${j.diagrams.length} diagram${j.diagrams.length > 1 ? "s" : ""}]` : "";
      const linked = plans.filter((p) => p.sourceJots.includes(j.slug) || j.plans.includes(p.name));
      const tracking = linked
        .map((p) =>
          p.status === "in-progress" && p.tasksTotal > 0 ? `${p.name}: ${p.tasksDone}/${p.tasksTotal}` : `${p.name}: ${p.status}`
        )
        .join(", ");
      console.log(`  ${j.slug.padEnd(28)} ${String(j.wordCount).padStart(5)}w  ${j.title}${diag}${tracking ? `  → ${tracking}` : ""}`);
    }
  });

program
  .command("config [key] [value]")
  .description(
    "View or update jot settings (e.g. `jot config agent cursor`, `jot config opencode-model openrouter/anthropic/claude-sonnet-4.5`, `jot config planner none`)"
  )
  .option("--system", "Only modify the global system config (~/.config/jot/config.json)")
  .option("--project", "Only modify this project's jots/config.json")
  .action(
    (
      key: string | undefined,
      value: string | undefined,
      cmdOpts: { system?: boolean; project?: boolean }
    ) => {
      const paths = findExistingJotsProject(process.cwd());

      if (!key) {
        const cfg = resolveEffectiveConfig(paths?.configPath ?? "");
        console.log("Effective jot settings:");
        console.log(`  port     : ${cfg.effective.port}`);
        console.log(`  planner  : ${cfg.effective.planner}`);
        console.log(`  agent    : ${cfg.effective.agent}`);
        console.log(`  opencode-model : ${cfg.effective.opencodeModel || "(OpenCode's default)"}`);
        console.log(`  cursor-model   : ${cfg.effective.cursorModel || "(Cursor's default)"}`);
        console.log(`\nSystem config : ${getSystemConfigPath()}`);
        if (paths) {
          console.log(`Project config: ${paths.configPath}`);
        }
        return;
      }

      const modelKeys: Record<string, ModelKey> = { "opencode-model": "opencodeModel", "cursor-model": "cursorModel" };
      if (key !== "port" && key !== "planner" && key !== "agent" && !(key in modelKeys)) {
        console.error(
          `Unknown setting "${key}". Supported settings: port, planner, agent, opencode-model, cursor-model.`
        );
        process.exit(1);
      }

      if (value === undefined) {
        const cfg = resolveEffectiveConfig(paths?.configPath ?? "");
        console.log(cfg.effective[modelKeys[key] ?? (key as "port" | "planner" | "agent")]);
        return;
      }

      const updateSystem = cmdOpts.system || (!cmdOpts.project);
      const updateProject = Boolean(paths) && (cmdOpts.project || !cmdOpts.system);

      if (key === "agent") {
        if (!isAgentSetting(value)) {
          console.error('agent must be "auto", "claude", "opencode" or "cursor".');
          process.exit(1);
        }
        // Which agent you use is personal: saved to your system config unless --project is given
        if (!cmdOpts.project) writeSystemConfig({ agent: value });
        else if (paths) writeProjectConfig(paths.configPath, { agent: value });
        console.log(`Updated agent = ${value}`);
        return;
      }

      const modelKey = modelKeys[key];
      if (modelKey) {
        // "default" (or "") clears it, so the agent picks its own model
        const model = value === "default" ? "" : value.trim();
        if (!isValidModel(model)) {
          console.error(`${key} must be a model id, e.g. openrouter/anthropic/claude-sonnet-4.5, or "default".`);
          process.exit(1);
        }
        if (!cmdOpts.project) writeSystemConfig({ [modelKey]: model });
        else if (paths) writeProjectConfig(paths.configPath, { [modelKey]: model });
        console.log(model ? `Updated ${key} = ${model}` : `Cleared ${key}: the agent uses its default`);
        return;
      }

      if (key === "planner") {
        if (value !== "openspec" && value !== "none") {
          console.error('planner must be "openspec" or "none".');
          process.exit(1);
        }
        if (updateSystem) writeSystemConfig({ planner: value });
        if (updateProject && paths) writeProjectConfig(paths.configPath, { planner: value });
        console.log(`Updated planner = ${value}`);
        return;
      }

      const num = Number(value);
      if (!Number.isFinite(num)) {
        console.error(`Value for "${key}" must be a number.`);
        process.exit(1);
      }

      const patch = { port: Math.max(1024, Math.min(65535, Math.round(num))) };

      if (updateSystem) {
        writeSystemConfig(patch);
      }
      if (updateProject && paths) {
        writeProjectConfig(paths.configPath, patch);
      }

      console.log(`Updated ${key} = ${patch.port}`);
    }
  );

program.parseAsync(process.argv).catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
