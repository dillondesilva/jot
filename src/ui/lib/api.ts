import type {
  DiagramSummary,
  JotConfigResponse,
  JotDocument,
  JotSummary,
  OpenSpecFile,
  PlansResponse,
  PlanSummary,
  SaveDiagramPayload,
  SaveJotPayload,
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
    patch: { planner?: "openspec" | "none" },
    scope: "project" | "system" | "both" = "project"
  ): Promise<JotConfigResponse> {
    return requestJson<JotConfigResponse>("/api/config", {
      method: "PATCH",
      body: JSON.stringify({ ...patch, scope }),
    });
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

  validatePlan(name: string): Promise<ValidationResult> {
    return requestJson<ValidationResult>(`/api/plans/${encodeURIComponent(name)}/validate`, {
      method: "POST",
    });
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
