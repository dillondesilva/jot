import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import {
  ChevronDown,
  ChevronUp,
  Paperclip,
  RotateCcw,
  Sparkles,
  Terminal as TerminalIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface TerminalPaneHandle {
  sendCommand: (command: string, execute?: boolean) => void;
  /**
   * Run a Claude Code slash command. If `claude` is already the foreground
   * process it is typed into the running session; otherwise the server starts
   * `claude "<command>"` in the shell.
   */
  sendClaudeCommand: (command: string) => void;
  focus: () => void;
}

interface TerminalPaneProps {
  projectRoot?: string;
  activeSlug: string | null;
  onAttachCurrent?: () => void;
  /** Drawer mode: when collapsed only the header strip is shown, the shell keeps running. */
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
}

type ConnectionState = "connecting" | "connected" | "disconnected";

export const TerminalPane = forwardRef<TerminalPaneHandle, TerminalPaneProps>(
  function TerminalPane(
    { projectRoot, activeSlug, onAttachCurrent, collapsed = false, onToggleCollapsed },
    ref
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const termRef = useRef<Terminal | null>(null);
    const fitRef = useRef<FitAddon | null>(null);
    const wsRef = useRef<WebSocket | null>(null);
    const [status, setStatus] = useState<ConnectionState>("connecting");
    const [sessionNonce, setSessionNonce] = useState(0);

    const sendRaw = useCallback((data: string) => {
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "input", data }));
      }
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        sendCommand(command: string, execute = true) {
          sendRaw(execute ? `${command}\r` : command);
          termRef.current?.focus();
        },
        sendClaudeCommand(command: string) {
          const ws = wsRef.current;
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "claude-command", data: command }));
          }
          termRef.current?.focus();
        },
        focus() {
          termRef.current?.focus();
        },
      }),
      [sendRaw]
    );

    useEffect(() => {
      const container = containerRef.current;
      if (!container) return;

      const term = new Terminal({
        cursorBlink: true,
        cursorStyle: "bar",
        fontFamily:
          '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
        fontSize: 13,
        lineHeight: 1.35,
        theme: {
          background: "#0e1015",
          foreground: "#e4e4e7",
          cursor: "#f59e0b",
          cursorAccent: "#0e1015",
          selectionBackground: "rgba(245, 158, 11, 0.28)",
          black: "#18181b",
          red: "#f87171",
          green: "#4ade80",
          yellow: "#fbbf24",
          blue: "#60a5fa",
          magenta: "#c084fc",
          cyan: "#22d3ee",
          white: "#e4e4e7",
          brightBlack: "#71717a",
          brightRed: "#fca5a5",
          brightGreen: "#86efac",
          brightYellow: "#fde047",
          brightBlue: "#93c5fd",
          brightMagenta: "#d8b4fe",
          brightCyan: "#67e8f9",
          brightWhite: "#fafafa",
        },
      });

      const fitAddon = new FitAddon();
      const linksAddon = new WebLinksAddon();
      term.loadAddon(fitAddon);
      term.loadAddon(linksAddon);
      term.open(container);
      fitAddon.fit();

      termRef.current = term;
      fitRef.current = fitAddon;

      setStatus("connecting");
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws/terminal`);
      wsRef.current = ws;

      const sendResize = () => {
        // Skip while the drawer is minimised so the shell (and claude's TUI) keep their size
        if (container.clientHeight < 40) return;
        fitAddon.fit();
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              type: "resize",
              cols: term.cols,
              rows: term.rows,
            })
          );
        }
      };

      ws.onopen = () => {
        setStatus("connected");
        sendResize();
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as {
            type?: string;
            data?: string;
            exitCode?: number;
          };
          if (msg.type === "output" && typeof msg.data === "string") {
            term.write(msg.data);
          } else if (msg.type === "exit") {
            term.writeln(`\r\n\x1b[90m[shell exited with code ${msg.exitCode ?? 0}]\x1b[0m`);
            setStatus("disconnected");
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        setStatus("disconnected");
      };

      ws.onerror = () => {
        setStatus("disconnected");
      };

      const dataDisp = term.onData((data) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "input", data }));
        }
      });

      const ro = new ResizeObserver(() => {
        window.requestAnimationFrame(() => {
          try {
            sendResize();
          } catch {
            // ignore resize during unmount
          }
        });
      });
      ro.observe(container);

      return () => {
        ro.disconnect();
        dataDisp.dispose();
        ws.close();
        term.dispose();
        wsRef.current = null;
        termRef.current = null;
        fitRef.current = null;
      };
    }, [sessionNonce]);

    const shortPath = projectRoot ? projectRoot.split("/").slice(-2).join("/") : "workspace";

    return (
      <section className="flex h-full flex-col bg-[#0e1015] text-zinc-200">
        <header
          className={cn(
            "flex h-9 shrink-0 items-center justify-between gap-2 bg-[#12151c] px-3",
            !collapsed && "border-b border-zinc-800/90"
          )}
          onDoubleClick={onToggleCollapsed}
        >
          <div className="flex items-center gap-2 min-w-0">
            {onToggleCollapsed && (
              <button
                type="button"
                onClick={onToggleCollapsed}
                className="rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                title={collapsed ? "Show terminal (Ctrl+`)" : "Minimise terminal (Ctrl+`)"}
                aria-label={collapsed ? "Show terminal" : "Minimise terminal"}
              >
                {collapsed ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </button>
            )}
            <TerminalIcon className="h-3.5 w-3.5 text-zinc-400 shrink-0" />
            <span className="text-xs font-medium text-zinc-200">Terminal</span>
            <span
              className={cn(
                "h-1.5 w-1.5 rounded-full shrink-0",
                status === "connected"
                  ? "bg-emerald-400"
                  : status === "connecting"
                    ? "bg-amber-400 animate-pulse"
                    : "bg-red-400"
              )}
              title={status}
            />
            <span className="hidden sm:inline truncate font-mono text-[11px] text-zinc-500">
              {shortPath}
            </span>
            {collapsed && (
              <span className="hidden md:inline truncate text-[11px] text-zinc-500">
                · minimised, still running
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <Button
              type="button"
              variant="terminal"
              size="xs"
              onClick={() => {
                if (collapsed) onToggleCollapsed?.();
                sendRaw("claude\r");
              }}
              disabled={status !== "connected"}
              title="Start Claude Code in this project"
              className="gap-1 font-mono text-[11px]"
            >
              <Sparkles className="h-3 w-3 text-amber-400" />
              claude
            </Button>

            <Button
              type="button"
              variant="terminal"
              size="xs"
              onClick={() => {
                if (onAttachCurrent) {
                  onAttachCurrent();
                } else {
                  sendRaw(activeSlug ? `/jot-attach ${activeSlug}\r` : "/jot-attach\r");
                }
              }}
              disabled={status !== "connected"}
              title="Send /jot-attach to pass this jot into Claude Code"
              className="gap-1 font-mono text-[11px] border-amber-500/35 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20 hover:text-amber-200"
            >
              <Paperclip className="h-3 w-3" />
              /jot-attach
            </Button>

            <Button
              type="button"
              variant="terminal"
              size="xs"
              onClick={() => setSessionNonce((n) => n + 1)}
              title="Restart shell session"
              className="px-1.5"
            >
              <RotateCcw className="h-3 w-3" />
            </Button>
          </div>
        </header>

        <div
          ref={containerRef}
          className={cn(
            "overflow-hidden pl-2",
            // Keep xterm laid out (not display:none) so it can measure fonts while minimised
            collapsed ? "invisible h-0 flex-none" : "flex-1 min-h-0 pt-1"
          )}
          onClick={() => termRef.current?.focus()}
        />

        <footer className={cn(collapsed && "hidden", "flex items-center justify-between border-t border-zinc-800/80 bg-[#12151c] px-3.5 py-1.5 text-[11px] text-zinc-500 shrink-0")}>
          <span className="truncate">
            Run <code className="font-mono text-zinc-300">claude</code>, then type{" "}
            <code className="font-mono text-amber-300/90">
              /jot-attach {activeSlug ?? "latest"}
            </code>{" "}
            to attach context
          </span>
        </footer>
      </section>
    );
  }
);
