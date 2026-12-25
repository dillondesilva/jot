import { useCallback, useEffect, useRef, useState } from "react";
import { Excalidraw, exportToSvg, getSceneVersion, serializeAsJSON } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI, ExcalidrawInitialDataState } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import { AlertCircle, Check, Loader2, PenTool } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { jotApi } from "@/lib/api";

interface ExcalidrawModalProps {
  open: boolean;
  editingDiagramName: string | null;
  onOpenChange: (open: boolean) => void;
  /** Called after every save; `created` is true for the first save of a new diagram. */
  onSaved: (result: { name: string; markdownEmbed: string; created: boolean }) => void;
  /** Called when a new diagram that was saved at least once is closed, to embed it. */
  onCreatedAndClosed?: (result: { name: string; markdownEmbed: string }) => void;
}

/** How long drawing has to pause before the diagram is written to disk. */
const AUTOSAVE_DELAY_MS = 1200;
const BACKUP_PREFIX = "jot.diagram-backup:";

type SaveState = "idle" | "pending" | "saving" | "saved" | "error";

interface Backup {
  sceneJson: string;
  savedAt: number;
}

function readBackup(key: string): Backup | null {
  try {
    const raw = window.localStorage.getItem(BACKUP_PREFIX + key);
    return raw ? (JSON.parse(raw) as Backup) : null;
  } catch {
    return null;
  }
}

function writeBackup(key: string, sceneJson: string) {
  try {
    window.localStorage.setItem(BACKUP_PREFIX + key, JSON.stringify({ sceneJson, savedAt: Date.now() }));
  } catch {
    // Storage full or blocked: the disk autosave still runs
  }
}

function clearBackup(key: string) {
  try {
    window.localStorage.removeItem(BACKUP_PREFIX + key);
  } catch {
    // ignore
  }
}

function sceneToInitialData(sceneJson: string): ExcalidrawInitialDataState {
  const parsed = JSON.parse(sceneJson) as ExcalidrawInitialDataState;
  return {
    elements: parsed.elements ?? [],
    appState: {
      ...(parsed.appState ?? {}),
      collaborators: new Map(),
      viewBackgroundColor: "#ffffff",
    },
    files: parsed.files ?? {},
  };
}

const EMPTY_SCENE: ExcalidrawInitialDataState = {
  elements: [],
  appState: {
    viewBackgroundColor: "#ffffff",
    currentItemStrokeColor: "#1c1917",
    currentItemRoughness: 1,
  },
};

