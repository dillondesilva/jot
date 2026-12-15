import { useCallback, useEffect, useRef, useState } from "react";
import { GitCommitHorizontal, Loader2 } from "lucide-react";
import type { SnapshotStatus } from "@shared/types";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { jotApi } from "@/lib/api";
import { cn } from "@/lib/utils";

function timeAgo(iso: string): string {
  const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

const KIND_MARK = { added: "+", modified: "~", deleted: "−" } as const;

/**
 * Top-bar button that commits jots/ and openspec/ to the project's git
 * repository, with an optional push. A dot shows when there are changes
 * that haven't been snapshotted.
 */
export function SnapshotButton({
  className,
  onSnapshot,
}: {
  className?: string;
  /** Called after a snapshot or restore so history views can refresh. */
  onSnapshot?: () => void;
}) {
  const [status, setStatus] = useState<SnapshotStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<"snapshot" | "push" | "init" | null>(null);
  const [message, setMessage] = useState("");
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const timer = useRef<number | null>(null);

  const refresh = useCallback(() => {
    void jotApi
      .getSnapshotStatus()
      .then(setStatus)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    refresh();
    const unsubscribe = jotApi.subscribeWorkspaceEvents(() => {
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(refresh, 800);
    });
    const interval = window.setInterval(refresh, 60_000);
    return () => {
      unsubscribe();
      window.clearInterval(interval);
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, [refresh]);

  useEffect(() => {
    if (open) {
      refresh();
      setNotice(null);
    }
  }, [open, refresh]);

  const run = async (push: boolean) => {
    setBusy(push ? "push" : "snapshot");
    setNotice(null);
    try {
      const result = await jotApi.takeSnapshot({ push, message: message.trim() || undefined });
      setStatus(result.status);
      setMessage("");
      onSnapshot?.();
      if (result.pushError) {
        setNotice({
          kind: "error",
          text: `${result.commit ? "Snapshot saved, but the push failed" : "Push failed"}: ${result.pushError}`,
        });
      } else {
        setNotice({
          kind: "ok",
          text: result.pushed ? (result.commit ? "Snapshot saved and pushed." : "Pushed.") : "Snapshot saved.",
        });
      }
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Snapshot failed." });
    } finally {
      setBusy(null);
    }
  };

  const initGit = async () => {
    setBusy("init");
    setNotice(null);
    try {
      setStatus(await jotApi.initGit());
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Couldn't set up git." });
    } finally {
      setBusy(null);
    }
  };

  const pending = status?.changes.length ?? 0;
  const label = !status?.repo
    ? "Snapshots (git)"
    : pending > 0
      ? `${pending} change${pending === 1 ? "" : "s"} not snapshotted`
      : "Everything is snapshotted";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" className={cn("relative", className)} title={label} aria-label={label}>
          <GitCommitHorizontal className="h-4 w-4" />
          {status?.repo && pending > 0 && (
            <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden />
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 text-sm">
        <div className="mb-2 flex items-center gap-2">
          <GitCommitHorizontal className="h-4 w-4 text-stone-500" />
          <span className="font-medium">Snapshots</span>
          {status?.branch && (
            <span className="ml-auto truncate rounded bg-stone-100 px-1.5 py-0.5 font-mono text-[11px] text-stone-500">
              {status.branch}
            </span>
          )}
        </div>

        {!status ? (
          <p className="text-xs text-stone-500">Checking git…</p>
        ) : !status.gitInstalled ? (
          <p className="text-xs text-stone-500">
            Snapshots use git, which isn't installed. Install git, then reopen jot.
          </p>
        ) : !status.repo ? (
          <div className="space-y-2 text-xs text-stone-500">
            <p>
              Snapshots save a version of your jots and plans with git, so you can look back or restore one. This project
              isn't a git repository yet.
            </p>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => void initGit()}
              className="inline-flex items-center gap-1.5 rounded-md bg-stone-900 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-stone-800 disabled:opacity-50"
            >
              {busy === "init" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Set up git here
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-xs text-stone-500">
              Saves a version of <span className="font-mono">jots/</span> and <span className="font-mono">openspec/</span>{" "}
              only. Other changes in the project are left alone.
            </p>

            {status.busy ? (
              <p className="rounded-md bg-amber-50 px-2.5 py-2 text-xs text-amber-900">
                git is in the middle of {status.busy}. Finish it in the terminal, then snapshot.
              </p>
            ) : pending > 0 ? (
              <ul className="max-h-36 space-y-0.5 overflow-y-auto rounded-md bg-stone-50 px-2.5 py-2 font-mono text-[11px] text-stone-600">
                {status.changes.map((c) => (
                  <li key={c.path} className="truncate" title={c.path}>
                    <span
                      className={cn(
                        "mr-1.5 inline-block w-2",
                        c.kind === "added" && "text-emerald-600",
                        c.kind === "deleted" && "text-red-600",
                        c.kind === "modified" && "text-amber-600"
                      )}
                    >
                      {KIND_MARK[c.kind]}
                    </span>
                    {c.path}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-stone-500">No changes since the last snapshot.</p>
            )}

            {pending > 0 && !status.busy && (
              <input
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && busy === null) void run(false);
                }}
                placeholder="Note (optional)"
                className="w-full rounded-md border border-stone-200 px-2.5 py-1.5 text-xs outline-none focus:border-stone-400"
              />
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy !== null || pending === 0 || Boolean(status.busy)}
                onClick={() => void run(false)}
                className="inline-flex items-center gap-1.5 rounded-md bg-stone-900 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-stone-800 disabled:opacity-40"
              >
                {busy === "snapshot" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Snapshot
              </button>
              {status.canPush && (
                <button
                  type="button"
                  disabled={busy !== null || Boolean(status.busy) || (pending === 0 && status.ahead === 0)}
                  onClick={() => void run(true)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-stone-200 px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-40"
                  title={status.branch ? `Push to ${status.branch}` : "Push"}
                >
                  {busy === "push" && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {pending > 0 ? "Snapshot & push" : `Push${status.ahead > 0 ? ` (${status.ahead})` : ""}`}
                </button>
              )}
            </div>

            {notice && (
              <p className={cn("text-xs", notice.kind === "ok" ? "text-emerald-700" : "text-red-700")}>{notice.text}</p>
            )}

            {status.last && (
              <p className="border-t border-stone-100 pt-2 text-[11px] text-stone-400">
                Last: {status.last.message} · {timeAgo(status.last.date)}
              </p>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
