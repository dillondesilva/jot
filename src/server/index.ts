import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { WebSocketServer, type WebSocket } from "ws";
import type * as pty from "node-pty";
import type { ProjectPaths } from "../core/project.js";
import {
  resolveEffectiveConfig,
  writeProjectConfig,
  writeSystemConfig,
} from "../core/config.js";
import { JotStorage, resolveSafeChild } from "../core/storage.js";
import { refreshJotSkillsIfStale, writeJotAttachSkill } from "../core/skill.js";
import {
  createPlan,
  getPlannerStatus,
  initOpenSpec,
  listPlans,
  listSpecs,
  openspecDir,
  readOpenSpecFile,
  resolveOpenSpecCli,
  validatePlan,
  withPlanLinks,
  writeOpenSpecFile,
} from "../core/openspec.js";
import { createWorkspaceWatcher } from "./watcher.js";
import { spawnShell } from "./pty.js";
import { AGENT_LABEL, cursorAgentCommand, getAgentStatus, inlineWrite } from "./agents.js";
import { attachChatServer } from "./chat.js";
import { getSnapshotStatus, initRepo, jotAtVersion, jotHistory, restoreJot, takeSnapshot } from "../core/snapshot.js";
import {
  isAgentSetting,
  isValidModel,
  type AgentSetting,
  type JotConfigResponse,
  type PlansResponse,
  type SaveDiagramPayload,
  type SaveJotPayload,
} from "../shared/types.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function findUiDistDir(): string | null {
  // Works both from src/server/index.ts (tsx) and dist/server/server/index.js (compiled)
  const candidates = [
    path.resolve(__dirname, "../../dist/ui"),
    path.resolve(__dirname, "../../../dist/ui"),
    path.resolve(process.cwd(), "dist/ui"),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "index.html"))) {
      return dir;
    }
  }
  return null;
}

function isLocalOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1";
  } catch {
    return false;
  }
}

