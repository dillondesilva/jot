import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { AGENT_NAMES, MODEL_KEYS, type AgentKind, type AgentSetting, type AgentStatus, type JotConfig } from "../shared/types.js";

/** Finds an executable on PATH (and the usual install folders the desktop app's PATH may miss). */
export function findOnPath(command: string): string | null {
  const exts = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  const home = process.env.HOME ?? process.env.USERPROFILE ?? "";
  const dirs = [
    ...(process.env.PATH ?? "").split(path.delimiter),
    path.join(home, ".local", "bin"),
    path.join(home, ".opencode", "bin"),
    path.join(home, ".claude", "local"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ].filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const file = path.join(dir, command + ext);
      try {
        if (fs.statSync(file).isFile()) return file;
      } catch {
        // not here
      }
    }
  }
  return null;
}

/** Cursor's CLI agent: installed as `agent`, and as `cursor-agent` by older installs. */
export function findCursorAgent(): string | null {
  return findOnPath("agent") ?? findOnPath("cursor-agent");
}

/** The command that starts the Cursor agent in a terminal (`agent`, or `cursor-agent` on older installs). */
export function cursorAgentCommand(): string {
  return findOnPath("agent") ? "agent" : findOnPath("cursor-agent") ? "cursor-agent" : "agent";
}

export function getAgentStatus(
  setting: AgentSetting,
  models: Partial<Pick<JotConfig, "opencodeModel" | "cursorModel">> = {}
): AgentStatus {
  const claude = { installed: Boolean(findOnPath("claude")) };
  const opencode = { installed: Boolean(findOnPath("opencode")) };
  const cursor = { installed: Boolean(findCursorAgent()) };
  // "auto": the first installed of Claude Code, OpenCode and Cursor, else Claude Code
  // (chat still works then: the Agent SDK ships its own Claude Code)
  const active: AgentKind =
    setting !== "auto"
      ? setting
      : claude.installed
        ? "claude"
        : opencode.installed
          ? "opencode"
          : cursor.installed
            ? "cursor"
            : "claude";
  const model = active === "claude" ? "" : (models[MODEL_KEYS[active]] ?? "");
  return { active, setting, claude, opencode, cursor, ...(model ? { model } : {}) };
}

export const AGENT_LABEL: Record<AgentKind, string> = AGENT_NAMES;

/** Environment for a spawned agent CLI: the desktop app runs jot under Electron, which the CLIs mustn't inherit. */
function agentEnv(): Record<string, string> {
  const env = { ...process.env } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

/** The last few lines of an agent's stderr, without colour codes. */
function stderrTail(stderr: string): string {
  return stderr.replace(/\x1b\[[0-9;]*m/g, "").trim().split("\n").slice(-3).join(" ");
}

/**
 * Runs an agent CLI that prints one JSON object per line, calling `onEvent` for each.
 * Resolves when it exits cleanly (or was aborted) and rejects otherwise.
 */
function runJsonLines<T>(
  name: string,
  bin: string,
  args: string[],
  options: { cwd: string; env: Record<string, string>; signal: AbortSignal; onEvent: (event: T) => void }
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"] });
    let buffer = "";
    let stderr = "";
    const onAbort = () => child.kill("SIGTERM");
    options.signal.addEventListener("abort", onAbort, { once: true });

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      buffer += chunk;
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line.startsWith("{")) continue;
        let event: T;
        try {
          event = JSON.parse(line) as T;
        } catch {
          continue; // not an event line
        }
        options.onEvent(event);
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    child.on("error", (err) => {
      options.signal.removeEventListener("abort", onAbort);
      reject(err);
    });
    child.on("close", (code) => {
      options.signal.removeEventListener("abort", onAbort);
      if (options.signal.aborted || code === 0) return resolve();
      reject(new Error(stderrTail(stderr) || `${name} exited with code ${code}.`));
    });
  });
}

/* ---------------- OpenCode ---------------- */

/** One line of `opencode run --format json`. */
export interface OpenCodeEvent {
  type: "text" | "tool_use" | "step_start" | "step_finish" | "reasoning" | "error";
  sessionID?: string;
  part?: {
    id?: string;
    type?: string;
    text?: string;
    tool?: string;
    callID?: string;
    state?: { status?: string; title?: string; input?: Record<string, unknown>; error?: string };
  };
  error?: { name?: string; data?: { message?: string } };
}

export interface OpenCodeRunOptions {
  cwd: string;
  prompt: string;
  sessionId?: string | null;
  /** `provider/model`, e.g. `openrouter/anthropic/claude-sonnet-4.5`. Empty uses OpenCode's default. */
  model?: string;
  /** What OpenCode may do without asking. Anything that would ask is refused, as jot can't answer prompts. */
  permission: { edit: "allow" | "deny"; bash: "allow" | "deny"; webfetch?: "allow" | "deny" };
  signal: AbortSignal;
  onEvent: (event: OpenCodeEvent) => void;
}

