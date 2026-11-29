import { useMemo, useState } from "react";
import { FileText, PenTool, Plus, Search, Trash2 } from "lucide-react";
import type { JotSummary } from "@shared/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

interface JotSidebarProps {
  jots: JotSummary[];
  activeSlug: string | null;
  maxWords: number;
  onSelect: (slug: string) => void;
  onCreateNew: () => void;
  onDelete: (slug: string) => void;
}

export function JotSidebar({
  jots,
  activeSlug,
  maxWords,
  onSelect,
  onCreateNew,
  onDelete,
}: JotSidebarProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return jots;
    return jots.filter(
      (j) =>
        j.title.toLowerCase().includes(q) ||
        j.slug.toLowerCase().includes(q) ||
        j.excerpt.toLowerCase().includes(q)
    );
  }, [jots, query]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="gap-1.5 font-normal">
          <FileText className="h-3.5 w-3.5 text-stone-500" />
          <span>Jots</span>
          <span className="rounded bg-stone-100 px-1.5 py-0.2 font-mono text-[11px] text-stone-600">
            {jots.length}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[340px] p-0 overflow-hidden" align="start">
        <div className="flex items-center justify-between border-b border-stone-100 px-3 py-2.5">
          <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">
            Project Jots
          </span>
          <Button
            size="xs"
            onClick={() => {
              onCreateNew();
              setOpen(false);
            }}
          >
            <Plus className="h-3 w-3" />
            New Jot
          </Button>
        </div>

        <div className="border-b border-stone-100 px-3 py-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-stone-400" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter jots..."
              className="h-8 pl-8 text-xs"
            />
          </div>
        </div>

        <div className="max-h-80 overflow-y-auto divide-y divide-stone-100">
          {filtered.length === 0 ? (
            <div className="px-4 py-8 text-center text-xs text-stone-400">
              {jots.length === 0
                ? "No saved jots yet. Write your first short note!"
                : "No jots match your filter."}
            </div>
          ) : (
            filtered.map((item) => {
              const active = item.slug === activeSlug;
              return (
                <div
                  key={item.slug}
                  className={cn(
                    "group flex items-start justify-between gap-2 px-3 py-2.5 transition-colors cursor-pointer",
                    active ? "bg-amber-50/70" : "hover:bg-stone-50"
                  )}
                  onClick={() => {
                    onSelect(item.slug);
                    setOpen(false);
                  }}
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-medium text-stone-900">
                        {item.title}
                      </span>
                      {item.diagrams.length > 0 && (
                        <span
                          className="inline-flex items-center gap-0.5 rounded bg-stone-100 px-1 py-0.5 text-[10px] text-stone-600 shrink-0"
                          title={`${item.diagrams.length} Excalidraw diagram(s)`}
                        >
                          <PenTool className="h-2.5 w-2.5" />
                          {item.diagrams.length}
                        </span>
                      )}
                    </div>
                    <p className="truncate text-xs text-stone-500">
                      {item.excerpt || "Empty jot"}
                    </p>
                    <div className="flex items-center gap-2 text-[11px] font-mono text-stone-400">
                      <span>{item.slug}.md</span>
                      <span>·</span>
                      <span>
                        {item.wordCount}/{maxWords}w
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={`Delete ${item.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onDelete(item.slug);
                    }}
                    className="mt-0.5 rounded p-1 text-stone-300 opacity-0 transition-opacity hover:bg-red-50 hover:text-red-600 group-hover:opacity-100"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
