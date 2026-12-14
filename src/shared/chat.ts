/** WebSocket protocol between the jot chat panel and the Agent SDK bridge (/ws/chat). */

export type ChatMode = "ask" | "auto-edit";

/** What the user has open, attached to each message as context chips. */
export interface ChatContext {
  jot?: { slug: string; title: string; dirty?: boolean };
  plan?: { name: string; path: string; status?: "proposed" | "in-progress" | "done" | "archived" };
  selection?: string;
  diagrams?: string[];
}

export type ChatClientMessage =
  | {
      type: "send";
      turnId: string;
      text: string;
      /** Claude Code session to resume, so the conversation keeps its memory. */
      sessionId?: string | null;
      mode: ChatMode;
      context?: ChatContext;
    }
  | { type: "permission"; requestId: string; allow: boolean; message?: string }
  | { type: "interrupt" };

export type ChatServerMessage =
  | { type: "session"; turnId: string; sessionId: string; model?: string }
  | { type: "text-delta"; turnId: string; text: string }
  | { type: "tool"; turnId: string; toolUseId: string; name: string; summary: string }
  | { type: "tool-done"; turnId: string; toolUseId: string; isError: boolean }
  | {
      type: "permission-request";
      turnId: string;
      requestId: string;
      toolName: string;
      input: Record<string, unknown>;
    }
  | {
      type: "done";
      turnId: string;
      sessionId?: string;
      isError: boolean;
      error?: string;
      interrupted?: boolean;
      costUsd?: number;
    }
  | { type: "error"; turnId?: string; message: string };