export function openCodeErrorMessage(event: OpenCodeEvent): string {
  const name = event.error?.name;
  const message = event.error?.data?.message;
  const cleanName = name && name !== "undefined" && name !== "UnknownError" ? name : "";
  if (message) return message.replace(/^undefined:\s*/, "");
  return cleanName || "OpenCode reported an error.";
}

/** Runs one OpenCode turn and resolves when it finishes. Rejects if OpenCode can't start or exits with an error. */
export function runOpenCode(options: OpenCodeRunOptions): Promise<void> {
  const bin = findOnPath("opencode");
  if (!bin) {
    return Promise.reject(
      new Error("OpenCode isn't installed. Install it with `npm i -g opencode-ai`, or switch jot's agent in Settings.")
    );
  }
  const args = ["run", "--format", "json", "--dir", options.cwd];
  if (options.sessionId) args.push("--session", options.sessionId);
  if (options.model) args.push("--model", options.model);
  args.push(options.prompt);

  const env = agentEnv();
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
    permission: { webfetch: "deny", ...options.permission },
  });
  return runJsonLines("OpenCode", bin, args, { cwd: options.cwd, env, signal: options.signal, onEvent: options.onEvent });
}

/* ---------------- Cursor ---------------- */

/** One line of `agent --print --output-format stream-json`. */
export interface CursorEvent {
  type: "system" | "user" | "assistant" | "tool_call" | "result" | "error" | string;
  subtype?: string;
  session_id?: string;
  model?: string;
  message?: { role?: string; content?: Array<{ type?: string; text?: string }> };
  call_id?: string;
  /** One key naming the tool (`readToolCall`, `shellToolCall`, `function`…) holding its args and result. */
  tool_call?: Record<
    string,
    { args?: Record<string, unknown>; result?: Record<string, unknown>; name?: string; arguments?: string } | undefined
  >;
  is_error?: boolean;
  result?: string;
  error?: string | { message?: string };
}

export interface CursorRunOptions {
  cwd: string;
  prompt: string;
  /** Cursor chat id to resume. */
  sessionId?: string | null;
  model?: string;
  /**
   * "ask": read-only (Cursor's ask mode). "edit": apply edits and run the commands
   * Cursor's own permissions allow (`--force`), as jot can't answer its prompts.
   */
  mode: "ask" | "edit";
  signal: AbortSignal;
  onEvent: (event: CursorEvent) => void;
}

/** The text of a Cursor assistant message. */
export function cursorText(event: CursorEvent): string {
  return (event.message?.content ?? [])
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("");
}

/** A Cursor tool call as a name and a short summary. */
export function cursorTool(event: CursorEvent): { name: string; summary: string; isError: boolean } {
  const [key, call] = Object.entries(event.tool_call ?? {})[0] ?? ["tool", undefined];
  const args = call?.args ?? {};
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const name =
    key === "function" ? str(call?.name) || "tool" : key.replace(/ToolCall$/, "").replace(/^./, (c) => c.toUpperCase());
  const summary =
    str(args.path) || str(args.command) || str(args.pattern) || str(args.globPattern) || str(args.query) || str(args.url);
  const isError = Boolean(call?.result && ("error" in call.result || "failure" in call.result || "rejected" in call.result));
  return { name, summary: summary.slice(0, 200), isError };
}

export function cursorErrorMessage(event: CursorEvent): string {
  if (typeof event.error === "string" && event.error) return event.error;
  if (typeof event.error === "object" && event.error?.message) return event.error.message;
  if (typeof event.result === "string" && event.result.trim()) return event.result.trim();
  return "Cursor reported an error.";
}

/** Runs one Cursor agent turn and resolves when it finishes. Rejects if it can't start or exits with an error. */
export function runCursor(options: CursorRunOptions): Promise<void> {
  const bin = findCursorAgent();
  if (!bin) {
    return Promise.reject(
      new Error(
        "Cursor's agent CLI isn't installed. Install it with `curl https://cursor.com/install -fsS | bash`, then sign in with `agent login`, or switch jot's agent in Settings."
      )
    );
  }
  const args = ["--print", "--output-format", "stream-json", "--workspace", options.cwd];
  if (options.mode === "ask") args.push("--mode", "ask");
  else args.push("--force");
  if (options.sessionId) args.push("--resume", options.sessionId);
  if (options.model) args.push("--model", options.model);
  args.push(options.prompt);
  return runJsonLines("Cursor", bin, args, {
    cwd: options.cwd,
    env: agentEnv(),
    signal: options.signal,
    onEvent: options.onEvent,
  });
}

/* ---------------- @jotai: write into the document ---------------- */

export interface InlineWriteRequest {
  prompt: string;
  /** The document around the request. */
  before: string;
  after: string;
  title?: string;
}