/** Quote a string for the terminal's shell (POSIX, or PowerShell on Windows). */
function shellQuote(value: string): string {
  if (process.platform === "win32") {
    return `'${value.replace(/'/g, "''")}'`;
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export interface JotServerOptions {
  paths: ProjectPaths;
  port: number;
}

export interface RunningJotServer {
  port: number;
  url: string;
  close: () => Promise<void>;
}

export async function startJotServer(options: JotServerOptions): Promise<RunningJotServer> {
  const { paths } = options;
  const storage = new JotStorage(paths);
  refreshJotSkillsIfStale(paths.skillPath);
  const app = express();

  app.disable("x-powered-by");
  app.use(express.json({ limit: "15mb" }));

  // Localhost-only origin check for mutating API routes
  app.use("/api", (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && !isLocalOrigin(origin)) {
      res.status(403).json({ error: "Cross-origin requests are not allowed." });
      return;
    }
    next();
  });

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, projectRoot: paths.projectRoot });
  });

  app.get("/api/config", (_req, res) => {
    const cfg = resolveEffectiveConfig(paths.configPath);
    const payload: JotConfigResponse = {
      effective: cfg.effective,
      system: cfg.system,
      project: cfg.project,
      projectRoot: paths.projectRoot,
      jotsDir: paths.jotsDir,
      skillInstalled: fs.existsSync(paths.skillPath),
    };
    res.json(payload);
  });

  const agentStatus = () => {
    const effective = resolveEffectiveConfig(paths.configPath).effective;
    return getAgentStatus(effective.agent, effective);
  };
  const activeAgent = () => agentStatus().active;
  /** The active agent's model setting (OpenCode and Cursor only; "" for its default). */
  const agentModel = () => agentStatus().model ?? "";

  app.get("/api/agents", (_req, res) => {
    res.json(agentStatus());
  });

  // @jotai: write at the cursor. Streams newline-delimited JSON: {type:"text"|"done"|"error"}
  app.post("/api/ai/inline", (req, res) => {
    const body = req.body as { prompt?: unknown; before?: unknown; after?: unknown; title?: unknown };
    if (typeof body.prompt !== "string" || !body.prompt.trim()) {
      res.status(400).json({ error: "prompt is required." });
      return;
    }
    const abort = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) abort.abort();
    });
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.flushHeaders();
    const write = (msg: Record<string, unknown>) => {
      if (!res.writableEnded) res.write(`${JSON.stringify(msg)}\n`);
    };
    const agent = activeAgent();
    void inlineWrite(
      agent,
      paths.projectRoot,
      {
        prompt: body.prompt.trim().slice(0, 4000),
        before: typeof body.before === "string" ? body.before : "",
        after: typeof body.after === "string" ? body.after : "",
        title: typeof body.title === "string" ? body.title : undefined,
      },
      abort.signal,
      (text) => write({ type: "text", text }),
      agentModel()
    )
      .then((text) => write({ type: "done", text }))
      .catch((err: unknown) => {
        if (abort.signal.aborted) return;
        write({ type: "error", message: `${AGENT_LABEL[agent]}: ${err instanceof Error ? err.message : String(err)}` });
      })
      .finally(() => res.end());
  });

  app.patch("/api/config", (req, res) => {
    const body = req.body as {
      planner?: unknown;
      agent?: unknown;
      opencodeModel?: unknown;
      cursorModel?: unknown;
      scope?: "project" | "system" | "both";
    };
    const patch: { planner?: "openspec" | "none"; agent?: AgentSetting; opencodeModel?: string; cursorModel?: string } =
      {};
    if (body.agent !== undefined) {
      if (!isAgentSetting(body.agent)) {
        res.status(400).json({ error: 'agent must be "auto", "claude", "opencode" or "cursor".' });
        return;
      }
      patch.agent = body.agent;
    }
    for (const key of ["opencodeModel", "cursorModel"] as const) {
      if (body[key] === undefined) continue;
      const value = body[key];
      const model = typeof value === "string" ? value.trim() : null;
      if (model === null || !isValidModel(model)) {
        res.status(400).json({ error: `${key} must be a model id such as openrouter/anthropic/claude-sonnet-4.5.` });
        return;
      }
      patch[key] = model;
    }
    if (body.planner !== undefined) {
      if (body.planner !== "openspec" && body.planner !== "none") {
        res.status(400).json({ error: 'planner must be "openspec" or "none".' });
        return;
      }
      patch.planner = body.planner;
    }
    if (Object.keys(patch).length === 0) {
      res.status(400).json({ error: "Nothing to update." });
      return;
    }

    const scope = body.scope ?? "both";

    if (scope === "system" || scope === "both") {
      writeSystemConfig(patch);
    }
    if (scope === "project" || scope === "both") {
      writeProjectConfig(paths.configPath, patch);
    }

    const cfg = resolveEffectiveConfig(paths.configPath);
    const payload: JotConfigResponse = {
      effective: cfg.effective,
      system: cfg.system,
      project: cfg.project,
      projectRoot: paths.projectRoot,
      jotsDir: paths.jotsDir,
      skillInstalled: fs.existsSync(paths.skillPath),
    };
    res.json(payload);
  });

  app.post("/api/skill/reinstall", (_req, res) => {
    writeJotAttachSkill(paths.skillPath);
    res.json({ ok: true, skillPath: paths.skillPath });
  });

  /** Jots with plan links resolved in both directions (frontmatter + plan mentions). */
  const linkedJots = () => {
    const jots = storage.listJots();
    return withPlanLinks(jots, listPlans(paths, jots));
  };

  app.get("/api/jots", (_req, res) => {
    res.json({ jots: linkedJots() });
  });

  app.get("/api/jots/:slug", (req, res) => {
    try {
      const doc = storage.readJot(req.params.slug);
      if (!doc) {
        res.status(404).json({ error: `Jot "${req.params.slug}" not found.` });
        return;
      }
      const linked = linkedJots().find((j) => j.slug === doc.slug);
      res.json({ jot: { ...doc, plans: linked?.plans ?? doc.plans } });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Invalid jot slug." });
    }
  });

  app.post("/api/jots", (req, res) => {
    try {
      const payload = req.body as SaveJotPayload;
      if (typeof payload.title !== "string" || typeof payload.body !== "string") {
        res.status(400).json({ error: "Both title and body must be strings." });
        return;
      }
      const saved = storage.saveJot(payload);
      res.json({ jot: saved });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to save jot." });
    }
  });

  app.delete("/api/jots/:slug", (req, res) => {
    try {
      const deleted = storage.deleteJot(req.params.slug);
      if (!deleted) {
        res.status(404).json({ error: `Jot "${req.params.slug}" not found.` });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to delete jot." });
    }
  });

  app.get("/api/diagrams", (_req, res) => {
    res.json({ diagrams: storage.listDiagrams() });
  });

  app.get("/api/diagrams/:name", (req, res) => {
    try {
      const diagram = storage.readDiagram(req.params.name);
      if (!diagram) {
        res.status(404).json({ error: `Diagram "${req.params.name}" not found.` });
        return;
      }
      res.json({ diagram });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Invalid diagram name." });
    }
  });

  app.post("/api/diagrams", (req, res) => {
    try {
      const payload = req.body as SaveDiagramPayload;
      if (typeof payload.sceneJson !== "string") {
        res.status(400).json({ error: "sceneJson is required." });
        return;
      }
      const result = storage.saveDiagram({
        name: typeof payload.name === "string" ? payload.name : undefined,
        sceneJson: payload.sceneJson,
        svg: typeof payload.svg === "string" ? payload.svg : "",
        create: payload.create === true,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to save diagram." });
    }
  });

  app.post("/api/images", (req, res) => {
    try {
      const body = req.body as { dataUrl?: unknown; fileName?: unknown };
      if (typeof body.dataUrl !== "string") {
        res.status(400).json({ error: "dataUrl is required." });
        return;
      }
      const result = storage.saveImage(
        body.dataUrl,
        typeof body.fileName === "string" ? body.fileName : undefined
      );
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to upload image." });
    }
  });

  app.get("/api/files/assets/:fileName", (req, res) => {
    try {
      const filePath = resolveSafeChild(paths.assetsDir, req.params.fileName);
      if (!fs.existsSync(filePath)) {
        res.status(404).end();
        return;
      }
      res.setHeader("X-Content-Type-Options", "nosniff");
      if (filePath.endsWith(".svg")) {
        res.setHeader("Content-Security-Policy", "sandbox");
      }
      res.sendFile(filePath);
    } catch {
      res.status(400).end();
    }
  });

  app.get("/api/files/diagrams/:fileName", (req, res) => {
    try {
      const filePath = resolveSafeChild(paths.diagramsDir, req.params.fileName);
      if (!fs.existsSync(filePath)) {
        res.status(404).end();
        return;
      }
      res.setHeader("X-Content-Type-Options", "nosniff");
      if (filePath.endsWith(".svg")) {
        res.setHeader("Content-Security-Policy", "sandbox");
        res.setHeader("Cache-Control", "no-cache");
      }
      res.sendFile(filePath);
    } catch {
      res.status(400).end();
    }
  });

  /* ---------- OpenSpec plans ---------- */

  const plansPayload = async (): Promise<PlansResponse> => {
    const { effective } = resolveEffectiveConfig(paths.configPath);
    const jots = storage.listJots();
    return {
      status: await getPlannerStatus(paths, effective.planner),
      plans: listPlans(paths, jots),
      specs: listSpecs(paths),
    };
  };

  /* ---------- git snapshots ---------- */

  const snapError = (res: express.Response, err: unknown, fallback: string) =>
    res.status(400).json({ error: err instanceof Error ? err.message : fallback });

  app.get("/api/snapshot", async (_req, res) => {
    try {
      res.json(await getSnapshotStatus(paths));
    } catch (err) {
      snapError(res, err, "Couldn't read git status.");
    }
  });

  app.post("/api/snapshot", async (req, res) => {
    try {
      const body = (req.body ?? {}) as { push?: unknown; message?: unknown };
      res.json(
        await takeSnapshot(paths, {
          push: body.push === true,
          message: typeof body.message === "string" ? body.message.slice(0, 200) : undefined,
        })
      );
    } catch (err) {
      snapError(res, err, "Snapshot failed.");
    }
  });

  app.post("/api/snapshot/init", async (_req, res) => {
    try {
      res.json(await initRepo(paths));
    } catch (err) {
      snapError(res, err, "Couldn't set up git.");
    }
  });

  app.get("/api/jots/:slug/history", async (req, res) => {
    try {
      res.json(await jotHistory(paths, req.params.slug));
    } catch (err) {
      snapError(res, err, "Couldn't read history.");
    }
  });

  app.get("/api/jots/:slug/history/:hash", async (req, res) => {
    try {
      res.json({ content: await jotAtVersion(paths, req.params.slug, req.params.hash) });
    } catch (err) {
      snapError(res, err, "Couldn't read that version.");
    }
  });

  app.post("/api/jots/:slug/restore", async (req, res) => {
    try {
      const hash = String((req.body ?? {}).hash ?? "");
      await restoreJot(paths, req.params.slug, hash);
      res.json({ ok: true });
    } catch (err) {
      snapError(res, err, "Couldn't restore that version.");
    }
  });

  app.get("/api/plans", async (_req, res) => {
    try {
      res.json(await plansPayload());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Failed to list plans." });
    }
  });

  app.post("/api/plans/init", async (_req, res) => {
    try {
      const output = await initOpenSpec(paths);
      res.json({ ...(await plansPayload()), output });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "openspec init failed." });
    }
  });

  app.post("/api/plans", async (req, res) => {
    try {
      const body = req.body as { name?: unknown; sourceJot?: unknown };
      if (typeof body.name !== "string") {
        res.status(400).json({ error: "name is required." });
        return;
      }
      let source: { slug: string; title: string } | undefined;
      if (typeof body.sourceJot === "string" && body.sourceJot) {
        const jot = storage.readJot(body.sourceJot);
        if (!jot) {
          res.status(404).json({ error: `Jot "${body.sourceJot}" not found.` });
          return;
        }
        source = { slug: jot.slug, title: jot.title };
      }
      await createPlan(paths, body.name, source);
      if (source) storage.linkPlan(source.slug, body.name);
      const plan = (await plansPayload()).plans.find((p) => p.name === body.name);
      res.json({ plan });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to create plan." });
    }
  });

  app.post("/api/plans/:name/validate", async (req, res) => {
    try {
      res.json(await validatePlan(paths, req.params.name));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Validation failed." });
    }
  });

  app.get("/api/openspec/file", (req, res) => {
    try {
      res.json({ file: readOpenSpecFile(paths, String(req.query.path ?? "")) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Could not read file." });
    }
  });

  app.put("/api/openspec/file", (req, res) => {
    try {
      const body = req.body as { path?: unknown; content?: unknown };
      if (typeof body.path !== "string" || typeof body.content !== "string") {
        res.status(400).json({ error: "path and content are required." });
        return;
      }
      res.json({ file: writeOpenSpecFile(paths, body.path, body.content) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Could not save file." });
    }
  });

  /* ---------- live workspace events (SSE) ---------- */

  const watcher = createWorkspaceWatcher({
    jotsDir: paths.jotsDir,
    openspecDir: openspecDir(paths),
    projectRoot: paths.projectRoot,
  });

  app.get("/api/events", (req, res) => {
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    });
    res.write(": connected\n\n");
    const unsubscribe = watcher.subscribe((events) => {
      res.write(`data: ${JSON.stringify(events)}\n\n`);
    });
    const keepAlive = setInterval(() => res.write(": ping\n\n"), 25_000);
    req.on("close", () => {
      clearInterval(keepAlive);
      unsubscribe();
    });
  });

  const uiDistDir = findUiDistDir();
  if (uiDistDir) {
    app.use(express.static(uiDistDir));
    app.get("*", (req, res, next) => {
      if (req.path.startsWith("/api") || req.path.startsWith("/ws")) {
        next();
        return;
      }
      res.sendFile(path.join(uiDistDir, "index.html"));
    });
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  const activePtys = new Set<pty.IPty>();

  const chat = attachChatServer({
    projectRoot: paths.projectRoot,
    isLocalOrigin,
    getAgent: activeAgent,
    getModel: agentModel,
  });

  server.on("upgrade", (req, socket, head) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (reqUrl.pathname === "/ws/chat") {
      chat.handleUpgrade(req, socket, head);
      return;
    }
    if (reqUrl.pathname !== "/ws/terminal") {
      socket.destroy();
      return;
    }
    if (!isLocalOrigin(req.headers.origin)) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });

  wss.on("connection", (ws: WebSocket) => {
    const cleanEnv: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (typeof v === "string") {
        cleanEnv[k] = v;
      }
    }
    cleanEnv.TERM = "xterm-256color";
    cleanEnv.COLORTERM = "truecolor";
    // Make the OpenSpec CLI bundled with jot available in the terminal
    const openspecCli = resolveOpenSpecCli();
    if (openspecCli?.binDir) {
      cleanEnv.PATH = `${openspecCli.binDir}${path.delimiter}${cleanEnv.PATH ?? ""}`;
    }
    // The desktop app adds a directory of shims (e.g. `openspec`) after the user's own PATH
    if (process.env.JOT_TERMINAL_EXTRA_PATH) {
      cleanEnv.PATH = `${cleanEnv.PATH ?? ""}${path.delimiter}${process.env.JOT_TERMINAL_EXTRA_PATH}`;
    }
    delete cleanEnv.ELECTRON_RUN_AS_NODE;
    delete cleanEnv.JOT_TERMINAL_EXTRA_PATH;

    let term: pty.IPty;
    let shell: string;
    try {
      const started = spawnShell({
        name: "xterm-256color",
        cols: 80,
        rows: 24,
        cwd: paths.projectRoot,
        env: cleanEnv,
      });
      term = started.term;
      shell = started.shell;
      if (started.fallbackFrom) {
        ws.send(
          JSON.stringify({
            type: "output",
            data: `\x1b[2m(${started.fallbackFrom} wouldn't start, so this terminal is using ${started.shell})\x1b[0m\r\n`,
          })
        );
      }
    } catch (err) {
      ws.send(
        JSON.stringify({
          type: "output",
          data: `\r\nFailed to start a terminal shell. ${err instanceof Error ? err.message : String(err)}\r\n`,
        })
      );
      ws.close();
      return;
    }

    activePtys.add(term);

    const shellName = path.basename(shell).toLowerCase();
    const foregroundName = () => {
      try {
        return path.basename(term.process || "").toLowerCase();
      } catch {
        return "";
      }
    };
    const atShellPrompt = () => {
      const foreground = foregroundName();
      return (
        foreground === shellName ||
        ["bash", "zsh", "sh", "fish", "dash", "powershell.exe", "pwsh.exe", "cmd.exe"].includes(foreground)
      );
    };
    /** The command that starts the active agent, with an optional first prompt. */
    const agentLaunch = (prompt?: string) => {
      const agent = activeAgent();
      const model = agentModel();
      const modelFlag = model ? ` --model ${shellQuote(model)}` : "";
      const first = prompt ? ` ${shellQuote(prompt)}` : "";
      if (agent === "opencode") return `opencode${modelFlag}${prompt ? ` --prompt ${shellQuote(prompt)}` : ""}`;
      if (agent === "cursor") return `${cursorAgentCommand()}${modelFlag}${first}`;
      return `claude${first}`;
    };

    // Tell the tab what's running in it (the shell, claude, opencode…) so tabs can be told apart
    let lastTitle = "";
    const sendTitle = () => {
      const title = foregroundName();
      if (!title || title === lastTitle || ws.readyState !== ws.OPEN) return;
      lastTitle = title;
      ws.send(JSON.stringify({ type: "title", data: title }));
    };
    const titleTimer = setInterval(sendTitle, 1000);
    sendTitle();

    term.onData((data) => {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: "output", data }));
      }
    });

    term.onExit(({ exitCode }) => {
      clearInterval(titleTimer);
      activePtys.delete(term);
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: "exit", exitCode }));
      }
    });

    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as {
          type?: string;
          data?: string;
          cols?: number;
          rows?: number;
        };
        if (msg.type === "input" && typeof msg.data === "string") {
          term.write(msg.data);
        } else if (msg.type === "claude-command" && typeof msg.data === "string" && msg.data.startsWith("/")) {
          // If the shell itself is in the foreground, start the agent (Claude Code,
          // OpenCode or Cursor) with the command as its first prompt; otherwise type into it.
          term.write(atShellPrompt() ? `${agentLaunch(msg.data)}\r` : `${msg.data}\r`);
        } else if (msg.type === "agent-start") {
          // Start the active agent, unless something is already running in this terminal
          if (atShellPrompt()) term.write(`${agentLaunch()}\r`);
        } else if (
          msg.type === "resize" &&
          typeof msg.cols === "number" &&
          typeof msg.rows === "number" &&
          msg.cols > 0 &&
          msg.rows > 0
        ) {
          term.resize(Math.floor(msg.cols), Math.floor(msg.rows));
        }
      } catch {
        // Ignore malformed websocket frames
      }
    });

    ws.on("close", () => {
      clearInterval(titleTimer);
      if (activePtys.has(term)) {
        activePtys.delete(term);
        try {
          term.kill();
        } catch {
          // Process already exited
        }
      }
    });
  });

  // Bind to requested port, falling back to the next free port if busy
  const boundPort = await listenOnAvailablePort(server, options.port);
  const url = `http://127.0.0.1:${boundPort}`;

  return {
    port: boundPort,
    url,
    close: async () => {
      watcher.close();
      chat.close();
      for (const term of activePtys) {
        try {
          term.kill();
        } catch {
          // ignore
        }
      }
      activePtys.clear();
      await new Promise<void>((resolve) => {
        wss.close(() => {
          server.close(() => resolve());
        });
      });
    },
  };
}

function listenOnAvailablePort(server: http.Server, startPort: number): Promise<number> {
  return new Promise((resolve, reject) => {
    let port = startPort;
    const maxAttempts = 20;
    let attempts = 0;

    const tryListen = () => {
      server.once("error", (err: NodeJS.ErrnoException) => {
        if (err.code === "EADDRINUSE" && attempts < maxAttempts) {
          attempts += 1;
          port += 1;
          tryListen();
        } else {
          reject(err);
        }
      });
      server.listen(port, "127.0.0.1", () => {
        resolve(port);
      });
    };

    tryListen();
  });
}
