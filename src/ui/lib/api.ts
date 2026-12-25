import type {
  AgentSetting,
  AgentStatus,
  CodeFile,
  DiagramSummary,
  JotConfigResponse,
  JotDocument,
  JotSummary,
  OpenSpecFile,
  PlansResponse,
  PlanSummary,
  SaveDiagramPayload,
  SaveJotPayload,
  SnapshotCommit,
  SnapshotResult,
  SnapshotStatus,
  ValidationResult,
  WorkspaceEvent,
} from "@shared/types";

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export const jotApi = {
  getConfig(): Promise<JotConfigResponse> {
    return requestJson<JotConfigResponse>("/api/config");
  },

  updateConfig(
    patch: { planner?: "openspec" | "none"; agent?: AgentSetting; opencodeModel?: string; cursorModel?: string },
    scope: "project" | "system" | "both" = "project"
  ): Promise<JotConfigResponse> {
    return requestJson<JotConfigResponse>("/api/config", {
      method: "PATCH",
      body: JSON.stringify({ ...patch, scope }),
    });
  },

  getSnapshotStatus(): Promise<SnapshotStatus> {
    return requestJson<SnapshotStatus>("/api/snapshot");
  },

  takeSnapshot(options: { push?: boolean; message?: string } = {}): Promise<SnapshotResult> {
    return requestJson<SnapshotResult>("/api/snapshot", { method: "POST", body: JSON.stringify(options) });
  },

  initGit(): Promise<SnapshotStatus> {
    return requestJson<SnapshotStatus>("/api/snapshot/init", { method: "POST", body: "{}" });
  },

  jotHistory(slug: string): Promise<SnapshotCommit[]> {
    return requestJson<SnapshotCommit[]>(`/api/jots/${encodeURIComponent(slug)}/history`);
  },

  jotVersion(slug: string, hash: string): Promise<{ content: string }> {
    return requestJson<{ content: string }>(`/api/jots/${encodeURIComponent(slug)}/history/${hash}`);
  },

  restoreJot(slug: string, hash: string): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>(`/api/jots/${encodeURIComponent(slug)}/restore`, {
      method: "POST",
      body: JSON.stringify({ hash }),
    });
  },

  getAgents(): Promise<AgentStatus> {
    return requestJson<AgentStatus>("/api/agents");
  },

  /**
   * @jotai: asks the active agent to write at the cursor. Calls onText with the text
   * so far while it streams, and resolves with the final markdown.
   */
  async inlineAi(
    request: { prompt: string; before: string; after: string; title?: string },
    onText: (text: string) => void,
    signal: AbortSignal
  ): Promise<string> {
    const res = await fetch("/api/ai/inline", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
      signal,
    });
    if (!res.ok || !res.body) {
      const err = await res.json().catch(() => null);
      throw new Error((err as { error?: string } | null)?.error ?? `Request failed (${res.status}).`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line) as { type: string; text?: string; message?: string };
        if (msg.type === "text" && msg.text !== undefined) onText(msg.text);
        else if (msg.type === "done") return msg.text ?? "";
        else if (msg.type === "error") throw new Error(msg.message ?? "The AI request failed.");
      }
    }
    throw new Error("The AI request ended early.");
  },

  reinstallSkill(): Promise<{ ok: boolean; skillPath: string }> {
    return requestJson<{ ok: boolean; skillPath: string }>("/api/skill/reinstall", {
      method: "POST",
    });
  },

  async listJots(): Promise<JotSummary[]> {
    const res = await requestJson<{ jots: JotSummary[] }>("/api/jots");
    return res.jots;
  },

  async getJot(slug: string): Promise<JotDocument> {
    const res = await requestJson<{ jot: JotDocument }>(`/api/jots/${encodeURIComponent(slug)}`);
    return res.jot;
  },

  async saveJot(payload: SaveJotPayload): Promise<JotDocument> {
    const res = await requestJson<{ jot: JotDocument }>("/api/jots", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return res.jot;
  },

  deleteJot(slug: string): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>(`/api/jots/${encodeURIComponent(slug)}`, {
      method: "DELETE",
    });
  },

  async listDiagrams(): Promise<DiagramSummary[]> {
    const res = await requestJson<{ diagrams: DiagramSummary[] }>("/api/diagrams");
    return res.diagrams;
  },

  async getDiagram(name: string): Promise<{ name: string; sceneJson: string; hasSvg: boolean }> {
    const res = await requestJson<{ diagram: { name: string; sceneJson: string; hasSvg: boolean } }>(
      `/api/diagrams/${encodeURIComponent(name)}`
    );
    return res.diagram;
  },

  saveDiagram(payload: SaveDiagramPayload): Promise<{
    name: string;
    markdownEmbed: string;
    excalidrawPath: string;
    svgPath: string;
  }> {
    return requestJson("/api/diagrams", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  uploadImage(dataUrl: string, fileName?: string): Promise<{
    fileName: string;
    markdownEmbed: string;
  }> {
    return requestJson("/api/images", {
      method: "POST",
      body: JSON.stringify({ dataUrl, fileName }),
    });
  },

  getPlans(): Promise<PlansResponse> {
    return requestJson<PlansResponse>("/api/plans");
  },

  initPlanner(): Promise<PlansResponse & { output: string }> {
    return requestJson("/api/plans/init", { method: "POST" });
  },

  async createPlan(name: string, sourceJot?: string): Promise<PlanSummary> {
    const res = await requestJson<{ plan: PlanSummary }>("/api/plans", {
      method: "POST",
      body: JSON.stringify({ name, sourceJot }),
    });
    return res.plan;
  },

  /** Make (or find) the plan's worktree and branch; returns where to start the agent and what to run. */
  applyPlan(name: string): Promise<{ projectDir: string; root: string; branch: string; created: boolean; command: string }> {
    return requestJson(`/api/plans/${encodeURIComponent(name)}/apply`, { method: "POST" });
  },

    removePlanWorktree(name: string): Promise<{ removed: boolean }> {
    return requestJson(`/api/plans/${encodeURIComponent(name)}/worktree`, { method: "DELETE" });
  },

    validatePlan(name: string): Promise<ValidationResult> {
    return requestJson<ValidationResult>(`/api/plans/${encodeURIComponent(name)}/validate`, {
      method: "POST",
    });
  },

  listCodeFiles(): Promise<{ files: string[]; truncated: boolean }> {
    return requestJson<{ files: string[]; truncated: boolean }>("/api/code/files");
  },

  /** A project file for the read-only viewer; `cwd` resolves paths clicked in a terminal. */
  async readCodeFile(path: string, cwd?: string): Promise<CodeFile> {
    const params = new URLSearchParams({ path });
    if (cwd) params.set("cwd", cwd);
    const res = await requestJson<{ file: CodeFile }>(`/api/code/file?${params}`);
    return res.file;
  },

  /** Whether a path (as printed in a terminal) is a project file; null if not. */
  async resolveCodePath(path: string, cwd?: string): Promise<{ path: string; absPath: string } | null> {
    const params = new URLSearchParams({ path });
    if (cwd) params.set("cwd", cwd);
    const res = await fetch(`/api/code/resolve?${params}`);
    if (!res.ok) return null;
    const data = (await res.json()) as { path: string; absPath: string; isFile: boolean };
    return data.isFile ? data : null;
  },

  codeRawUrl(absPath: string): string {
    return `/api/code/raw?${new URLSearchParams({ path: absPath })}`;
  },

  async readOpenSpecFile(path: string): Promise<OpenSpecFile> {
    const res = await requestJson<{ file: OpenSpecFile }>(
      `/api/openspec/file?path=${encodeURIComponent(path)}`
    );
    return res.file;
  },

  async writeOpenSpecFile(path: string, content: string): Promise<OpenSpecFile> {
    const res = await requestJson<{ file: OpenSpecFile }>("/api/openspec/file", {
      method: "PUT",
      body: JSON.stringify({ path, content }),
    });
    return res.file;
  },

  /** Subscribe to file-watcher events (jots, diagrams, plans changing on disk). */
  subscribeWorkspaceEvents(onEvent: (events: WorkspaceEvent[]) => void): () => void {
    const source = new EventSource("/api/events");
    source.onmessage = (msg) => {
      try {
        onEvent(JSON.parse(String(msg.data)) as WorkspaceEvent[]);
      } catch {
        // ignore malformed events
      }
    };
    return () => source.close();
  },
};
