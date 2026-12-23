import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  ArrowUp,
  Check,
  ClipboardList,
  FileText,
  Loader2,
  PenTool,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Square,
  TextSelect,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import { AGENT_NAMES, type AgentKind } from "@shared/types";
import type { ChatClientMessage, ChatContext, ChatMode, ChatServerMessage } from "@shared/chat";
import { cn } from "@/lib/utils";

/* ---------------- transcript model ---------------- */

type ToolItem = { kind: "tool"; id: string; name: string; summary: string; status: "running" | "done" | "error" };
type PermissionItem = {
  kind: "permission";
  requestId: string;
  toolName: string;
  input: Record<string, unknown>;
  status: "pending" | "allowed" | "denied";
};
type TextItem = { kind: "text"; text: string };
type AssistantPart = ToolItem | PermissionItem | TextItem;

type ChatEntry =
  | { role: "user"; id: string; text: string; chips: string[] }
  | {
      role: "assistant";
      id: string;
      parts: AssistantPart[];
      status: "streaming" | "done" | "error" | "interrupted";
      error?: string;
      costUsd?: number;
    };

interface PersistedChat {
  entries: ChatEntry[];
  sessionId: string | null;
}

export interface ChatSurfaceContext {
  /** Live context getter (selection is read at send time). */
  getContext: () => ChatContext;
  /** What's open, for chips and quick actions. */
  view: { kind: "jot"; slug: string | null; title: string } | { kind: "plan" | "spec"; name: string; path: string };
}

interface ChatPanelProps extends ChatSurfaceContext {
  projectRoot?: string;
  /** Set by the parent to send a prompt programmatically (e.g. from a toolbar). */
  queuedPrompt?: { id: number; text: string } | null;
  /** Which agent answers. */
  agent?: AgentKind;
  /** Model override OpenCode or Cursor use, if one is set. */
  agentModel?: string;
}

const autoGrowStyle = { fieldSizing: "content" } as CSSProperties;
const MAX_PERSISTED = 80;

function storageKey(projectRoot?: string) {
  return `jot.chat.v1:${projectRoot ?? "default"}`;
}

function loadChat(projectRoot?: string): PersistedChat {
  try {
    const raw = window.localStorage.getItem(storageKey(projectRoot));
    if (raw) {
      const parsed = JSON.parse(raw) as PersistedChat;
      // A reload ends any in-flight turn
      parsed.entries = parsed.entries.map((e) =>
        e.role === "assistant" && e.status === "streaming" ? { ...e, status: "interrupted" } : e
      );
      return parsed;
    }
  } catch {
    // ignore
  }
  return { entries: [], sessionId: null };
}

function newId() {
  return Math.random().toString(36).slice(2, 10);
}

/* ---------------- permission diff rendering ---------------- */

function DiffLines({ text, sign }: { text: string; sign: "+" | "-" }) {
  const lines = text.split("\n");
  const shown = lines.slice(0, 40);
  return (
    <>
      {shown.map((line, i) => (
        <div
          key={`${sign}${i}`}
          className={cn(
            "whitespace-pre-wrap break-all px-2",
            sign === "+" ? "bg-emerald-50 text-emerald-900" : "bg-red-50 text-red-900"
          )}
        >
          <span className="mr-1.5 select-none opacity-50">{sign}</span>
          {line || " "}
        </div>
      ))}
      {lines.length > shown.length && (
        <div className="px-2 text-stone-400">… {lines.length - shown.length} more lines</div>
      )}
    </>
  );
}

