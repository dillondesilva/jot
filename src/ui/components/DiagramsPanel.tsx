import { useMemo } from "react";
import { CornerDownLeft, PenTool, Plus } from "lucide-react";
import type { DiagramSummary, JotSummary } from "@shared/types";
import { cn } from "@/lib/utils";

interface DiagramsPanelProps {
  diagrams: DiagramSummary[];
  jots: JotSummary[];
  /** Diagrams embedded in the jot that is open in the centre pane. */
  activeJotDiagrams: string[];
  canInsert: boolean;
  version: number;
  onOpen: (name: string) => void;
  onInsert: (name: string) => void;
  onNew: () => void;
  onSelectJot: (slug: string) => void;
  /** Inside the left sidebar: no header or scroller of its own, smaller cards. */
  embedded?: boolean;
}

export function diagramEmbed(name: string): string {
  return `![${name}](./diagrams/${name}.svg)`;
}

function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.round(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export function DiagramsPanel({
  diagrams,
  jots,
  activeJotDiagrams,
  canInsert,
  version,
  onOpen,
  onInsert,
  onNew,
  onSelectJot,
  embedded = false,
}: DiagramsPanelProps) {
  // Reverse index: diagram name → jots that embed it
  const linkedFrom = useMemo(() => {
    const map = new Map<string, JotSummary[]>();
    for (const jot of jots) {
      for (const d of jot.diagrams) {
        const list = map.get(d) ?? [];
        list.push(jot);
        map.set(d, list);
      }
    }
    return map;
  }, [jots]);

  return (
    <div className={cn("flex flex-col", !embedded && "h-full")}>
      <div className={cn("flex items-center justify-between px-3 py-2", embedded && "hidden")}>
        <span className="font-mono text-[11px] text-stone-500">jots/diagrams/</span>
        <button
          type="button"
          onClick={onNew}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-stone-600 hover:bg-stone-200/70 hover:text-stone-900"
        >
          <Plus className="h-3 w-3" />
          New
        </button>
      </div>

      <div className={cn(embedded ? "px-1 pb-1 pt-0.5" : "flex-1 overflow-y-auto px-3 pb-4")}>
        {diagrams.length === 0 ? (
          <div
            className={cn(
              "rounded-lg border border-dashed border-stone-300 text-center text-xs text-stone-500",
              embedded ? "p-3" : "mt-4 p-4"
            )}
          >
            <PenTool className="mx-auto mb-2 h-4 w-4 text-stone-400" />
            No Excalidraw diagrams yet. Sketch one and it will show up here.
          </div>
        ) : (
          <>
            <p className={cn("mb-2 text-[11px] text-stone-400", embedded && "px-1")}>
              Drag a diagram into the document to embed it.
            </p>
            <div
              className={cn(
                "grid gap-2.5",
                embedded ? "grid-cols-[repeat(auto-fill,minmax(105px,1fr))] gap-2" : "grid-cols-[repeat(auto-fill,minmax(130px,1fr))]"
              )}
            >
              {diagrams.map((d) => {
                const embedded = activeJotDiagrams.includes(d.name);
                const backlinks = linkedFrom.get(d.name) ?? [];
                return (
                  <div
                    key={d.name}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData("text/plain", `\n${diagramEmbed(d.name)}\n`);
                      e.dataTransfer.effectAllowed = "copy";
                    }}
                    className={cn(
                      "group flex cursor-grab flex-col overflow-hidden rounded-lg border bg-white transition-shadow hover:shadow-md active:cursor-grabbing",
                      embedded ? "border-amber-300 ring-1 ring-amber-200" : "border-stone-200"
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => onOpen(d.name)}
                      className="relative flex aspect-[4/3] items-center justify-center bg-[radial-gradient(circle,#e7e5e4_1px,transparent_1px)] [background-size:10px_10px] p-2"
                      title={`Open ${d.name}.excalidraw`}
                    >
                      {d.hasSvg ? (
                        <img
                          src={`/api/files/diagrams/${encodeURIComponent(d.name)}.svg?v=${version}-${d.updatedAt}`}
                          alt={d.name}
                          draggable={false}
                          className="max-h-full max-w-full object-contain"
                        />
                      ) : (
                        <PenTool className="h-5 w-5 text-stone-300" />
                      )}
                      {embedded && (
                        <span className="absolute left-1.5 top-1.5 rounded bg-amber-100 px-1 text-[9px] font-semibold uppercase tracking-wide text-amber-800">
                          in jot
                        </span>
                      )}
                    </button>
                    <div className="border-t border-stone-100 px-2 py-1.5">
                      <div className="flex items-center justify-between gap-1">
                        <span className="truncate font-mono text-[11px] text-stone-700" title={d.name}>
                          {d.name}
                        </span>
                        {canInsert && !embedded && (
                          <button
                            type="button"
                            onClick={() => onInsert(d.name)}
                            className="hidden shrink-0 rounded p-0.5 text-stone-400 hover:bg-stone-100 hover:text-stone-800 group-hover:block"
                            title="Insert at cursor"
                          >
                            <CornerDownLeft className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                      <div className="mt-0.5 text-[10px] text-stone-400">
                        {backlinks.length > 0 ? (
                          <span className="flex flex-wrap gap-x-1">
                            in{" "}
                            {backlinks.slice(0, 2).map((j, i) => (
                              <button
                                key={j.slug}
                                type="button"
                                onClick={() => onSelectJot(j.slug)}
                                className="truncate text-stone-500 underline decoration-stone-300 hover:text-stone-900"
                              >
                                {j.slug}
                                {i < Math.min(backlinks.length, 2) - 1 ? "," : ""}
                              </button>
                            ))}
                            {backlinks.length > 2 && <span>+{backlinks.length - 2}</span>}
                          </span>
                        ) : (
                          <span>unused · {relativeTime(d.updatedAt)}</span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