const INLINE_INSTRUCTIONS = `You are jotai, the writing assistant inside jot, a markdown editor for short technical notes ("jots").
The user typed a request at a spot in their jot. Write the markdown that should go at that spot.

Rules:
- Reply with ONLY the markdown to insert. No preamble, no closing remarks, no code fences around the whole answer.
- Match the jot's tone and formatting. Keep it short unless asked for more.
- You can use GitHub-flavoured markdown, $inline$ and $$block$$ KaTeX math, and [[slug]] links to other jots.
- Don't repeat text that's already in the document.`;

function inlinePrompt(req: InlineWriteRequest): string {
  const clip = (s: string, n: number, fromEnd: boolean) => (s.length <= n ? s : fromEnd ? `…${s.slice(-n)}` : `${s.slice(0, n)}…`);
  return [
    INLINE_INSTRUCTIONS,
    "",
    req.title ? `Jot title: ${req.title}` : "",
    "<before>",
    clip(req.before, 12000, true),
    "</before>",
    "<after>",
    clip(req.after, 4000, false),
    "</after>",
    "",
    `Request: ${req.prompt}`,
  ]
    .filter((line, i, all) => line !== "" || all[i - 1] !== "")
    .join("\n");
}

/** Strips a code fence the model wrapped the whole answer in. */
function unwrap(text: string): string {
  const fenced = text.trim().match(/^```(?:markdown|md)?\n([\s\S]*?)\n```$/);
  return fenced ? fenced[1] : text.trim();
}

/**
 * Asks the active agent to write at the user's cursor. Streams the text so far
 * through `onText` (Claude streams token by token; OpenCode and Cursor send it
 * in pieces) and resolves with the final markdown. No tools: it only writes.
 */
export async function inlineWrite(
  agent: AgentKind,
  cwd: string,
  req: InlineWriteRequest,
  signal: AbortSignal,
  onText: (textSoFar: string) => void,
  model = ""
): Promise<string> {
  const prompt = inlinePrompt(req);

  if (agent === "cursor") {
    let text = "";
    let final: string | null = null;
    let failure: string | null = null;
    try {
      await runCursor({
        cwd,
        prompt,
        model,
        mode: "ask",
        signal,
        onEvent: (event) => {
          if (event.type === "assistant") {
            const piece = cursorText(event);
            if (piece) {
              text = text ? `${text}\n\n${piece}` : piece;
              onText(text);
            }
          } else if (event.type === "result") {
            if (event.is_error) failure = cursorErrorMessage(event);
            else if (typeof event.result === "string") final = event.result;
          } else if (event.type === "error") {
            failure = cursorErrorMessage(event);
          }
        },
      });
    } catch (err) {
      if (failure) throw new Error(failure);
      throw err;
    }
    if (failure) throw new Error(failure);
    // The streamed messages keep their paragraph breaks; the result is the fallback
    const answer = text.trim() ? text : (final ?? "");
    if (!answer.trim() && !signal.aborted) throw new Error("Cursor didn't write anything.");
    return unwrap(answer);
  }

  if (agent === "opencode") {
    let text = "";
    let failure: string | null = null;
    try {
      await runOpenCode({
        cwd,
        prompt,
        model,
        permission: { edit: "deny", bash: "deny" },
        signal,
        onEvent: (event) => {
          if (event.type === "text" && event.part?.text) {
            text = text ? `${text}\n\n${event.part.text}` : event.part.text;
            onText(text);
          } else if (event.type === "error") {
            failure = openCodeErrorMessage(event);
          }
        },
      });
    } catch (err) {
      // OpenCode exits non-zero after reporting an error event; its message says more than the exit code
      if (failure) throw new Error(failure);
      throw err;
    }
    if (failure) throw new Error(failure);
    if (!text.trim() && !signal.aborted) throw new Error("OpenCode didn't write anything.");
    return unwrap(text);
  }

  const abortController = new AbortController();
  signal.addEventListener("abort", () => abortController.abort(), { once: true });
  let text = "";
  let final: string | null = null;
  const q = query({
    prompt,
    options: {
      cwd,
      tools: [],
      maxTurns: 1,
      persistSession: false,
      settingSources: [],
      includePartialMessages: true,
      systemPrompt: "You write markdown for a notes app. Output only the requested markdown.",
      abortController,
    },
  });
  for await (const m of q) {
    if (m.type === "stream_event") {
      const ev = m.event;
      if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") {
        text += ev.delta.text;
        onText(text);
      }
    } else if (m.type === "result") {
      if (m.is_error) throw new Error(m.subtype === "success" ? "Claude couldn't answer." : `Claude stopped (${m.subtype}).`);
      if (m.subtype === "success") final = m.result;
    }
  }
  return unwrap(final ?? text);
}
