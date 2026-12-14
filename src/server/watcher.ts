import fs from "node:fs";
import path from "node:path";
import type { WorkspaceEvent } from "../shared/types.js";

interface WatcherOptions {
  jotsDir: string;
  openspecDir: string;
  projectRoot: string;
  debounceMs?: number;
}

export interface WorkspaceWatcher {
  subscribe: (listener: (events: WorkspaceEvent[]) => void) => () => void;
  close: () => void;
}

function classifyJotsPath(rel: string): WorkspaceEvent | null {
  const normalized = rel.split(path.sep).join("/");
  if (!normalized || normalized.startsWith(".") || normalized === "config.json") return null;
  if (normalized.startsWith("diagrams/")) return { scope: "diagrams", path: normalized.slice("diagrams/".length) };
  if (normalized.startsWith("assets/")) return { scope: "assets", path: normalized.slice("assets/".length) };
  if (normalized.endsWith(".md")) return { scope: "jots", path: normalized };
  return null;
}

/**
 * Watches jots/ and openspec/ so the UI updates when Claude Code, the
 * OpenSpec CLI, git or another editor changes files. Events are batched
 * and de-duplicated over a short debounce window.
 */
export function createWorkspaceWatcher(options: WatcherOptions): WorkspaceWatcher {
  const listeners = new Set<(events: WorkspaceEvent[]) => void>();
  const watchers: fs.FSWatcher[] = [];
  const pending = new Map<string, WorkspaceEvent>();
  let timer: NodeJS.Timeout | null = null;
  let openspecWatcher: fs.FSWatcher | null = null;

  const flush = () => {
    timer = null;
    if (pending.size === 0) return;
    const batch = [...pending.values()];
    pending.clear();
    for (const listener of listeners) {
      try {
        listener(batch);
      } catch {
        // a broken client shouldn't stop the others
      }
    }
  };

  const queue = (event: WorkspaceEvent | null) => {
    if (!event) return;
    pending.set(`${event.scope}:${event.path}`, event);
    if (!timer) timer = setTimeout(flush, options.debounceMs ?? 150);
  };

  const safeWatch = (dir: string, onChange: (rel: string) => void): fs.FSWatcher | null => {
    try {
      const w = fs.watch(dir, { recursive: true }, (_type, filename) => {
        if (filename) onChange(String(filename));
      });
      w.on("error", () => undefined);
      watchers.push(w);
      return w;
    } catch {
      return null;
    }
  };

  if (fs.existsSync(options.jotsDir)) {
    safeWatch(options.jotsDir, (rel) => queue(classifyJotsPath(rel)));
  }

  const watchOpenspec = () => {
    if (openspecWatcher || !fs.existsSync(options.openspecDir)) return;
    openspecWatcher = safeWatch(options.openspecDir, (rel) => {
      const normalized = rel.split(path.sep).join("/");
      if (normalized.split("/").some((seg) => seg.startsWith(".") && seg !== ".openspec.yaml")) return;
      queue({ scope: "plans", path: normalized });
    });
  };
  watchOpenspec();

  // openspec/ may be created later (`openspec init` from the UI or terminal)
  try {
    const rootWatcher = fs.watch(options.projectRoot, (_type, filename) => {
      if (String(filename) === path.basename(options.openspecDir)) {
        watchOpenspec();
        queue({ scope: "plans", path: "" });
      }
    });
    rootWatcher.on("error", () => undefined);
    watchers.push(rootWatcher);
  } catch {
    // project root not watchable; plans still refresh on demand
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close() {
      if (timer) clearTimeout(timer);
      for (const w of watchers) {
        try {
          w.close();
        } catch {
          // ignore
        }
      }
      listeners.clear();
    },
  };
}
