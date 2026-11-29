import { useEffect, useRef, useState } from "react";
import { Excalidraw, exportToSvg, serializeAsJSON } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI, ExcalidrawInitialDataState } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import { Check, Loader2, PenTool } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { jotApi } from "@/lib/api";

interface ExcalidrawModalProps {
  open: boolean;
  editingDiagramName: string | null;
  onOpenChange: (open: boolean) => void;
  onSaved: (result: { name: string; markdownEmbed: string; isUpdate: boolean }) => void;
}

export function ExcalidrawModal({
  open,
  editingDiagramName,
  onOpenChange,
  onSaved,
}: ExcalidrawModalProps) {
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const [name, setName] = useState("");
  const [initialData, setInitialData] = useState<ExcalidrawInitialDataState | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sceneKey, setSceneKey] = useState(0);

  useEffect(() => {
    if (!open) return;
    setError(null);

    if (editingDiagramName) {
      setName(editingDiagramName);
      setLoading(true);
      jotApi
        .getDiagram(editingDiagramName)
        .then((diag) => {
          const parsed = JSON.parse(diag.sceneJson) as ExcalidrawInitialDataState;
          setInitialData({
            elements: parsed.elements ?? [],
            appState: {
              ...(parsed.appState ?? {}),
              collaborators: new Map(),
              viewBackgroundColor: "#ffffff",
            },
            files: parsed.files ?? {},
          });
          setSceneKey((k) => k + 1);
        })
        .catch((err) => {
          setError(err instanceof Error ? err.message : "Failed to load diagram.");
          setInitialData({ elements: [], appState: { viewBackgroundColor: "#ffffff" } });
          setSceneKey((k) => k + 1);
        })
        .finally(() => setLoading(false));
    } else {
      setName("");
      setInitialData({
        elements: [],
        appState: {
          viewBackgroundColor: "#ffffff",
          currentItemStrokeColor: "#1c1917",
          currentItemRoughness: 1,
        },
      });
      setSceneKey((k) => k + 1);
    }
  }, [open, editingDiagramName]);

  const handleSave = async () => {
    const api = apiRef.current;
    if (!api) return;

    const elements = api.getSceneElements();
    const activeElements = elements.filter((el) => !el.isDeleted);
    if (activeElements.length === 0) {
      setError("Draw at least one shape or note before saving.");
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const appState = api.getAppState();
      const files = api.getFiles();
      const sceneJson = serializeAsJSON(elements, appState, files, "local");

      const svgEl = await exportToSvg({
        elements: activeElements,
        appState: {
          ...appState,
          exportWithDarkMode: false,
          exportBackground: true,
          viewBackgroundColor: "#ffffff",
        },
        files,
        exportPadding: 18,
      });

      const saved = await jotApi.saveDiagram({
        name: name.trim() || undefined,
        sceneJson,
        svg: svgEl.outerHTML,
      });

      onSaved({
        name: saved.name,
        markdownEmbed: saved.markdownEmbed,
        isUpdate: Boolean(editingDiagramName),
      });
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save diagram.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        hideClose
        className="flex h-[86vh] w-[92vw] max-w-6xl flex-col gap-0 overflow-hidden p-0"
      >
        <DialogHeader className="flex flex-row items-center justify-between gap-3 border-b border-stone-200 bg-stone-50/80 px-4 py-3 space-y-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-stone-900 text-white shrink-0">
              <PenTool className="h-3.5 w-3.5" />
            </div>
            <DialogTitle className="text-sm font-semibold text-stone-900 shrink-0">
              {editingDiagramName ? "Edit Diagram" : "New Excalidraw Diagram"}
            </DialogTitle>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="diagram-name (optional)"
              disabled={Boolean(editingDiagramName)}
              className="h-8 w-56 font-mono text-xs bg-white"
            />
            <span className="hidden md:inline text-xs text-stone-400">
              Saved to <code className="font-mono text-stone-600">jots/diagrams/</code>
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {error && <span className="text-xs font-medium text-red-600">{error}</span>}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onOpenChange(false)}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button type="button" size="sm" onClick={handleSave} disabled={saving || loading}>
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              {editingDiagramName ? "Update Diagram" : "Save & Insert"}
            </Button>
          </div>
        </DialogHeader>

        <div className="relative flex-1 bg-white">
          {loading || !initialData ? (
            <div className="flex h-full items-center justify-center text-sm text-stone-500 gap-2">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading Excalidraw canvas...
            </div>
          ) : (
            <Excalidraw
              key={sceneKey}
              excalidrawAPI={(api) => {
                apiRef.current = api;
              }}
              initialData={initialData}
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
