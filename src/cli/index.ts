#!/usr/bin/env node
import path from "node:path";
import { Command } from "commander";
import open from "open";
import { initJotProject } from "../core/init.js";
import { findExistingJotsProject } from "../core/project.js";
import {
  clampMaxWords,
  getSystemConfigPath,
  resolveEffectiveConfig,
  writeProjectConfig,
  writeSystemConfig,
} from "../core/config.js";
import { JotStorage } from "../core/storage.js";
import { startJotServer } from "../server/index.js";
import { MAX_MAX_WORDS, MIN_MAX_WORDS } from "../shared/types.js";

const program = new Command();

program
  .name("jot")
  .description("Minimal tweet-style markdown jots with Excalidraw diagrams, equations, and a Claude Code terminal")
  .version("0.1.0");

program
  .command("init")
  .description("Initialize a single jots/ folder (with diagrams/, assets/, config, and /jot-attach skill)")
  .action(() => {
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
      console.log("\nNext step: run `jot new` to open the editor and Claude Code terminal.");
      return;
    }

    console.log("Initialized jot workspace:\n");
    console.log(`  jots/                            ${rel(result.jotsDir)}`);
    console.log(`  jots/diagrams/                   Excalidraw diagrams (.excalidraw + .svg)`);
    console.log(`  jots/assets/                     Pasted & uploaded images`);
    console.log(`  jots/config.json                 Project settings (maxWords: 800)`);
    console.log(`  .claude/skills/jot-attach/       Claude Code /jot-attach skill`);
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
  console.log(`  word limit: ${effective.maxWords} words`);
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
    const { effective } = resolveEffectiveConfig(paths.configPath);
    const storage = new JotStorage(paths);
    const jots = storage.listJots();
    if (jots.length === 0) {
      console.log("No jots yet. Run `jot new` to write your first jot.");
      return;
    }
    console.log(`Jots in ${path.relative(process.cwd(), paths.jotsDir) || "jots/"} (limit: ${effective.maxWords} words):\n`);
    for (const j of jots) {
      const diag = j.diagrams.length > 0 ? `  [${j.diagrams.length} diagram${j.diagrams.length > 1 ? "s" : ""}]` : "";
      console.log(`  ${j.slug.padEnd(28)} ${String(j.wordCount).padStart(4)}/${effective.maxWords}w  ${j.title}${diag}`);
    }
  });

program
  .command("config [key] [value]")
  .description("View or update jot system settings (e.g. `jot config maxWords 500`)")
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
        console.log(`  maxWords : ${cfg.effective.maxWords} (allowed: ${MIN_MAX_WORDS}-${MAX_MAX_WORDS})`);
        console.log(`  port     : ${cfg.effective.port}`);
        console.log(`\nSystem config : ${getSystemConfigPath()}`);
        if (paths) {
          console.log(`Project config: ${paths.configPath}`);
        }
        return;
      }

      if (key !== "maxWords" && key !== "port") {
        console.error(`Unknown setting "${key}". Supported settings: maxWords, port.`);
        process.exit(1);
      }

      if (value === undefined) {
        const cfg = resolveEffectiveConfig(paths?.configPath ?? "");
        console.log(cfg.effective[key]);
        return;
      }

      const num = Number(value);
      if (!Number.isFinite(num)) {
        console.error(`Value for "${key}" must be a number.`);
        process.exit(1);
      }

      const patch =
        key === "maxWords"
          ? { maxWords: clampMaxWords(num) }
          : { port: Math.max(1024, Math.min(65535, Math.round(num))) };

      const updateSystem = cmdOpts.system || (!cmdOpts.project);
      const updateProject = Boolean(paths) && (cmdOpts.project || !cmdOpts.system);

      if (updateSystem) {
        writeSystemConfig(patch);
      }
      if (updateProject && paths) {
        writeProjectConfig(paths.configPath, patch);
      }

      const nextVal = key === "maxWords" ? patch.maxWords : patch.port;
      console.log(`Updated ${key} = ${nextVal}`);
    }
  );

program.parseAsync(process.argv).catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
