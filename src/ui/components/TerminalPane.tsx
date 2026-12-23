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
import { cn } from "@/lib/utils";

export interface TerminalPaneHandle {
  sendCommand: (command: string, execute?: boolean) => void;
  /**
   * Run an agent slash command. If the agent is already the foreground process
   * it is typed into the running session; otherwise the server starts the agent
   * with the command as its first prompt.
   */
  sendClaudeCommand: (command: string) => void;
  /** Start the active agent (Claude Code, OpenCode or Cursor) if the shell is idle. */
  startAgent: () => void;
  /** Kill the shell and start a fresh one. */
  restart: () => void;
  focus: () => void;
}

export type ConnectionState = "connecting" | "connected" | "disconnected";

interface TerminalPaneProps {
  /** Folder the shell starts in (a plan's worktree); the project folder when unset. */
  cwd?: string;
  /** Hidden panes keep their shell running; only the active one is shown. */
  active?: boolean;
  /** Called with what's in the foreground (the shell, `claude`, `opencode`…). */
  onTitle?: (title: string) => void;
  onStatus?: (status: ConnectionState) => void;
}

export const TerminalPane = forwardRef<TerminalPaneHandle, TerminalPaneProps>(
  function TerminalPane({ cwd, active = true, onTitle, onStatus }, ref) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const termRef = useRef<Terminal | null>(null);
    const fitRef = useRef<FitAddon | null>(null);
    const wsRef = useRef<WebSocket | null>(null);
    /** Messages sent before the socket opened, flushed once it does. */
    const queueRef = useRef<string[]>([]);
    const [sessionNonce, setSessionNonce] = useNonce();
    const callbacks = useRef({ onTitle, onStatus });
    callbacks.current = { onTitle, onStatus };

    const send = useCallback((msg: Record<string, unknown>) => {
      const ws = wsRef.current;
      const raw = JSON.stringify(msg);
      if (ws && ws.readyState === WebSocket.OPEN) ws.send(raw);
      else queueRef.current.push(raw);
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        sendCommand(command: string, execute = true) {
          send({ type: "input", data: execute ? `${command}\r` : command });
          termRef.current?.focus();
        },
        sendClaudeCommand(command: string) {
          send({ type: "claude-command", data: command });
          termRef.current?.focus();
        },
        startAgent() {
          send({ type: "agent-start" });
          termRef.current?.focus();
        },
        restart() {
          setSessionNonce();
        },
        focus() {
          termRef.current?.focus();
        },
      }),
      [send, setSessionNonce]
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

      const setStatus = (status: ConnectionState) => callbacks.current.onStatus?.(status);
      setStatus("connecting");
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(
        `${protocol}//${window.location.host}/ws/terminal${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ""}`
      );
      wsRef.current = ws;

      const sendResize = () => {
        // Skip while hidden so the shell (and the agent's TUI) keep their size
        if (container.clientHeight < 40 || container.clientWidth < 80) return;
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
        for (const raw of queueRef.current.splice(0)) ws.send(raw);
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
          } else if (msg.type === "title" && typeof msg.data === "string") {
            callbacks.current.onTitle?.(msg.data);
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

    // Focus the terminal when its tab is shown
    useEffect(() => {
      if (active) window.requestAnimationFrame(() => termRef.current?.focus());
    }, [active]);

    return (
      <div
        ref={containerRef}
        className={cn("absolute inset-0 overflow-hidden bg-[#0e1015] pl-2 pt-1", !active && "invisible")}
        onClick={() => termRef.current?.focus()}
      />
    );
  }
);

function useNonce(): [number, () => void] {
  const [n, setN] = useState(0);
  return [n, useCallback(() => setN((v) => v + 1), [setN])];
}