function PermissionBody({ toolName, input }: { toolName: string; input: Record<string, unknown> }) {
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  if (toolName === "Edit") {
    return (
      <div className="overflow-hidden rounded border border-stone-200 font-mono text-[11px] leading-relaxed">
        <DiffLines text={str(input.old_string)} sign="-" />
        <DiffLines text={str(input.new_string)} sign="+" />
      </div>
    );
  }
  if (toolName === "MultiEdit" && Array.isArray(input.edits)) {
    return (
      <div className="space-y-1.5">
        {(input.edits as Record<string, unknown>[]).slice(0, 6).map((edit, i) => (
          <div key={i} className="overflow-hidden rounded border border-stone-200 font-mono text-[11px] leading-relaxed">
            <DiffLines text={str(edit.old_string)} sign="-" />
            <DiffLines text={str(edit.new_string)} sign="+" />
          </div>
        ))}
      </div>
    );
  }
  if (toolName === "Write") {
    return (
      <div className="max-h-56 overflow-auto rounded border border-stone-200 font-mono text-[11px] leading-relaxed">
        <DiffLines text={str(input.content)} sign="+" />
      </div>
    );
  }
  if (toolName === "Bash") {
    return (
      <pre className="whitespace-pre-wrap break-all rounded bg-stone-900 px-2 py-1.5 font-mono text-[11px] text-stone-100">
        $ {str(input.command)}
      </pre>
    );
  }
  return (
    <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-stone-100 px-2 py-1.5 font-mono text-[11px] text-stone-700">
      {JSON.stringify(input, null, 2)}
    </pre>
  );
}

function relPath(path: string, projectRoot?: string) {
  if (projectRoot && path.startsWith(projectRoot + "/")) return path.slice(projectRoot.length + 1);
  return path;
}

/* ---------------- component ---------------- */

