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
import { filePathLinkProvider, terminalLinkHandler } from "@/lib/terminalLinks";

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
    /** Set while checking that a socket is still alive: input waits rather than risk being lost. */
    const holdRef = useRef(false);
    const [sessionNonce, setSessionNonce] = useNonce();
    const callbacks = useRef({ onTitle, onStatus });
    callbacks.current = { onTitle, onStatus };

    const send = useCallback((msg: Record<string, unknown>) => {
      const ws = wsRef.current;
      const raw = JSON.stringify(msg);
      if (ws && ws.readyState === WebSocket.OPEN && !holdRef.current) ws.send(raw);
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
        // Links apps mark in their output (Claude Code's file:// links) open in jot
        linkHandler: terminalLinkHandler(cwd),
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
      const linksAddon = new WebLinksAddon((_event, uri) => window.open(uri, "_blank", "noopener"));
      term.loadAddon(fitAddon);
      term.loadAddon(linksAddon);
      term.open(container);
      const pathLinks = term.registerLinkProvider(filePathLinkProvider(term, cwd));
      fitAddon.fit();

      termRef.current = term;
      fitRef.current = fitAddon;

      const setStatus = (status: ConnectionState) => callbacks.current.onStatus?.(status);
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      // The shell lives on the server under this id, so a dropped connection can reattach to it
      const sessionId = crypto.randomUUID();
      /** Characters of output received, so a reconnect only gets what was missed. */
      let received = 0;
      let disposed = false;
      let exited = false;
      let attempts = 0;
      let retryTimer: number | null = null;
      let pongTimer: number | null = null;
      let ws: WebSocket;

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

      const scheduleReconnect = () => {
        if (disposed || exited || retryTimer !== null) return;
        // Quick at first, then back off up to 10s
        const delay = Math.min(10_000, 300 * 2 ** attempts);
        attempts += 1;
        retryTimer = window.setTimeout(() => {
          retryTimer = null;
          connect();
        }, delay);
      };

      const connect = () => {
        if (disposed || exited) return;
        setStatus("connecting");
        const params = new URLSearchParams({ session: sessionId });
        if (cwd) params.set("cwd", cwd);
        // `since` tells the server this pane already has output up to here
        if (wsRef.current) params.set("since", String(received));
        const socket = new WebSocket(`${protocol}//${window.location.host}/ws/terminal?${params}`);
        ws = socket;
        wsRef.current = socket;

        socket.onopen = () => {
          attempts = 0;
          holdRef.current = false;
          setStatus("connected");
          sendResize();
          for (const raw of queueRef.current.splice(0)) socket.send(raw);
        };

        socket.onmessage = (event) => {
          if (ws !== socket) return;
          try {
            const msg = JSON.parse(String(event.data)) as {
              type?: string;
              data?: string;
              exitCode?: number;
              resumed?: boolean;
              reset?: boolean;
            };
            if (msg.type === "output" && typeof msg.data === "string") {
              received += msg.data.length;
              term.write(msg.data);
            } else if (msg.type === "attached") {
              if (msg.reset) {
                // The server's copy starts somewhere else: redraw from it
                term.reset();
                received = 0;
                if (!msg.resumed) {
                  term.writeln("\x1b[90m[the previous shell had ended, so this is a new one]\x1b[0m");
                }
              }
            } else if (msg.type === "pong") {
              if (pongTimer !== null) window.clearTimeout(pongTimer);
              pongTimer = null;
              holdRef.current = false;
              for (const raw of queueRef.current.splice(0)) socket.send(raw);
            } else if (msg.type === "title" && typeof msg.data === "string") {
              callbacks.current.onTitle?.(msg.data);
            } else if (msg.type === "exit") {
              exited = true;
              term.writeln(`\r\n\x1b[90m[shell exited with code ${msg.exitCode ?? 0}]\x1b[0m`);
              setStatus("disconnected");
            }
          } catch {
            // ignore malformed messages
          }
        };

        socket.onclose = () => {
          if (ws !== socket || disposed) return;
          setStatus("disconnected");
          scheduleReconnect();
        };
      };

      /**
       * After sleep a socket can look open but be dead. When the window comes back,
       * ask the server for a pong and reconnect if none arrives.
       */
      const checkConnection = () => {
        if (disposed || exited) return;
        if (ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
          if (retryTimer !== null) window.clearTimeout(retryTimer);
          retryTimer = null;
          attempts = 0;
          connect();
          return;
        }
        if (ws.readyState !== WebSocket.OPEN || pongTimer !== null) return;
        const socket = ws;
        holdRef.current = true;
        socket.send(JSON.stringify({ type: "ping" }));
        pongTimer = window.setTimeout(() => {
          pongTimer = null;
          if (ws === socket) {
            // Give up on it: onclose won't fire for the old one, so connect now
            ws.onclose = null;
            socket.close();
            setStatus("disconnected");
            attempts = 0;
            connect();
          }
        }, 3000);
      };
      const onVisible = () => {
        if (document.visibilityState === "visible") checkConnection();
      };
      document.addEventListener("visibilitychange", onVisible);
      window.addEventListener("focus", checkConnection);
      window.addEventListener("online", checkConnection);

      // Closing the window ends the shells too, instead of leaving them for a reattach
      const onPageHide = () => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "close" }));
      };
      window.addEventListener("pagehide", onPageHide);

      connect();

      const dataDisp = term.onData((data) => {
        // Typed while reconnecting: sent once the connection is back
        send({ type: "input", data });
        if (ws.readyState !== WebSocket.OPEN) checkConnection();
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
        disposed = true;
        holdRef.current = false;
        if (retryTimer !== null) window.clearTimeout(retryTimer);
        if (pongTimer !== null) window.clearTimeout(pongTimer);
        document.removeEventListener("visibilitychange", onVisible);
        window.removeEventListener("focus", checkConnection);
        window.removeEventListener("online", checkConnection);
        window.removeEventListener("pagehide", onPageHide);
        ro.disconnect();
        dataDisp.dispose();
        pathLinks.dispose();
        // The tab was closed or restarted: end its shell rather than keep it for a reattach
        const socket = ws;
        if (socket.readyState === WebSocket.CONNECTING) {
          // Closing now would leave the new shell waiting for a reattach: end it once connected
          socket.onopen = () => {
            socket.send(JSON.stringify({ type: "close" }));
            socket.close();
          };
        } else {
          if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "close" }));
          socket.close();
        }
        term.dispose();
        queueRef.current = [];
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
