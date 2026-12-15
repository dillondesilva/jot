import { useEffect, useState } from "react";
import { History, Loader2 } from "lucide-react";
import type { SnapshotCommit } from "@shared/types";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { jotApi } from "@/lib/api";

/** Strips jot frontmatter so an old version reads like the page. */
function bodyOf(markdown: string): string {
  return markdown.replace(/^---\n[\s\S]*?\n---\n?/, "").trim();
}

/**
 * The jot's snapshots from git, newest first, with a preview and Restore.
 * Restoring snapshots any unsaved-to-git edits first, so it can be undone.
 */
export function JotHistory({
  slug,
  reloadToken,
  className,
  onRestored,
  beforeRestore,
}: {
  slug: string;
  reloadToken: number;
  className?: string;
  onRestored: () => void;
  /** Flushes pending autosave before the file is replaced. */
  beforeRestore?: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<SnapshotCommit[] | null>(null);
  const [viewing, setViewing] = useState<{ commit: SnapshotCommit; content: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setItems(null);
    void jotApi
      .jotHistory(slug)
      .then(setItems)
      .catch(() => setItems([]));
  }, [open, slug, reloadToken]);

  const view = async (commit: SnapshotCommit) => {
    setBusy(true);
    setError(null);
    try {
      const { content } = await jotApi.jotVersion(slug, commit.hash);
      setViewing({ commit, content });
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't read that version.");
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    if (!viewing) return;
    setBusy(true);
    setError(null);
    try {
      await beforeRestore?.();
      await jotApi.restoreJot(slug, viewing.commit.hash);
      setViewing(null);
      onRestored();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't restore that version.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button type="button" className={className} title="History (snapshots)" aria-label="History">
            <History className="h-4 w-4" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-80 p-2 text-sm">
          <div className="px-1.5 pb-1.5 pt-0.5 text-xs font-medium text-stone-500">History</div>
          {items === null ? (
            <div className="flex items-center gap-2 px-1.5 py-2 text-xs text-stone-400">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading…
            </div>
          ) : items.length === 0 ? (
            <p className="px-1.5 py-2 text-xs text-stone-500">
              No snapshots of this jot yet. Use the snapshot button in the top bar to save a version.
            </p>
          ) : (
            <ul className="max-h-72 overflow-y-auto">
              {items.map((c) => (
                <li key={c.hash}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void view(c)}
                    className="flex w-full flex-col rounded-md px-1.5 py-1.5 text-left hover:bg-stone-50"
                  >
                    <span className="truncate text-xs text-stone-800">{c.message}</span>
                    <span className="font-mono text-[10px] text-stone-400">
                      {new Date(c.date).toLocaleString()} · {c.hash.slice(0, 7)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {error && <p className="px-1.5 pt-1 text-xs text-red-700">{error}</p>}
        </PopoverContent>
      </Popover>

      <Dialog open={viewing !== null} onOpenChange={(o) => !o && setViewing(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{viewing?.commit.message}</DialogTitle>
            <DialogDescription>
              {viewing && new Date(viewing.commit.date).toLocaleString()} · {viewing?.commit.hash.slice(0, 7)}
            </DialogDescription>
          </DialogHeader>
          <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap rounded-lg bg-stone-50 p-3 font-mono text-xs leading-relaxed text-stone-700">
            {viewing ? bodyOf(viewing.content) : ""}
          </pre>
          {error && <p className="text-xs text-red-700">{error}</p>}
          <div className="flex items-center justify-end gap-2">
            <span className="mr-auto text-xs text-stone-400">Your current version is snapshotted first, so you can undo this.</span>
            <button
              type="button"
              onClick={() => setViewing(null)}
              className="rounded-md px-2.5 py-1.5 text-xs font-medium text-stone-600 hover:bg-stone-100"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void restore()}
              className="inline-flex items-center gap-1.5 rounded-md bg-stone-900 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-stone-800 disabled:opacity-50"
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Restore this version
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