export function ExcalidrawModal({
  open,
  editingDiagramName,
  onOpenChange,
  onSaved,
  onCreatedAndClosed,
}: ExcalidrawModalProps) {
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const [name, setName] = useState("");
  const [initialData, setInitialData] = useState<ExcalidrawInitialDataState | null>(null);
  const [loading, setLoading] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sceneKey, setSceneKey] = useState(0);
  const [restorable, setRestorable] = useState<Backup | null>(null);

  // The diagram's name on disk once it exists (set by the first save of a new diagram)
  const savedNameRef = useRef<string | null>(null);
  const createdRef = useRef<{ name: string; markdownEmbed: string } | null>(null);
  const savedVersionRef = useRef(-1);
  // The scene version a save in flight is writing, so the events it causes don't queue another
  const savingVersionRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const savingRef = useRef<Promise<void> | null>(null);
  // Which canvas instance is live: events from an older (unmounted or replaced) one are ignored
  const liveKeyRef = useRef(-1);
  // Set while the dialog is closing or closed, so no new autosave can be scheduled
  const closedRef = useRef(true);
  const nameRef = useRef(name);
  nameRef.current = name;
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;

  const backupKey = () => savedNameRef.current ?? editingDiagramName ?? "new";

  useEffect(() => {
    if (!open) {
      // Forget the previous canvas, so reopening never shows (or saves) a stale scene
      closedRef.current = true;
      apiRef.current = null;
      liveKeyRef.current = -1;
      setInitialData(null);
      return;
    }
    closedRef.current = false;
    setError(null);
    setSaveState("idle");
    setLastSavedAt(null);
    savedNameRef.current = editingDiagramName;
    createdRef.current = null;
    savedVersionRef.current = -1;

    if (editingDiagramName) {
      setName(editingDiagramName);
      setLoading(true);
      jotApi
        .getDiagram(editingDiagramName)
        .then((diag) => {
          const backup = readBackup(editingDiagramName);
          // A local backup newer than the file means the last session ended before it saved
          setRestorable(backup && backup.sceneJson !== diag.sceneJson ? backup : null);
          setInitialData(sceneToInitialData(diag.sceneJson));
          setSceneKey((k) => k + 1);
        })
        .catch((err) => {
          setError(err instanceof Error ? err.message : "Failed to load diagram.");
          setInitialData(EMPTY_SCENE);
          setSceneKey((k) => k + 1);
        })
        .finally(() => setLoading(false));
    } else {
      setName("");
      setRestorable(readBackup("new"));
      setInitialData(EMPTY_SCENE);
      setSceneKey((k) => k + 1);
    }
  }, [open, editingDiagramName]);

  /** Writes the current scene to jots/diagrams/ if it changed since the last save. */
  const saveNow = useCallback(async (): Promise<void> => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    // One save at a time; a change made meanwhile is picked up by the next one
    if (savingRef.current) await savingRef.current;
    const api = apiRef.current;
    if (!api) return;
    // Erased elements stay in the scene, marked deleted: an erased drawing still saves as empty
    const elements = api.getSceneElementsIncludingDeleted();
    const version = getSceneVersion(elements);
    if (version === savedVersionRef.current) return;
    const active = elements.filter((el) => !el.isDeleted);
    // Don't create a file for an empty canvas
    if (active.length === 0 && !savedNameRef.current) return;
    // A scene with no elements at all, not even erased ones, is a canvas that was reset or
    // unmounted, not one the user cleared: never write it over a saved diagram
    if (elements.length === 0 && savedNameRef.current) return;

    savingVersionRef.current = version;
    const run = (async () => {
      setSaveState("saving");
      try {
        const appState = api.getAppState();
        const files = api.getFiles();
        const sceneJson = serializeAsJSON(active, appState, files, "local");
        const svg =
          active.length > 0
            ? (
                await exportToSvg({
                  elements: active,
                  appState: { ...appState, exportWithDarkMode: false, exportBackground: true, viewBackgroundColor: "#ffffff" },
                  files,
                  exportPadding: 18,
                })
              ).outerHTML
            : '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>';
        const creating = !savedNameRef.current;
        const saved = await jotApi.saveDiagram({
          name: savedNameRef.current ?? (nameRef.current.trim() || undefined),
          sceneJson,
          svg,
          create: creating,
        });
        if (creating) clearBackup("new");
        savedNameRef.current = saved.name;
        clearBackup(saved.name);
        savedVersionRef.current = version;
        if (creating) {
          createdRef.current = { name: saved.name, markdownEmbed: saved.markdownEmbed };
          setName(saved.name);
        }
        setLastSavedAt(new Date());
        setSaveState("saved");
        setError(null);
        onSavedRef.current({ name: saved.name, markdownEmbed: saved.markdownEmbed, created: creating });
      } catch (err) {
        setSaveState("error");
        setError(err instanceof Error ? err.message : "Could not save diagram.");
      }
    })();
    savingRef.current = run;
    try {
      await run;
    } finally {
      savingRef.current = null;
      savingVersionRef.current = null;
    }
  }, []);

  const handleChange = useCallback(
    (instanceKey: number) => {
      const api = apiRef.current;
      if (!api || closedRef.current || instanceKey !== liveKeyRef.current) return;
      // onChange also fires for selection, zoom and scroll; only drawing changes the version
      const version = getSceneVersion(api.getSceneElementsIncludingDeleted());
      // The first call is the scene as loaded: that's the baseline, not an edit
      if (savedVersionRef.current === -1) {
        savedVersionRef.current = version;
        return;
      }
      if (version === savedVersionRef.current || savingVersionRef.current === version) return;
      writeBackup(backupKey(), serializeAsJSON(api.getSceneElements(), api.getAppState(), api.getFiles(), "local"));
      setSaveState("pending");
      if (timerRef.current) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => void saveNow(), AUTOSAVE_DELAY_MS);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [saveNow]
  );

  // Save before the window closes or reloads
  useEffect(() => {
    if (!open) return;
    const flush = () => {
      if (timerRef.current) void saveNow();
    };
    window.addEventListener("beforeunload", flush);
    return () => window.removeEventListener("beforeunload", flush);
  }, [open, saveNow]);

  const close = async () => {
    if (closedRef.current) return;
    await saveNow();
    // Stop autosaving before the canvas unmounts: once it does, Excalidraw empties its scene
    closedRef.current = true;
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    // Wait for any save still in flight, then let go of the canvas
    if (savingRef.current) await savingRef.current;
    apiRef.current = null;
    onOpenChange(false);
    if (createdRef.current) onCreatedAndClosed?.(createdRef.current);
    createdRef.current = null;
  };

  const restore = () => {
    if (!restorable) return;
    setInitialData(sceneToInitialData(restorable.sceneJson));
    setSceneKey((k) => k + 1);
    setRestorable(null);
    savedVersionRef.current = -2;
    // Save the restored drawing right away
    timerRef.current = window.setTimeout(() => void saveNow(), 300);
  };

  const status =
    saveState === "saving"
      ? "Saving…"
      : saveState === "pending"
        ? "Unsaved changes"
        : saveState === "saved" && lastSavedAt
          ? `Saved ${lastSavedAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
          : saveState === "error"
            ? "Not saved"
            : editingDiagramName
              ? "Changes save automatically"
              : "Saves automatically once you draw";

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : void close())}>
      <DialogContent hideClose className="flex h-[86vh] w-[92vw] max-w-6xl flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="flex flex-row items-center justify-between gap-3 space-y-0 border-b border-stone-200 bg-stone-50/80 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-stone-900 text-white">
              <PenTool className="h-3.5 w-3.5" />
            </div>
            <DialogTitle className="shrink-0 text-sm font-semibold text-stone-900">
              {editingDiagramName ? "Edit diagram" : "New diagram"}
            </DialogTitle>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="diagram-name (optional)"
              disabled={Boolean(editingDiagramName) || Boolean(savedNameRef.current)}
              title={savedNameRef.current ? `Saved as jots/diagrams/${savedNameRef.current}.excalidraw` : undefined}
              className="h-8 w-56 bg-white font-mono text-xs"
            />
            <span
              className={
                "flex items-center gap-1.5 text-xs " + (saveState === "error" ? "text-red-600" : "text-stone-400")
              }
              aria-live="polite"
            >
              {saveState === "saving" && <Loader2 className="h-3 w-3 animate-spin" />}
              {saveState === "saved" && <Check className="h-3 w-3 text-emerald-600" />}
              {saveState === "error" && <AlertCircle className="h-3 w-3" />}
              {status}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {error && <span className="max-w-xs truncate text-xs font-medium text-red-600">{error}</span>}
            {saveState === "error" && (
              <Button type="button" variant="ghost" size="sm" onClick={() => void saveNow()}>
                Retry
              </Button>
            )}
            <Button type="button" size="sm" onClick={() => void close()} disabled={loading}>
              <Check className="h-3.5 w-3.5" />
              {editingDiagramName || !createdRef.current ? "Done" : "Done & insert"}
            </Button>
          </div>
        </DialogHeader>

        {restorable && (
          <div className="flex items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">
            <span>
              There's an unsaved drawing from {new Date(restorable.savedAt).toLocaleString()}. Restore it?
            </span>
            <span className="flex gap-1">
              <Button type="button" size="sm" variant="ghost" onClick={restore}>
                Restore
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  clearBackup(editingDiagramName ?? "new");
                  setRestorable(null);
                }}
              >
                Discard
              </Button>
            </span>
          </div>
        )}

        <div className="relative flex-1 bg-white">
          {loading || !initialData ? (
            <div className="flex h-full items-center justify-center gap-2 text-sm text-stone-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading Excalidraw canvas...
            </div>
          ) : (
            <Excalidraw
              key={sceneKey}
              excalidrawAPI={(api) => {
                apiRef.current = api;
                liveKeyRef.current = sceneKey;
              }}
              initialData={initialData}
              onChange={() => handleChange(sceneKey)}
              theme="light"
              UIOptions={{
                canvasActions: {
                  loadScene: false,
                  export: false,
                  saveToActiveFile: false,
                },
              }}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
