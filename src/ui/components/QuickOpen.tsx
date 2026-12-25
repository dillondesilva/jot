import { useEffect, useMemo, useRef, useState } from "react";
import { FileCode2, Loader2, Search } from "lucide-react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { jotApi } from "@/lib/api";
import { fuzzyScore, recentFiles } from "@/lib/code";
import { cn } from "@/lib/utils";

interface QuickOpenProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (path: string) => void;
}

const MAX_RESULTS = 60;

function Highlighted({ text, indices, offset }: { text: string; indices: Set<number>; offset: number }) {
  return (
    <>
      {Array.from(text).map((ch, i) =>
        indices.has(i + offset) ? (
          <span key={i} className="font-semibold text-amber-700">
            {ch}
          </span>
        ) : (
          ch
        )
      )}
    </>
  );
}

/** ⌘P: find any file in the project by (fuzzy) name, to peek at it. */
export function QuickOpen({ open, onOpenChange, onPick }: QuickOpenProps) {
  const [files, setFiles] = useState<string[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);

  // Fetch the list each time it opens, so files an agent just wrote are there
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelected(0);
    setError(null);
    let cancelled = false;
    jotApi
      .listCodeFiles()
      .then((res) => {
        if (cancelled) return;
        setFiles(res.files);
        setTruncated(res.truncated);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not list files.");
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const results = useMemo(() => {
    if (!files) return [];
    if (!query.trim()) {
      const known = new Set(files);
      return recentFiles()
        .filter((p) => known.has(p))
        .map((path) => ({ path, indices: [] as number[], recent: true }));
    }
    const scored: { path: string; indices: number[]; score: number; recent: boolean }[] = [];
    for (const path of files) {
      const match = fuzzyScore(query, path);
      if (match) scored.push({ path, ...match, recent: false });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, MAX_RESULTS);
  }, [files, query]);

  useEffect(() => setSelected(0), [query]);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${selected}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const pick = (path: string) => {
    onOpenChange(false);
    onPick(path);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        hideClose
        className="top-[12vh] max-w-xl translate-y-0 gap-0 overflow-hidden p-0"
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) {
            e.preventDefault();
            setSelected((i) => Math.min(i + 1, Math.max(results.length - 1, 0)));
          } else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) {
            e.preventDefault();
            setSelected((i) => Math.max(i - 1, 0));
          } else if (e.key === "Enter" && results[selected]) {
            e.preventDefault();
            pick(results[selected].path);
          }
        }}
      >
        <DialogTitle className="sr-only">Open a file</DialogTitle>
        <div className="flex items-center gap-2 border-b border-stone-200 px-3">
          <Search className="h-4 w-4 shrink-0 text-stone-400" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Find a file in the project…"
            className="h-11 w-full bg-transparent text-sm text-stone-800 outline-none placeholder:text-stone-400"
            aria-label="File name"
            spellCheck={false}
          />
        </div>
        <div ref={listRef} className="max-h-[50vh] overflow-y-auto py-1">
          {error ? (
            <p className="px-4 py-6 text-center text-xs text-red-600">{error}</p>
          ) : !files ? (
            <p className="flex items-center justify-center gap-2 px-4 py-6 text-xs text-stone-400">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Listing files…
            </p>
          ) : results.length === 0 ? (
            <p className="px-4 py-6 text-center text-xs text-stone-400">
              {query.trim() ? "No matching files." : "Type to search the project's files."}
            </p>
          ) : (
            <>
              {!query.trim() && <p className="px-4 pb-1 pt-1.5 text-[10px] uppercase tracking-wide text-stone-400">Recent</p>}
              {results.map((r, i) => {
                const slash = r.path.lastIndexOf("/");
                const name = r.path.slice(slash + 1);
                const folder = slash >= 0 ? r.path.slice(0, slash) : "";
                const indices = new Set(r.indices);
                return (
                  <button
                    key={r.path}
                    type="button"
                    data-index={i}
                    onMouseMove={() => setSelected(i)}
                    onClick={() => pick(r.path)}
                    className={cn(
                      "flex w-full items-center gap-2 px-4 py-1.5 text-left",
                      i === selected ? "bg-stone-100" : "hover:bg-stone-50"
                    )}
                  >
                    <FileCode2 className="h-3.5 w-3.5 shrink-0 text-stone-400" />
                    <span className="shrink-0 font-mono text-[12.5px] text-stone-800">
                      <Highlighted text={name} indices={indices} offset={slash + 1} />
                    </span>
                    <span className="min-w-0 truncate font-mono text-[11px] text-stone-400">
                      <Highlighted text={folder} indices={indices} offset={0} />
                    </span>
                  </button>
                );
              })}
            </>
          )}
        </div>
        <div className="flex items-center justify-between border-t border-stone-100 bg-stone-50/70 px-4 py-1.5 text-[10.5px] text-stone-400">
          <span>↑↓ to choose · Enter to open · Esc to close</span>
          {files && (
            <span>
              {files.length.toLocaleString()} files{truncated ? " (list cut short)" : ""}
            </span>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
