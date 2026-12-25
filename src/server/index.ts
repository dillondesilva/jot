import crypto from "node:crypto";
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
  countTasks,
} from "../core/openspec.js";
import { isWorktreeDir, planWorktrees, removePlanWorktree, startPlanWorktree } from "../core/worktree.js";
import { createWorkspaceWatcher } from "./watcher.js";
import { spawnShell } from "./pty.js";
import { IMAGE_TYPES, listCodeFiles, readCodeFile, resolveCodePath } from "../core/codeFiles.js";
import { AGENT_LABEL, cursorAgentCommand, getAgentStatus, inlineWrite } from "./agents.js";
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
    const worktrees = await planWorktrees(paths);
    const plans = listPlans(paths, jots).map((plan) => {
      const wt = plan.status === "archived" ? undefined : worktrees.get(plan.name);
      if (!wt) return plan;
      // The agent ticks tasks in the worktree's copy of the plan, so show progress from there
      const tasksFile = path.join(wt.projectDir, "openspec", "changes", plan.name, "tasks.md");
      const tasks = fs.existsSync(tasksFile) ? countTasks(fs.readFileSync(tasksFile, "utf8")) : null;
      const done = tasks?.done ?? plan.tasksDone;
      const total = tasks?.total ?? plan.tasksTotal;
      return {
        ...plan,
        tasksDone: done,
        tasksTotal: total,
        status: total > 0 && done === total ? ("done" as const) : done > 0 ? ("in-progress" as const) : plan.status,
        worktree: { path: wt.projectDir, branch: wt.branch },
      };
    });
    return {
      status: await getPlannerStatus(paths, effective.planner),
      plans,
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

  // Apply: build the plan in its own worktree and branch. Returns where to open the agent's terminal and what to run.
  app.post("/api/plans/:name/apply", async (req, res) => {
    try {
      const wt = await startPlanWorktree(paths, req.params.name, storage.listJots());
      res.json({ ...wt, command: `/jot-apply ${req.params.name}` });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Couldn't start the plan's worktree." });
    }
  });

  app.delete("/api/plans/:name/worktree", async (req, res) => {
    try {
      res.json({ removed: await removePlanWorktree(paths, req.params.name) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Couldn't remove the worktree." });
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

  /* ---------- read-only code viewer ---------- */

  // These read any file in the project, so also refuse requests addressed to another
  // host name (a DNS-rebinding page pointing its own name at 127.0.0.1)
  app.use("/api/code", (req, res, next) => {
    const host = (req.headers.host ?? "").replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
    if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
      res.status(403).json({ error: "Not allowed." });
      return;
    }
    next();
  });

  app.get("/api/code/files", async (_req, res) => {
    try {
      res.json(await listCodeFiles(paths));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : "Could not list files." });
    }
  });

  app.get("/api/code/file", async (req, res) => {
    try {
      const cwd = typeof req.query.cwd === "string" ? req.query.cwd : undefined;
      res.json({ file: await readCodeFile(paths, String(req.query.path ?? ""), cwd) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Could not read file." });
    }
  });

  // Whether a path printed in a terminal is a file that can be opened here
  app.get("/api/code/resolve", async (req, res) => {
    try {
      const cwd = typeof req.query.cwd === "string" ? req.query.cwd : undefined;
      const { abs, display } = await resolveCodePath(paths, String(req.query.path ?? ""), cwd);
      res.json({ path: display, absPath: abs, isFile: fs.statSync(abs).isFile() });
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : "Not found." });
    }
  });

  app.get("/api/code/raw", async (req, res) => {
    try {
      const cwd = typeof req.query.cwd === "string" ? req.query.cwd : undefined;
      const { abs } = await resolveCodePath(paths, String(req.query.path ?? ""), cwd);
      const type = IMAGE_TYPES[path.extname(abs).toLowerCase()];
      if (!type) {
        res.status(400).json({ error: "Only images are served raw." });
        return;
      }
      res.setHeader("Content-Type", type);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
      fs.createReadStream(abs).pipe(res);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Could not read file." });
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

  server.on("upgrade", (req, socket, head) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    if (reqUrl.pathname !== "/ws/terminal") {
      socket.destroy();
      return;
    }
    if (!isLocalOrigin(req.headers.origin)) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }
    // A terminal can start in one of the repository's worktrees (a plan being built), never anywhere else
    const requestedCwd = reqUrl.searchParams.get("cwd");
    const requestedSession = reqUrl.searchParams.get("session");
    const sessionId =
      requestedSession && /^[A-Za-z0-9_-]{8,64}$/.test(requestedSession) ? requestedSession : crypto.randomUUID();
    const sinceParam = Number(reqUrl.searchParams.get("since"));
    const since = reqUrl.searchParams.has("since") && Number.isSafeInteger(sinceParam) && sinceParam >= 0 ? sinceParam : null;
    void (async () => {
      let cwd = paths.projectRoot;
      if (requestedCwd && path.resolve(requestedCwd) !== paths.projectRoot) {
        if (!(await isWorktreeDir(paths, requestedCwd))) {
          socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
          socket.destroy();
          return;
        }
        cwd = path.resolve(requestedCwd);
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req, cwd, sessionId, since);
      });
    })();
  });

  /**
   * A terminal's shell outlives its socket: when the connection drops (the laptop
   * slept, the window reloaded) the shell keeps running, and the pane reattaches with
   * the same session id and gets the output it missed. Shells nobody reattaches to
   * are ended after a while; closing a tab ends its shell straight away.
   */
  interface TerminalSession {
    term: pty.IPty;
    ws: WebSocket | null;
    /** The most recent output, so a reattaching pane can catch up. */
    output: string;
    /** How many characters of output the shell has produced in all. */
    outputEnd: number;
    orphanTimer: NodeJS.Timeout | null;
    titleTimer: NodeJS.Timeout;
    lastTitle: string;
    sendTitle: () => void;
    handle: (msg: TerminalMessage) => void;
  }
  interface TerminalMessage {
    type?: string;
    data?: string;
    cols?: number;
    rows?: number;
  }
  const sessions = new Map<string, TerminalSession>();
  const OUTPUT_KEEP = 256 * 1024;
  const ORPHAN_TTL_MS = 12 * 60 * 60 * 1000;

  const endSession = (id: string) => {
    const session = sessions.get(id);
    if (!session) return;
    sessions.delete(id);
    clearInterval(session.titleTimer);
    if (session.orphanTimer) clearTimeout(session.orphanTimer);
    if (activePtys.has(session.term)) {
      activePtys.delete(session.term);
      try {
        session.term.kill();
      } catch {
        // Process already exited
      }
    }
  };

  const sendTo = (ws: WebSocket | null, msg: Record<string, unknown>) => {
    if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  };

  const startSession = (id: string, ws: WebSocket, terminalCwd: string): TerminalSession | null => {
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
    let notice = "";
    try {
      const started = spawnShell({
        name: "xterm-256color",
        cols: 80,
        rows: 24,
        cwd: terminalCwd,
        env: cleanEnv,
      });
      term = started.term;
      shell = started.shell;
      if (started.fallbackFrom) {
        notice = `\x1b[2m(${started.fallbackFrom} wouldn't start, so this terminal is using ${started.shell})\x1b[0m\r\n`;
      }
    } catch (err) {
      sendTo(ws, {
        type: "output",
        data: `\r\nFailed to start a terminal shell. ${err instanceof Error ? err.message : String(err)}\r\n`,
      });
      ws.close();
      return null;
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
    /**
     * Claude Code runs skills as slash commands. OpenCode and Cursor get the same
     * request in words, pointing at the skill file, so every jot button works with them.
     */
    const promptForAgent = (command: string) => {
      const agent = activeAgent();
      const match = command.match(/^\/([a-z0-9][a-z0-9:_-]*)\s*(.*)$/i);
      if (agent === "claude" || !match) return command;
      const [, skill, args] = match;
      const skillFile = [`.${agent}/skills`, ".claude/skills"]
        .map((dir) => `${dir}/${skill}/SKILL.md`)
        .find((rel) => fs.existsSync(path.join(terminalCwd, rel)));
      const what = args ? ` with the argument "${args}"` : "";
      return skillFile
        ? `Run the ${skill} skill${what}: follow the steps in ${skillFile}, treating $ARGUMENTS as "${args}".`
        : `Run the ${skill} skill${what}.`;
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

    const session: TerminalSession = {
      term,
      ws,
      output: "",
      outputEnd: 0,
      orphanTimer: null,
      // Tell the tab what's running in it (the shell, claude, opencode…) so tabs can be told apart
      titleTimer: setInterval(() => session.sendTitle(), 1000),
      lastTitle: "",
      sendTitle: () => {
        const title = foregroundName();
        if (!title || title === session.lastTitle || !session.ws || session.ws.readyState !== session.ws.OPEN) return;
        session.lastTitle = title;
        sendTo(session.ws, { type: "title", data: title });
      },
      handle: (msg) => {
        if (msg.type === "input" && typeof msg.data === "string") {
          term.write(msg.data);
        } else if (msg.type === "claude-command" && typeof msg.data === "string" && msg.data.startsWith("/")) {
          // If the shell itself is in the foreground, start the agent (Claude Code,
          // OpenCode or Cursor) with the command as its first prompt; otherwise type into it.
          const prompt = promptForAgent(msg.data);
          term.write(atShellPrompt() ? `${agentLaunch(prompt)}\r` : `${prompt}\r`);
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
      },
    };
    sessions.set(id, session);

    const emit = (data: string) => {
      session.output = (session.output + data).slice(-OUTPUT_KEEP);
      session.outputEnd += data.length;
      sendTo(session.ws, { type: "output", data });
    };
    if (notice) emit(notice);
    term.onData(emit);

    term.onExit(({ exitCode }) => {
      activePtys.delete(term);
      sendTo(session.ws, { type: "exit", exitCode });
      endSession(id);
    });

    session.sendTitle();
    return session;
  };

  // Notice sockets that died without closing (a laptop that slept), so their pane reconnects
  const alive = new WeakMap<WebSocket, boolean>();
  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      if (alive.get(client) === false) {
        client.terminate();
        continue;
      }
      alive.set(client, false);
      try {
        client.ping();
      } catch {
        // closing anyway
      }
    }
  }, 30_000);
  heartbeat.unref();

  wss.on(
    "connection",
    (
      ws: WebSocket,
      _req: http.IncomingMessage,
      terminalCwd: string = paths.projectRoot,
      sessionId: string = crypto.randomUUID(),
      since: number | null = null
    ) => {
      alive.set(ws, true);
      ws.on("pong", () => alive.set(ws, true));

      let session = sessions.get(sessionId) ?? null;
      if (session) {
        // Reattach: this socket replaces the one that dropped
        if (session.orphanTimer) clearTimeout(session.orphanTimer);
        session.orphanTimer = null;
        const previous = session.ws;
        session.ws = ws;
        if (previous && previous !== ws) previous.terminate();
        const keptFrom = session.outputEnd - session.output.length;
        if (since !== null && since >= keptFrom && since <= session.outputEnd) {
          sendTo(ws, { type: "attached", resumed: true, reset: false });
          const missed = session.output.slice(since - keptFrom);
          if (missed) sendTo(ws, { type: "output", data: missed });
        } else {
          // The pane is too far behind (or new): redraw from what's kept
          sendTo(ws, { type: "attached", resumed: true, reset: true });
          if (session.output) sendTo(ws, { type: "output", data: session.output });
        }
        session.lastTitle = "";
        session.sendTitle();
      } else {
        sendTo(ws, { type: "attached", resumed: false, reset: since !== null });
        session = startSession(sessionId, ws, terminalCwd);
        if (!session) return;
      }
      const current = session;

      ws.on("message", (raw) => {
        if (current.ws !== ws) return;
        try {
          const msg = JSON.parse(String(raw)) as TerminalMessage;
          if (msg.type === "ping") {
            sendTo(ws, { type: "pong" });
          } else if (msg.type === "close") {
            // The tab was closed or restarted: end its shell now
            endSession(sessionId);
          } else {
            current.handle(msg);
          }
        } catch {
          // Ignore malformed websocket frames
        }
      });

      ws.on("close", () => {
        if (current.ws !== ws) return;
        current.ws = null;
        if (!sessions.has(sessionId)) return;
        // Keep the shell for the pane to reattach to
        current.orphanTimer = setTimeout(() => endSession(sessionId), ORPHAN_TTL_MS);
        current.orphanTimer.unref();
      });
    }
  );

  // Bind to requested port, falling back to the next free port if busy
  const boundPort = await listenOnAvailablePort(server, options.port);
  const url = `http://127.0.0.1:${boundPort}`;

  return {
    port: boundPort,
    url,
    close: async () => {
      watcher.close();
      clearInterval(heartbeat);
      for (const id of [...sessions.keys()]) endSession(id);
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