export function ChatPanel({ projectRoot, getContext, view, queuedPrompt, agent = "claude", agentModel }: ChatPanelProps) {
  const agentName = AGENT_NAMES[agent];
  const shortName = agent === "claude" ? "Claude" : agentName;
  const [chat, setChat] = useState<PersistedChat>(() => loadChat(projectRoot));
  const [input, setInput] = useState("");
  const [mode, setMode] = useState<ChatMode>(
    () => (window.localStorage.getItem("jot.chat.mode") as ChatMode | null) ?? "ask"
  );
  const [connected, setConnected] = useState(false);
  const [includeOpenDoc, setIncludeOpenDoc] = useState(true);
  const [selectionPreview, setSelectionPreview] = useState("");
  const [model, setModel] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const activeTurnRef = useRef<string | null>(null);
  const lastQueuedRef = useRef<number | null>(null);

  const running = chat.entries.some((e) => e.role === "assistant" && e.status === "streaming");

  // Persist transcript + session id per project
  useEffect(() => {
    try {
      window.localStorage.setItem(
        storageKey(projectRoot),
        JSON.stringify({ ...chat, entries: chat.entries.slice(-MAX_PERSISTED) })
      );
    } catch {
      // ignore quota errors
    }
  }, [chat, projectRoot]);

  useEffect(() => {
    window.localStorage.setItem("jot.chat.mode", mode);
  }, [mode]);

  const updateAssistant = useCallback((turnId: string, fn: (e: Extract<ChatEntry, { role: "assistant" }>) => Extract<ChatEntry, { role: "assistant" }>) => {
    setChat((prev) => ({
      ...prev,
      entries: prev.entries.map((e) => (e.role === "assistant" && e.id === turnId ? fn(e) : e)),
    }));
  }, []);

  const handleServerMessage = useCallback(
    (msg: ChatServerMessage) => {
      switch (msg.type) {
        case "session":
          setChat((prev) => ({ ...prev, sessionId: msg.sessionId }));
          if (msg.model) setModel(msg.model);
          break;
        case "text-delta":
          updateAssistant(msg.turnId, (e) => {
            const parts = [...e.parts];
            const last = parts[parts.length - 1];
            if (last && last.kind === "text") parts[parts.length - 1] = { kind: "text", text: last.text + msg.text };
            else parts.push({ kind: "text", text: msg.text.replace(/^\n+/, "") });
            return { ...e, parts };
          });
          break;
        case "tool":
          updateAssistant(msg.turnId, (e) => ({
            ...e,
            parts: [...e.parts, { kind: "tool", id: msg.toolUseId, name: msg.name, summary: msg.summary, status: "running" }],
          }));
          break;
        case "tool-done":
          updateAssistant(msg.turnId, (e) => ({
            ...e,
            parts: e.parts.map((p) =>
              p.kind === "tool" && p.id === msg.toolUseId ? { ...p, status: msg.isError ? "error" : "done" } : p
            ),
          }));
          break;
        case "permission-request":
          updateAssistant(msg.turnId, (e) => ({
            ...e,
            parts: [
              ...e.parts,
              { kind: "permission", requestId: msg.requestId, toolName: msg.toolName, input: msg.input, status: "pending" },
            ],
          }));
          break;
        case "done":
          activeTurnRef.current = null;
          if (msg.sessionId) setChat((prev) => ({ ...prev, sessionId: msg.sessionId ?? prev.sessionId }));
          updateAssistant(msg.turnId, (e) => ({
            ...e,
            status: msg.interrupted ? "interrupted" : msg.isError ? "error" : "done",
            error: msg.error,
            costUsd: msg.costUsd,
            parts: e.parts.map((p) =>
              p.kind === "permission" && p.status === "pending" ? { ...p, status: "denied" } : p
            ),
          }));
          break;
        case "error":
          if (msg.turnId) {
            activeTurnRef.current = null;
            updateAssistant(msg.turnId, (e) => ({ ...e, status: "error", error: msg.message }));
          }
          break;
      }
    },
    [updateAssistant]
  );

  // WebSocket with reconnect
  useEffect(() => {
    let closed = false;
    let retry = 0;
    let timer: number | undefined;

    const connect = () => {
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws/chat`);
      wsRef.current = ws;
      ws.onopen = () => {
        retry = 0;
        setConnected(true);
      };
      ws.onmessage = (event) => {
        try {
          handleServerMessage(JSON.parse(String(event.data)) as ChatServerMessage);
        } catch {
          // ignore
        }
      };
      ws.onclose = () => {
        setConnected(false);
        // An in-flight turn can't survive a dropped socket
        const turnId = activeTurnRef.current;
        if (turnId) {
          activeTurnRef.current = null;
          updateAssistant(turnId, (e) => ({ ...e, status: "interrupted" }));
        }
        if (!closed) {
          timer = window.setTimeout(connect, Math.min(8000, 500 * 2 ** retry++));
        }
      };
    };
    connect();
    return () => {
      closed = true;
      window.clearTimeout(timer);
      wsRef.current?.close();
    };
  }, [handleServerMessage, updateAssistant]);

  // Auto-scroll on new content
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chat.entries]);

  const wsSend = (msg: ChatClientMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  };

  const contextChips = useMemo(() => {
    const chips: { key: string; label: string; icon: typeof FileText }[] = [];
    if (view.kind === "jot" && view.slug) chips.push({ key: "doc", label: `${view.slug}.md`, icon: FileText });
    if (view.kind !== "jot") chips.push({ key: "doc", label: view.path.split("/").slice(-1)[0] + ` · ${view.name}`, icon: ClipboardList });
    return chips;
  }, [view]);

  const send = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || running || !connected) return;
      const raw = getContext();
      const context: ChatContext = includeOpenDoc ? raw : { selection: raw.selection };
      const chips: string[] = [];
      if (context.jot) chips.push(`${context.jot.slug}.md`);
      if (context.plan) chips.push(context.plan.path.split("/").slice(-1)[0]);
      if (context.selection?.trim()) chips.push(`selection · ${context.selection.trim().split(/\s+/).length}w`);

      const turnId = newId();
      activeTurnRef.current = turnId;
      setChat((prev) => ({
        ...prev,
        entries: [
          ...prev.entries,
          { role: "user", id: newId(), text: trimmed, chips },
          { role: "assistant", id: turnId, parts: [], status: "streaming" },
        ],
      }));
      wsSend({ type: "send", turnId, text: trimmed, sessionId: chat.sessionId, mode, context });
      setInput("");
      setSelectionPreview("");
    },
    [running, connected, getContext, includeOpenDoc, chat.sessionId, mode]
  );

  // Prompts queued from elsewhere in the UI
  useEffect(() => {
    if (!queuedPrompt || queuedPrompt.id === lastQueuedRef.current) return;
    if (!connected || running) return;
    lastQueuedRef.current = queuedPrompt.id;
    send(queuedPrompt.text);
  }, [queuedPrompt, connected, running, send]);

  const answerPermission = (requestId: string, allow: boolean) => {
    wsSend({ type: "permission", requestId, allow });
    setChat((prev) => ({
      ...prev,
      entries: prev.entries.map((e) =>
        e.role === "assistant"
          ? {
              ...e,
              parts: e.parts.map((p) =>
                p.kind === "permission" && p.requestId === requestId ? { ...p, status: allow ? "allowed" : "denied" } : p
              ),
            }
          : e
      ),
    }));
  };

  const quickActions =
    view.kind === "jot"
      ? view.slug
        ? [
            { label: "Tighten this jot", prompt: "Tighten this jot: cut filler and keep every decision. Edit the file directly." },
            { label: "Poke holes", prompt: "What's missing or risky in this jot? Give me the 3 biggest gaps as short bullets." },
            { label: "Plan this jot", prompt: `/jot-plan ${view.slug}` },
          ]
        : [{ label: "Help me start", prompt: "Help me outline a short jot. Ask me two questions first." }]
      : view.kind === "plan"
        ? [
            { label: "What's next?", prompt: "Which unchecked task in this plan should I do next, and why? Be brief." },
            { label: "Check vs source jot", prompt: "Does this plan still match its source jot? List any drift." },
            { label: "Write a follow-up jot", prompt: "This plan is a record, so don't edit it. Draft a short new jot (in jots/) for what should change next, linking the source jot with [[slug]]." },
          ]
        : [{ label: "Summarise spec", prompt: "Summarise this spec's requirements in 5 bullets." }];

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-stone-500">
          <span
            className={cn("h-1.5 w-1.5 shrink-0 rounded-full", connected ? "bg-emerald-500" : "bg-stone-300")}
            title={connected ? "Connected" : "Connecting…"}
          />
          <span className="truncate font-mono">{agent === "claude" ? (model ?? "Claude Code") : agentModel ? `${agentName} · ${agentModel}` : agentName}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <div className="inline-flex rounded-md border border-stone-200 bg-white p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setMode("ask")}
              className={cn(
                "inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium",
                mode === "ask" ? "bg-stone-900 text-white" : "text-stone-500 hover:text-stone-800"
              )}
              title="Ask before editing files or running commands"
            >
              <ShieldCheck className="h-3 w-3" />
              Ask
            </button>
            <button
              type="button"
              onClick={() => setMode("auto-edit")}
              className={cn(
                "inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium",
                mode === "auto-edit" ? "bg-amber-500 text-white" : "text-stone-500 hover:text-stone-800"
              )}
              title="Apply file edits without asking (commands still ask)"
            >
              <Zap className="h-3 w-3" />
              Auto-edit
            </button>
          </div>
          <button
            type="button"
            onClick={() => {
              if (running) return;
              setChat({ entries: [], sessionId: null });
            }}
            disabled={running}
            className="rounded p-1 text-stone-400 hover:bg-stone-200/70 hover:text-stone-800 disabled:opacity-40"
            title="New conversation"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Transcript */}
      <div ref={scrollRef} className="flex-1 space-y-3 overflow-y-auto px-3 pb-3">
        {chat.entries.length === 0 && (
          <div className="mt-6 rounded-xl border border-dashed border-stone-300 bg-white/60 p-4 text-center">
            <Sparkles className="mx-auto mb-2 h-5 w-5 text-amber-500" />
            <p className="text-sm font-medium text-stone-800">Chat with {shortName} about this project</p>
            <p className="mt-1 text-xs text-stone-500">
              {agentName} runs in this project with your skills and CLAUDE.md. It sees what you have open, and edits
              show up live in the editor.
            </p>
          </div>
        )}

        {chat.entries.map((entry) =>
          entry.role === "user" ? (
            <div key={entry.id} className="ml-6 flex flex-col items-end gap-1">
              <div className="whitespace-pre-wrap rounded-2xl rounded-br-md bg-stone-900 px-3 py-2 text-[13px] text-stone-50">
                {entry.text}
              </div>
              {entry.chips.length > 0 && (
                <div className="flex flex-wrap justify-end gap-1">
                  {entry.chips.map((c) => (
                    <span key={c} className="rounded bg-stone-200/70 px-1.5 font-mono text-[10px] text-stone-500">
                      {c}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div key={entry.id} className="space-y-1.5">
              {entry.parts.map((part, i) => {
                if (part.kind === "text") {
                  return (
                    <div
                      key={i}
                      className="prose prose-stone prose-sm max-w-none text-[13px] leading-relaxed prose-p:my-1.5 prose-ul:my-1.5 prose-li:my-0.5 prose-headings:mb-1 prose-headings:mt-3 prose-headings:text-sm prose-pre:my-2 prose-pre:text-[11px] prose-code:rounded prose-code:bg-stone-200/70 prose-code:px-1 prose-code:text-[12px] prose-code:before:content-none prose-code:after:content-none"
                    >
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>{part.text}</ReactMarkdown>
                    </div>
                  );
                }
                if (part.kind === "tool") {
                  return (
                    <div
                      key={part.id}
                      className="flex items-center gap-1.5 rounded-md border border-stone-200 bg-white px-2 py-1 text-[11px] text-stone-600"
                    >
                      {part.status === "running" ? (
                        <Loader2 className="h-3 w-3 shrink-0 animate-spin text-amber-500" />
                      ) : part.status === "error" ? (
                        <X className="h-3 w-3 shrink-0 text-red-500" />
                      ) : (
                        <Check className="h-3 w-3 shrink-0 text-emerald-500" />
                      )}
                      <Wrench className="h-3 w-3 shrink-0 text-stone-400" />
                      <span className="font-medium text-stone-800">{part.name}</span>
                      <span className="truncate font-mono text-stone-400">{relPath(part.summary, projectRoot)}</span>
                    </div>
                  );
                }
                const filePath = typeof part.input.file_path === "string" ? relPath(part.input.file_path, projectRoot) : null;
                return (
                  <div
                    key={part.requestId}
                    className={cn(
                      "rounded-lg border bg-white p-2.5 text-xs shadow-sm",
                      part.status === "pending" ? "border-amber-300 ring-1 ring-amber-100" : "border-stone-200 opacity-80"
                    )}
                  >
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <span className="font-medium text-stone-800">
                        {part.toolName === "Bash" ? "Run command" : part.toolName === "Write" ? "Create file" : `${part.toolName}`}
                        {filePath && <span className="ml-1.5 font-mono font-normal text-stone-500">{filePath}</span>}
                      </span>
                      {part.status !== "pending" && (
                        <span className={cn("text-[10px] font-semibold uppercase", part.status === "allowed" ? "text-emerald-600" : "text-red-500")}>
                          {part.status}
                        </span>
                      )}
                    </div>
                    <PermissionBody toolName={part.toolName} input={part.input} />
                    {part.status === "pending" && (
                      <div className="mt-2 flex justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => answerPermission(part.requestId, false)}
                          className="rounded-md border border-stone-200 px-2.5 py-1 text-[11px] font-medium text-stone-600 hover:bg-stone-50"
                        >
                          Reject
                        </button>
                        <button
                          type="button"
                          onClick={() => answerPermission(part.requestId, true)}
                          className="rounded-md bg-stone-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-stone-800"
                        >
                          Accept
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
              {entry.status === "streaming" && entry.parts.length === 0 && (
                <div className="flex items-center gap-1.5 text-xs text-stone-400">
                  <Loader2 className="h-3 w-3 animate-spin" /> Thinking…
                </div>
              )}
              {entry.status === "error" && (
                <div className="rounded-md border border-red-200 bg-red-50 px-2 py-1 text-[11px] text-red-700">
                  {entry.error ?? "Something went wrong."}
                </div>
              )}
              {entry.status === "interrupted" && <div className="text-[11px] text-stone-400">Stopped.</div>}
              {entry.status === "done" && typeof entry.costUsd === "number" && (
                <div className="text-[10px] text-stone-400">${entry.costUsd.toFixed(3)}</div>
              )}
            </div>
          )
        )}
      </div>

      {/* Composer */}
      <div className="border-t border-stone-200/80 bg-white/70 p-2.5">
        <div className="mb-2 flex flex-wrap gap-1">
          {quickActions.map((a) => (
            <button
              key={a.label}
              type="button"
              disabled={running || !connected}
              onClick={() => send(a.prompt)}
              className="rounded-full border border-stone-200 bg-white px-2 py-0.5 text-[11px] text-stone-600 hover:border-amber-300 hover:bg-amber-50 hover:text-amber-900 disabled:opacity-50"
            >
              {a.label}
            </button>
          ))}
        </div>

        <div className="rounded-xl border border-stone-200 bg-white focus-within:border-stone-300 focus-within:ring-2 focus-within:ring-stone-100">
          <div className="flex flex-wrap items-center gap-1 px-2 pt-2">
            {includeOpenDoc &&
              contextChips.map((chip) => (
                <span
                  key={chip.key}
                  className="inline-flex max-w-full items-center gap-1 rounded-md bg-stone-100 px-1.5 py-0.5 font-mono text-[10px] text-stone-600"
                >
                  <chip.icon className="h-2.5 w-2.5 shrink-0" />
                  <span className="truncate">{chip.label}</span>
                  <button type="button" onClick={() => setIncludeOpenDoc(false)} className="text-stone-400 hover:text-stone-700" title="Don't include">
                    <X className="h-2.5 w-2.5" />
                  </button>
                </span>
              ))}
            {!includeOpenDoc && contextChips.length > 0 && (
              <button
                type="button"
                onClick={() => setIncludeOpenDoc(true)}
                className="rounded-md border border-dashed border-stone-300 px-1.5 py-0.5 text-[10px] text-stone-400 hover:text-stone-700"
              >
                + open document
              </button>
            )}
            {selectionPreview && (
              <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-900">
                <TextSelect className="h-2.5 w-2.5" />
                selection · {selectionPreview.trim().split(/\s+/).length}w
              </span>
            )}
            {view.kind === "jot" && (getContext().diagrams?.length ?? 0) > 0 && includeOpenDoc && (
              <span className="inline-flex items-center gap-1 rounded-md bg-stone-100 px-1.5 py-0.5 text-[10px] text-stone-500">
                <PenTool className="h-2.5 w-2.5" />
                {getContext().diagrams?.length} diagram{(getContext().diagrams?.length ?? 0) > 1 ? "s" : ""}
              </span>
            )}
          </div>
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onFocus={() => setSelectionPreview(getContext().selection ?? "")}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send(input);
              }
            }}
            rows={2}
            style={autoGrowStyle}
            placeholder={connected ? `Ask ${shortName}… (Enter to send, / for skills)` : `Connecting to ${agentName}…`}
            className="max-h-48 min-h-[44px] w-full resize-none bg-transparent px-2.5 py-1.5 text-[13px] text-stone-800 placeholder:text-stone-400 focus:outline-none"
          />
          <div className="flex items-center justify-between px-2 pb-1.5">
            <span className="text-[10px] text-stone-400">
              {agent === "opencode"
                ? mode === "ask"
                  ? "Read-only: switch to Auto-edit to allow edits"
                  : "Edits apply automatically · no commands"
                : agent === "cursor"
                  ? mode === "ask"
                    ? "Read-only: switch to Auto-edit to allow edits"
                    : "Edits and allowed commands run automatically"
                  : mode === "ask"
                  ? "Asks before edits & commands"
                  : "Edits apply automatically"}
            </span>
            {running ? (
              <button
                type="button"
                onClick={() => wsSend({ type: "interrupt" })}
                className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-stone-200 text-stone-700 hover:bg-stone-300"
                title="Stop"
              >
                <Square className="h-3 w-3 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => send(input)}
                disabled={!input.trim() || !connected}
                className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-stone-900 text-white hover:bg-stone-800 disabled:bg-stone-300"
                title="Send"
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
