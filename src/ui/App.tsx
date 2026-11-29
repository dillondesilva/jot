import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { Feather, Plus, Settings, Terminal as TerminalIcon } from "lucide-react";
import { DEFAULT_MAX_WORDS, type JotConfigResponse, type JotSummary } from "@shared/types";
import { jotApi } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { JotSidebar } from "@/components/JotSidebar";
import { JotEditor } from "@/components/JotEditor";
import { SettingsDialog } from "@/components/SettingsDialog";
import { TerminalPane, type TerminalPaneHandle } from "@/components/TerminalPane";
import { cn } from "@/lib/utils";

export function App() {
  const [config, setConfig] = useState<JotConfigResponse | null>(null);
  const [jots, setJots] = useState<JotSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);

  const [activeSlug, setActiveSlug] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mobilePane, setMobilePane] = useState<"editor" | "terminal">("editor");
  const [splitPercent, setSplitPercent] = useState(56);

  const terminalRef = useRef<TerminalPaneHandle | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const isResizingRef = useRef(false);

  const maxWords = config?.effective.maxWords ?? DEFAULT_MAX_WORDS;

  const refreshJots = useCallback(async () => {
    const list = await jotApi.listJots();
    setJots(list);
    return list;
  }, []);

  const loadJot = useCallback(async (slug: string) => {
    setSaveError(null);
    const doc = await jotApi.getJot(slug);
    setActiveSlug(doc.slug);
    setTitle(doc.title);
    setBody(doc.body);
    setIsDirty(false);
    setLastSavedAt(doc.updatedAt);
  }, []);

  const startNewJot = useCallback((initialTitle = "") => {
    setActiveSlug(null);
    setTitle(initialTitle);
    setBody("");
    setIsDirty(false);
    setSaveError(null);
    setLastSavedAt(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function boot() {
      try {
        const [cfg, list] = await Promise.all([jotApi.getConfig(), jotApi.listJots()]);
        if (cancelled) return;
        setConfig(cfg);
        setJots(list);

        const params = new URLSearchParams(window.location.search);
        const mode = params.get("mode");
        const initialTitle = params.get("title") ?? "";
        const requestedSlug = params.get("slug");

        if (mode === "new") {
          startNewJot(initialTitle);
        } else if (requestedSlug) {
          try {
            await loadJot(requestedSlug);
          } catch {
            startNewJot();
          }
        } else if (list.length > 0) {
          await loadJot(list[0].slug);
        } else {
          startNewJot();
        }
      } catch (err) {
        if (!cancelled) {
          setBootError(err instanceof Error ? err.message : "Could not connect to jot server.");
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }
    void boot();
    return () => {
      cancelled = true;
    };
  }, [loadJot, startNewJot]);

  const handleSave = useCallback(async (): Promise<string | null> => {
    setIsSaving(true);
    setSaveError(null);
    try {
      const saved = await jotApi.saveJot({
        slug: activeSlug ?? undefined,
        title,
        body,
      });
      setActiveSlug(saved.slug);
      setTitle(saved.title);
      setBody(saved.body);
      setIsDirty(false);
      setLastSavedAt(saved.updatedAt);
      await refreshJots();
      return saved.slug;
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Failed to save jot.");
      return null;
    } finally {
      setIsSaving(false);
    }
  }, [activeSlug, title, body, refreshJots]);

  const handleDelete = useCallback(
    async (slugToDelete: string) => {
      await jotApi.deleteJot(slugToDelete);
      const list = await refreshJots();
      if (slugToDelete === activeSlug) {
        if (list.length > 0) {
          await loadJot(list[0].slug);
        } else {
          startNewJot();
        }
      }
    },
    [activeSlug, loadJot, refreshJots, startNewJot]
  );

  const handleAttachToTerminal = useCallback(async () => {
    let targetSlug = activeSlug;
    if (!targetSlug || isDirty) {
      const savedSlug = await handleSave();
      if (!savedSlug) return;
      targetSlug = savedSlug;
    }
    setMobilePane("terminal");
    terminalRef.current?.sendCommand(`/jot-attach ${targetSlug}`, true);
  }, [activeSlug, isDirty, handleSave]);

  // Keyboard shortcut: Cmd/Ctrl + S to save
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void handleSave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleSave]);

  // Resizable split pane drag handlers
  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      if (!isResizingRef.current || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const pct = ((e.clientX - rect.left) / rect.width) * 100;
      setSplitPercent(Math.max(36, Math.min(72, pct)));
    };
    const onMouseUp = () => {
      isResizingRef.current = false;
      document.body.style.cursor = "";
    };
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, []);

  if (bootError) {
    return (
      <div className="flex h-full items-center justify-center bg-stone-50 p-6">
        <div className="max-w-md rounded-2xl border border-stone-200 bg-white p-6 text-center shadow-sm space-y-2">
          <h1 className="text-base font-semibold text-stone-900">Jot server unavailable</h1>
          <p className="text-sm text-stone-500">{bootError}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col bg-stone-50 text-stone-900">
      {/* Minimal top bar */}
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-stone-200/80 bg-white/90 px-4 backdrop-blur-sm">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-stone-900 text-amber-300 shadow-sm">
              <Feather className="h-3.5 w-3.5" />
            </div>
            <span className="text-sm font-semibold tracking-tight text-stone-900">jot</span>
          </div>

          <div className="h-4 w-px bg-stone-200" />

          <JotSidebar
            jots={jots}
            activeSlug={activeSlug}
            maxWords={maxWords}
            onSelect={(s) => void loadJot(s)}
            onCreateNew={() => startNewJot()}
            onDelete={(s) => void handleDelete(s)}
          />

          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => startNewJot()}
            className="gap-1 text-stone-600"
          >
            <Plus className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">New</span>
          </Button>
        </div>

        <div className="flex items-center gap-2">
          {/* Mobile pane toggle */}
          <div className="inline-flex rounded-lg border border-stone-200 bg-stone-100 p-0.5 text-xs lg:hidden">
            <button
              type="button"
              onClick={() => setMobilePane("editor")}
              className={cn(
                "rounded-md px-2.5 py-1 font-medium",
                mobilePane === "editor" ? "bg-white text-stone-900 shadow-sm" : "text-stone-500"
              )}
            >
              Jot
            </button>
            <button
              type="button"
              onClick={() => setMobilePane("terminal")}
              className={cn(
                "inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium",
                mobilePane === "terminal" ? "bg-white text-stone-900 shadow-sm" : "text-stone-500"
              )}
            >
              <TerminalIcon className="h-3 w-3" />
              Terminal
            </button>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setSettingsOpen(true)}
            className="gap-1.5 text-stone-600"
            title="Jot system settings"
          >
            <Settings className="h-3.5 w-3.5" />
            <span className="hidden sm:inline font-mono text-xs">{maxWords}w max</span>
          </Button>
        </div>
      </header>

      {/* Main split workspace: Jot composer on left, live terminal on right */}
      <main
        ref={containerRef}
        style={
          {
            "--split-left": `${splitPercent}%`,
            "--split-right": `${100 - splitPercent}%`,
          } as CSSProperties
        }
        className="relative flex flex-1 min-h-0 overflow-hidden"
      >
        <div
          className={cn(
            "h-full min-w-0 w-full lg:w-[var(--split-left)] lg:shrink-0",
            mobilePane === "terminal" ? "hidden lg:block" : "block"
          )}
        >
          {loading ? (
            <div className="flex h-full items-center justify-center text-sm text-stone-400">
              Loading workspace...
            </div>
          ) : (
            <JotEditor
              slug={activeSlug}
              title={title}
              body={body}
              maxWords={maxWords}
              isDirty={isDirty}
              isSaving={isSaving}
              saveError={saveError}
              lastSavedAt={lastSavedAt}
              onTitleChange={(next) => {
                setTitle(next);
                setIsDirty(true);
              }}
              onBodyChange={(next) => {
                setBody(next);
                setIsDirty(true);
              }}
              onSave={handleSave}
              onAttachToTerminal={handleAttachToTerminal}
            />
          )}
        </div>

        {/* Desktop resize handle */}
        <div
          role="separator"
          aria-orientation="vertical"
          onMouseDown={() => {
            isResizingRef.current = true;
            document.body.style.cursor = "col-resize";
          }}
          className="hidden lg:block w-1 shrink-0 cursor-col-resize bg-stone-200/80 transition-colors hover:bg-amber-400"
        />

        {/* Right pane: interactive terminal for Claude Code + /jot-attach */}
        <div
          className={cn(
            "h-full min-w-0 w-full lg:w-[var(--split-right)] lg:shrink-0",
            mobilePane === "editor" ? "hidden lg:block" : "block"
          )}
        >
          <TerminalPane
            ref={terminalRef}
            projectRoot={config?.projectRoot}
            activeSlug={activeSlug}
            onAttachCurrent={() => void handleAttachToTerminal()}
          />
        </div>
      </main>

      <SettingsDialog
        open={settingsOpen}
        config={config}
        onOpenChange={setSettingsOpen}
        onConfigUpdated={setConfig}
      />
    </div>
  );
}
