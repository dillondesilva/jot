import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { AgentKind, AgentSetting, AgentStatus } from "../shared/types.js";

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

export function getAgentStatus(setting: AgentSetting): AgentStatus {
  const claude = { installed: Boolean(findOnPath("claude")) };
  const opencode = { installed: Boolean(findOnPath("opencode")) };
  // "auto": Claude Code when it's installed, else OpenCode when that is, else Claude Code
  // (chat still works then: the Agent SDK ships its own Claude Code)
  const active: AgentKind =
    setting === "claude" || setting === "opencode"
      ? setting
      : claude.installed || !opencode.installed
        ? "claude"
        : "opencode";
  return { active, setting, claude, opencode };
}

export const AGENT_LABEL: Record<AgentKind, string> = { claude: "Claude Code", opencode: "OpenCode" };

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
      new Error("OpenCode isn't installed. Install it with `npm i -g opencode-ai`, or switch jot to Claude Code in Settings.")
    );
  }
  const args = ["run", "--format", "json", "--dir", options.cwd];
  if (options.sessionId) args.push("--session", options.sessionId);
  args.push(options.prompt);

  const env = { ...process.env } as Record<string, string>;
  delete env.ELECTRON_RUN_AS_NODE;
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
    permission: { webfetch: "deny", ...options.permission },
  });

  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd: options.cwd, env, stdio: ["ignore", "pipe", "pipe"] });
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
        try {
          options.onEvent(JSON.parse(line) as OpenCodeEvent);
        } catch {
          // not an event line
        }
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
      const detail = stderr.replace(/\x1b\[[0-9;]*m/g, "").trim().split("\n").slice(-3).join(" ");
      reject(new Error(detail || `OpenCode exited with code ${code}.`));
    });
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
 * through `onText` (Claude streams token by token; OpenCode sends it when done)
 * and resolves with the final markdown. No tools: it only writes.
 */
export async function inlineWrite(
  agent: AgentKind,
  cwd: string,
  req: InlineWriteRequest,
  signal: AbortSignal,
  onText: (textSoFar: string) => void
): Promise<string> {
  const prompt = inlinePrompt(req);

  if (agent === "opencode") {
    let text = "";
    let failure: string | null = null;
    try {
      await runOpenCode({
        cwd,
        prompt,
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
