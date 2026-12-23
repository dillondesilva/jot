import crypto from "node:crypto";
import type http from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { query, type CanUseTool, type PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import type { ChatClientMessage, ChatContext, ChatServerMessage } from "../shared/chat.js";
import type { AgentKind } from "../shared/types.js";
import { cursorErrorMessage, cursorText, cursorTool, openCodeErrorMessage, runCursor, runOpenCode } from "./agents.js";

export interface ChatServerOptions {
  projectRoot: string;
  isLocalOrigin: (origin: string | undefined) => boolean;
  /** Which agent answers: read for every message, so a settings change applies to the next one. */
  getAgent: () => AgentKind;
  /** Model override for OpenCode or Cursor ("" for the agent's default). */
  getModel?: () => string;
}

/**
 * Chat session ids are kept by the UI and sent back to resume. Each agent's are
 * told apart so a switch of agent starts afresh: OpenCode's start with "ses_",
 * Cursor's are stored with a "cursor:" prefix, and the rest are Claude Code's.
 */
const CURSOR_SESSION_PREFIX = "cursor:";
function sessionFor(agent: AgentKind, sessionId: string | null | undefined): string | undefined {
  if (!sessionId) return undefined;
  if (agent === "opencode") return sessionId.startsWith("ses_") ? sessionId : undefined;
  if (agent === "cursor") {
    return sessionId.startsWith(CURSOR_SESSION_PREFIX) ? sessionId.slice(CURSOR_SESSION_PREFIX.length) : undefined;
  }
  return sessionId.startsWith("ses_") || sessionId.startsWith(CURSOR_SESSION_PREFIX) ? undefined : sessionId;
}

/** Appended to Claude Code's own system prompt so the agent knows where it is running. */
const JOT_SYSTEM_APPEND = `
You are the chat assistant inside **jot**, a local markdown studio for short technical notes ("jots") and their OpenSpec plans. The user is looking at the jot UI, not a terminal, so keep replies short and conversational and use Markdown.

Project layout:
- jots/<slug>.md: jots with YAML frontmatter (title, created, updated, words, optional plans: [change-name]). Jots are short notes; they can reference other jots with [[slug]] wiki-links (never plans). When editing a jot, keep the frontmatter intact and only change what was asked.
- jots/diagrams/<name>.excalidraw (+ .svg): Excalidraw diagrams embedded in jots as ![name](./diagrams/name.svg).
- jots/assets/: images.
- openspec/changes/<change>/: OpenSpec changes (proposal.md, design.md, tasks.md, specs/**/spec.md). openspec/specs/: the main specs.

The jot UI reloads files automatically when you edit them. To turn a jot into a plan, use the /jot-plan skill (or the openspec-propose workflow) and link the plan back to the jot. Messages may start with a <jot-context> block describing what the user has open; use it to resolve "this jot", "this plan" or "the selection".
`.trim();

function buildPrompt(text: string, context: ChatContext | undefined): string {
  if (!context) return text;
  const lines: string[] = [];
  if (context.jot) {
    lines.push(`Open jot: jots/${context.jot.slug}.md ("${context.jot.title}")${context.jot.dirty ? " (has unsaved edits in the editor)" : ""}`);
  }
  if (context.plan) {
    const status = context.plan.status ? `, ${context.plan.status}` : "";
    lines.push(`Open plan file: openspec/${context.plan.path} (change "${context.plan.name}"${status})`);
    lines.push("Plans are records of what was decided: don't edit plan files unless the user explicitly asks. Suggest a follow-up jot for changes of direction.");
  }
  if (context.diagrams && context.diagrams.length > 0) {
    lines.push(`Diagrams attached: ${context.diagrams.map((d) => `jots/diagrams/${d}.excalidraw`).join(", ")}`);
  }
  if (context.selection && context.selection.trim()) {
    lines.push(`Selected text:\n"""\n${context.selection.slice(0, 4000)}\n"""`);
  }
  if (lines.length === 0) return text;
  return `<jot-context>\n${lines.join("\n")}\n</jot-context>\n\n${text}`;
}

/** Short, display-safe summary of a tool call's input. */
function summarizeToolInput(name: string, input: Record<string, unknown>): string {
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  switch (name) {
    case "Read":
    case "Write":
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return str(input.file_path) || str(input.notebook_path);
    case "Bash":
      return str(input.command).slice(0, 200);
    case "Glob":
    case "Grep":
      return str(input.pattern);
    case "Skill":
      return str(input.skill) || str(input.command);
    case "WebFetch":
      return str(input.url);
    case "WebSearch":
      return str(input.query);
    default:
      return Object.keys(input).slice(0, 3).join(", ");
  }
}

export function attachChatServer(options: ChatServerOptions) {
  const wss = new WebSocketServer({ noServer: true });
  const sockets = new Set<WebSocket>();

  wss.on("connection", (ws: WebSocket) => {
    sockets.add(ws);
    let turn: { id: string; abort: AbortController } | null = null;
    const pendingPermissions = new Map<string, (result: PermissionResult) => void>();

    const send = (msg: ChatServerMessage) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
    };

    const denyAllPending = (message: string) => {
      for (const resolve of pendingPermissions.values()) resolve({ behavior: "deny", message });
      pendingPermissions.clear();
    };

    /** OpenCode turn: `opencode run --format json`. It can't stop to ask, so Ask mode is read-only. */
    const runOpenCodeTurn = async (msg: Extract<ChatClientMessage, { type: "send" }>) => {
      const turnId = msg.turnId;
      const abort = new AbortController();
      turn = { id: turnId, abort };
      let sessionId = sessionFor("opencode", msg.sessionId) ?? null;
      let sawText = false;
      let failure: string | null = null;
      try {
        await runOpenCode({
          cwd: options.projectRoot,
          prompt: `${JOT_SYSTEM_APPEND}\n\n${
            msg.mode === "ask"
              ? "You're in Ask mode: you can read files but not change them or run commands. If a change is needed, describe it and suggest switching to Auto-edit."
              : "You're in Auto-edit mode: you can edit files, but not run shell commands."
          }\n\n${buildPrompt(msg.text, msg.context)}`,
          sessionId,
          model: options.getModel?.() || undefined,
          permission: { edit: msg.mode === "auto-edit" ? "allow" : "deny", bash: "deny" },
          signal: abort.signal,
          onEvent: (event) => {
            if (event.sessionID && event.sessionID !== sessionId) {
              sessionId = event.sessionID;
              send({ type: "session", turnId, sessionId, model: options.getModel?.() || "OpenCode" });
            }
            if (event.type === "text" && event.part?.text) {
              send({ type: "text-delta", turnId, text: (sawText ? "\n\n" : "") + event.part.text });
              sawText = true;
            } else if (event.type === "tool_use" && event.part) {
              const id = event.part.callID ?? event.part.id ?? crypto.randomUUID();
              const input = event.part.state?.input ?? {};
              const summary =
                event.part.state?.title ||
                (typeof input.filePath === "string" ? input.filePath : "") ||
                (typeof input.command === "string" ? input.command : "") ||
                (typeof input.pattern === "string" ? input.pattern : "");
              send({ type: "tool", turnId, toolUseId: id, name: event.part.tool ?? "tool", summary });
              send({ type: "tool-done", turnId, toolUseId: id, isError: event.part.state?.status === "error" });
            } else if (event.type === "error") {
              failure = openCodeErrorMessage(event);
            }
          },
        });
        if (abort.signal.aborted) send({ type: "done", turnId, isError: false, interrupted: true });
        else if (failure) send({ type: "error", turnId, message: `OpenCode: ${failure}` });
        else send({ type: "done", turnId, sessionId: sessionId ?? undefined, isError: false });
      } catch (err) {
        if (abort.signal.aborted) send({ type: "done", turnId, isError: false, interrupted: true });
        else
          send({
            type: "error",
            turnId,
            message: failure ? `OpenCode: ${failure}` : err instanceof Error ? err.message : String(err),
          });
      } finally {
        if (turn?.id === turnId) turn = null;
      }
    };

    /**
     * Cursor turn: `agent --print --output-format stream-json`. Like OpenCode it can't stop
     * to ask, so Ask mode uses Cursor's read-only ask mode and Auto-edit runs with --force.
     */
    const runCursorTurn = async (msg: Extract<ChatClientMessage, { type: "send" }>) => {
      const turnId = msg.turnId;
      const abort = new AbortController();
      turn = { id: turnId, abort };
      const resumeId = sessionFor("cursor", msg.sessionId);
      let chatId: string | null = resumeId ?? null;
      let sawText = false;
      let failure: string | null = null;
      let isError = false;
      const started = new Set<string>();
      const finished = new Set<string>();
      try {
        await runCursor({
          cwd: options.projectRoot,
          prompt: `${resumeId ? "" : `${JOT_SYSTEM_APPEND}\n\n`}${
            msg.mode === "ask"
              ? "You're in Ask mode: you can read files but not change them or run commands. If a change is needed, describe it and suggest switching to Auto-edit."
              : "You're in Auto-edit mode: you can edit files. Only run shell commands when the user asks for it."
          }\n\n${buildPrompt(msg.text, msg.context)}`,
          sessionId: resumeId,
          model: options.getModel?.() || undefined,
          mode: msg.mode === "auto-edit" ? "edit" : "ask",
          signal: abort.signal,
          onEvent: (event) => {
            if (event.session_id && event.session_id !== chatId) {
              chatId = event.session_id;
              send({ type: "session", turnId, sessionId: CURSOR_SESSION_PREFIX + chatId, model: event.model || "Cursor" });
            } else if (event.type === "system" && event.subtype === "init" && event.model && chatId) {
              send({ type: "session", turnId, sessionId: CURSOR_SESSION_PREFIX + chatId, model: event.model });
            }
            if (event.type === "assistant") {
              const text = cursorText(event);
              if (text) {
                send({ type: "text-delta", turnId, text: (sawText ? "\n\n" : "") + text });
                sawText = true;
              }
            } else if (event.type === "tool_call") {
              const id = event.call_id ?? crypto.randomUUID();
              const tool = cursorTool(event);
              if (!started.has(id)) {
                started.add(id);
                send({ type: "tool", turnId, toolUseId: id, name: tool.name, summary: tool.summary });
              }
              if (event.subtype === "completed" && !finished.has(id)) {
                finished.add(id);
                send({ type: "tool-done", turnId, toolUseId: id, isError: tool.isError });
              }
            } else if (event.type === "result") {
              isError = Boolean(event.is_error);
              if (isError) failure = cursorErrorMessage(event);
              else if (!sawText && typeof event.result === "string" && event.result.trim()) {
                send({ type: "text-delta", turnId, text: event.result });
                sawText = true;
              }
            } else if (event.type === "error") {
              failure = cursorErrorMessage(event);
            }
          },
        });
        // Close any tool the stream didn't report as finished
        for (const id of started) if (!finished.has(id)) send({ type: "tool-done", turnId, toolUseId: id, isError: false });
        if (abort.signal.aborted) send({ type: "done", turnId, isError: false, interrupted: true });
        else if (failure) send({ type: "error", turnId, message: `Cursor: ${failure}` });
        else
          send({
            type: "done",
            turnId,
            sessionId: chatId ? CURSOR_SESSION_PREFIX + chatId : undefined,
            isError,
          });
      } catch (err) {
        if (abort.signal.aborted) send({ type: "done", turnId, isError: false, interrupted: true });
        else
          send({
            type: "error",
            turnId,
            message: failure ? `Cursor: ${failure}` : err instanceof Error ? err.message : String(err),
          });
      } finally {
        if (turn?.id === turnId) turn = null;
      }
    };

    const runTurn = async (msg: Extract<ChatClientMessage, { type: "send" }>) => {
      const agent = options.getAgent();
      if (agent === "opencode") return runOpenCodeTurn(msg);
      if (agent === "cursor") return runCursorTurn(msg);
      const turnId = msg.turnId;
      const abort = new AbortController();
      turn = { id: turnId, abort };

      const canUseTool: CanUseTool = (toolName, input, { signal }) =>
        new Promise<PermissionResult>((resolve) => {
          const requestId = crypto.randomUUID();
          pendingPermissions.set(requestId, resolve);
          signal.addEventListener("abort", () => {
            if (pendingPermissions.delete(requestId)) resolve({ behavior: "deny", message: "Cancelled." });
          });
          send({ type: "permission-request", turnId, requestId, toolName, input });
        });

      let sawText = false;
      try {
        const q = query({
          prompt: buildPrompt(msg.text, msg.context),
          options: {
            cwd: options.projectRoot,
            resume: sessionFor("claude", msg.sessionId),
            includePartialMessages: true,
            settingSources: ["user", "project", "local"],
            systemPrompt: { type: "preset", preset: "claude_code", append: JOT_SYSTEM_APPEND },
            permissionMode: msg.mode === "auto-edit" ? "acceptEdits" : "default",
            canUseTool,
            abortController: abort,
          },
        });

        for await (const m of q) {
          if (m.type === "system" && m.subtype === "init") {
            send({ type: "session", turnId, sessionId: m.session_id, model: m.model });
          } else if (m.type === "stream_event" && m.parent_tool_use_id === null) {
            const ev = m.event;
            if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") {
              sawText = true;
              send({ type: "text-delta", turnId, text: ev.delta.text });
            } else if (ev.type === "content_block_start" && ev.content_block.type === "text" && sawText) {
              // New text block after tool calls: separate paragraphs
              send({ type: "text-delta", turnId, text: "\n\n" });
            }
          } else if (m.type === "assistant" && m.parent_tool_use_id === null) {
            for (const block of m.message.content) {
              if (block.type === "tool_use") {
                const input = (block.input ?? {}) as Record<string, unknown>;
                send({
                  type: "tool",
                  turnId,
                  toolUseId: block.id,
                  name: block.name,
                  summary: summarizeToolInput(block.name, input),
                });
              }
            }
          } else if (m.type === "user" && m.parent_tool_use_id === null && Array.isArray(m.message.content)) {
            for (const block of m.message.content) {
              if (typeof block === "object" && block && "type" in block && block.type === "tool_result") {
                send({
                  type: "tool-done",
                  turnId,
                  toolUseId: block.tool_use_id,
                  isError: Boolean(block.is_error),
                });
              }
            }
          } else if (m.type === "result") {
            send({
              type: "done",
              turnId,
              sessionId: m.session_id,
              isError: m.is_error,
              error: m.subtype === "success" ? undefined : m.subtype,
              costUsd: m.total_cost_usd,
            });
          }
        }
      } catch (err) {
        if (abort.signal.aborted) {
          send({ type: "done", turnId, isError: false, interrupted: true });
        } else {
          send({ type: "error", turnId, message: err instanceof Error ? err.message : String(err) });
        }
      } finally {
        denyAllPending("Turn ended.");
        if (turn?.id === turnId) turn = null;
      }
    };

    ws.on("message", (raw) => {
      let msg: ChatClientMessage;
      try {
        msg = JSON.parse(String(raw)) as ChatClientMessage;
      } catch {
        return;
      }
      if (msg.type === "send" && typeof msg.text === "string" && typeof msg.turnId === "string") {
        if (turn) {
          send({ type: "error", turnId: msg.turnId, message: "Still answering. Stop it first." });
          return;
        }
        void runTurn(msg);
      } else if (msg.type === "permission" && typeof msg.requestId === "string") {
        const resolve = pendingPermissions.get(msg.requestId);
        if (!resolve) return;
        pendingPermissions.delete(msg.requestId);
        resolve(
          msg.allow
            ? { behavior: "allow" }
            : { behavior: "deny", message: msg.message || "The user rejected this action in jot." }
        );
      } else if (msg.type === "interrupt") {
        denyAllPending("Interrupted by the user.");
        turn?.abort.abort();
      }
    });

    ws.on("close", () => {
      sockets.delete(ws);
      denyAllPending("Chat closed.");
      turn?.abort.abort();
    });
  });

  return {
    handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer) {
      if (!options.isLocalOrigin(req.headers.origin)) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
    },
    close() {
      for (const ws of sockets) ws.close();
      wss.close();
    },
  };
}
