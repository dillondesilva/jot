import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertCircle,
  Archive,
  CheckCircle2,
  ClipboardList,
  BookOpen,
  Loader2,
  Lock,
  LockOpen,
  PenLine,
  GitBranch,
  Play,
  ShieldCheck,
} from "lucide-react";
import type { PlanArtifact, PlanSummary, ValidationResult } from "@shared/types";
import { jotApi } from "@/lib/api";
import { cn } from "@/lib/utils";
import { PlanStatusPill } from "@/components/LeftSidebar";

interface PlanEditorProps {
  /** A change (plan) or a main spec. */
  kind: "plan" | "spec";
  name: string;
  path: string;
  title: string;
  plan?: PlanSummary;
  /** Bumped when the watcher sees openspec/ change, to reload clean files. */
  reloadToken: number;
  onSelectArtifact: (artifact: PlanArtifact) => void;
  onSaved: () => void;
  /** Jots this change was planned from. */
  sourceJots: { slug: string; title: string }[];
  onOpenJot?: (slug: string) => void;
  /** For a spec: the plans that changed it, newest first, with the jots behind them. */
  shapedBy?: { plan: PlanSummary; jots: { slug: string; title: string }[] }[];
  onOpenPlan?: (id: string) => void;
  onApply?: (name: string) => void;
  onArchive?: (name: string) => void;
}

const autoGrowStyle = { fieldSizing: "content" } as CSSProperties;

/** Toggle `- [ ]` / `- [x]` on a 1-based source line. */
function toggleTaskLine(content: string, line: number): string {
  const lines = content.split("\n");
  const idx = line - 1;
  if (idx < 0 || idx >= lines.length) return content;
  const current = lines[idx];
  if (/\[ \]/.test(current)) {
    lines[idx] = current.replace("[ ]", "[x]");
  } else if (/\[[xX]\]/.test(current)) {
    lines[idx] = current.replace(/\[[xX]\]/, "[ ]");
  }
  return lines.join("\n");
}

function countTasks(content: string) {
  const done = (content.match(/^\s*[-*]\s+\[[xX]\]/gm) ?? []).length;
  const open = (content.match(/^\s*[-*]\s+\[ \]/gm) ?? []).length;
  return { done, total: done + open };
}

export function PlanEditor({
  kind,
  name,
  path,
  title,
  plan,
  reloadToken,
  onSelectArtifact,
  onSaved,
  sourceJots,
  onOpenJot,
  shapedBy,
  onOpenPlan,
  onApply,
  onArchive,
}: PlanEditorProps) {
  const [content, setContent] = useState("");
  const [savedContent, setSavedContent] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<"write" | "preview">("preview");
  const [validation, setValidation] = useState<ValidationResult | null>(null);
  const [validating, setValidating] = useState(false);
  // Plans are records: read-only until deliberately unlocked, and archived ones never unlock
  const [unlocked, setUnlocked] = useState(false);
  const archived = plan?.status === "archived";
  const editable = unlocked && !archived;
  const editableRef = useRef(editable);
  editableRef.current = editable;

  const isTasks = path.endsWith("/tasks.md");
  const dirty = content !== savedContent;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const contentRef = useRef(content);
  contentRef.current = content;
  const savedRef = useRef(savedContent);
  savedRef.current = savedContent;
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;

  // Leaving the file (switching artifact or document) writes any pending edit
  useEffect(() => {
    return () => {
      if (contentRef.current !== savedRef.current) {
        void jotApi.writeOpenSpecFile(path, contentRef.current).then(() => onSavedRef.current(), () => undefined);
      }
    };
  }, [path]);

  const load = useCallback(
    async (opts: { keepMode?: boolean } = {}) => {
      setError(null);
      try {
        const file = await jotApi.readOpenSpecFile(path);
        setContent(file.content);
        setSavedContent(file.content);
        if (!opts.keepMode) setMode("preview");
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not load file.");
        setContent("");
        setSavedContent("");
      } finally {
        setLoading(false);
      }
    },
    [path]
  );

  useEffect(() => {
    setLoading(true);
    setValidation(null);
    void load();
  }, [load]);

  // Reload when the file changes on disk (Claude, OpenSpec CLI, git) unless the user has edits
  useEffect(() => {
    if (reloadToken === 0 || dirtyRef.current) return;
    void load({ keepMode: true });
  }, [reloadToken, load]);

  const save = useCallback(
    async (next?: string) => {
      if (!editableRef.current) return;
      const toSave = next ?? content;
      setSaving(true);
      setError(null);
      try {
        const file = await jotApi.writeOpenSpecFile(path, toSave);
        setSavedContent(file.content);
        // Keep anything typed while the save was in flight
        if (contentRef.current === toSave) setContent(file.content);
        onSaved();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to save.");
      } finally {
        setSaving(false);
      }
    },
    [content, path, onSaved]
  );

  // Autosave shortly after typing stops
  useEffect(() => {
    if (!editable || loading || saving || content === savedContent) return;
    const timer = window.setTimeout(() => void save(), 700);
    return () => window.clearTimeout(timer);
  }, [content, savedContent, loading, saving, save, editable]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void save();
      } else if (mod && !e.shiftKey && !e.altKey && e.code === "KeyE" && editableRef.current) {
        e.preventDefault();
        setMode((m) => (m === "write" ? "preview" : "write"));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [save]);

  const handleValidate = async () => {
    setValidating(true);
    try {
      setValidation(await jotApi.validatePlan(name));
    } catch (err) {
      setValidation({ ok: false, output: err instanceof Error ? err.message : "Validation failed." });
    } finally {
      setValidating(false);
    }
  };

  const liveTasks = useMemo(() => (isTasks ? countTasks(content) : null), [isTasks, content]);
  const done = liveTasks?.done ?? plan?.tasksDone ?? 0;
  const total = liveTasks?.total ?? plan?.tasksTotal ?? 0;

  const artifacts = plan?.artifacts ?? [];

  const iconBtn =
    "inline-flex h-8 w-8 items-center justify-center rounded-md text-stone-400 transition-colors hover:bg-stone-100 hover:text-stone-800 disabled:pointer-events-none disabled:opacity-40";
  const textBtn =
    "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-stone-500 transition-colors hover:bg-stone-100 hover:text-stone-900 disabled:pointer-events-none disabled:opacity-40";
  const status = archived ? "Archived · read-only" : !editable ? "Read-only" : saving ? "Saving…" : dirty ? "Edited" : "Saved";

  const lock = () => {
    if (dirty) void save();
    setUnlocked(false);
    setMode("preview");
  };

  return (
    <div className="relative flex h-full flex-col bg-white">
      {/* View header */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 px-3">
        <div className="flex min-w-0 items-center gap-2 pl-1 text-xs text-stone-400">
          <ClipboardList className="h-3.5 w-3.5 shrink-0 text-amber-600" />
          <span className="truncate" title={kind === "plan" ? `OpenSpec change ${name}` : `OpenSpec spec ${name}`}>
            {title}
          </span>
          {plan && <PlanStatusPill status={plan.status} className="ml-1" />}
          {kind === "plan" && !archived && total > 0 && (
            <span className="flex items-center gap-1.5">
              <span className="h-1 w-12 overflow-hidden rounded-full bg-stone-200">
                <span
                  className={cn("block h-full", done === total ? "bg-emerald-500" : "bg-amber-500")}
                  style={{ width: `${Math.round((done / total) * 100)}%` }}
                />
              </span>
              <span className="font-mono tabular-nums">
                {done}/{total}
              </span>
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {kind === "plan" && !archived && (
            <>
              <button type="button" className={textBtn} onClick={handleValidate} disabled={validating} title="openspec validate">
                {validating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
                Validate
              </button>
              {onArchive && total > 0 && done === total && (
                <button
                  type="button"
                  className={textBtn}
                  onClick={() => onArchive(name)}
                  title="Archive the change and merge its specs (/openspec-archive-change)"
                >
                  <Archive className="h-3.5 w-3.5" />
                  Archive
                </button>
              )}
              {onApply && (
                <button
                  type="button"
                  className={cn(textBtn, "text-amber-800 hover:bg-amber-50 hover:text-amber-900")}
                  onClick={() => onApply(name)}
                  title={
                    plan?.worktree
                      ? `Being built on ${plan.worktree.branch}: switch to its agent tab`
                      : "Build this plan in its own git worktree and branch; the agent opens a pull request when it's done"
                  }
                >
                  {plan?.worktree ? <GitBranch className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                  {plan?.worktree ? "Building" : "Apply"}
                </button>
              )}
            </>
          )}
          {editable && (
            <button
              type="button"
              className={iconBtn}
              onClick={() => setMode(mode === "write" ? "preview" : "write")}
              title={mode === "write" ? "Reading view (⌘E)" : "Editing view (⌘E)"}
              aria-label="Toggle reading view"
            >
              {mode === "write" ? <BookOpen className="h-4 w-4" /> : <PenLine className="h-4 w-4" />}
            </button>
          )}
          {archived ? (
            <span className={cn(iconBtn, "cursor-default hover:bg-transparent hover:text-stone-400")} title="Archived plans are read-only">
              <Lock className="h-4 w-4" />
            </span>
          ) : editable ? (
            <button type="button" className={textBtn} onClick={lock} title="Lock the plan again">
              <Lock className="h-3.5 w-3.5" />
              Done
            </button>
          ) : (
            <button
              type="button"
              className={iconBtn}
              onClick={() => {
                setUnlocked(true);
                setMode("write");
              }}
              title={kind === "plan" ? "Unlock to edit this plan" : "Unlock to edit this spec"}
              aria-label="Unlock to edit"
            >
              <LockOpen className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[46rem] px-8 pb-24 pt-6 sm:px-12">
          {sourceJots.length > 0 && (
            <div className="mb-3 flex flex-wrap items-center gap-1 text-xs text-stone-400">
              <span>From</span>
              {sourceJots.map((j) => (
                <button
                  key={j.slug}
                  type="button"
                  onClick={() => onOpenJot?.(j.slug)}
                  className="rounded px-1 py-0.5 font-medium text-stone-600 underline decoration-stone-300 underline-offset-2 hover:text-stone-900"
                >
                  {j.title}
                </button>
              ))}
            </div>
          )}

          {kind === "spec" && shapedBy && shapedBy.length > 0 && (
            <div className="mb-5 rounded-lg bg-stone-50 px-3 py-2 text-xs text-stone-500">
              <div className="mb-1 font-medium text-stone-600">Shaped by</div>
              <ul className="space-y-1">
                {shapedBy.map(({ plan: p, jots: from }) => (
                  <li key={p.id} className="flex flex-wrap items-center gap-x-1">
                    <button
                      type="button"
                      onClick={() => onOpenPlan?.(p.id)}
                      className="font-medium text-stone-700 underline decoration-stone-300 underline-offset-2 hover:text-stone-900"
                    >
                      {p.title}
                    </button>
                    <span>{p.status === "archived" ? `shipped ${p.archivedAt ?? ""}` : "(not shipped yet)"}</span>
                    {from.length > 0 && <span>· from</span>}
                    {from.map((j) => (
                      <button
                        key={j.slug}
                        type="button"
                        onClick={() => onOpenJot?.(j.slug)}
                        className="text-amber-800 underline decoration-amber-300 underline-offset-2 hover:text-amber-950"
                      >
                        {j.title}
                      </button>
                    ))}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {archived && (
            <div className="mb-5 flex items-center gap-2 rounded-lg bg-stone-50 px-3 py-2 text-xs text-stone-500">
              <Lock className="h-3.5 w-3.5 shrink-0" />
              Shipped and archived{plan?.archivedAt ? ` on ${plan.archivedAt}` : ""}. This is the record of what was built,
              so it stays as it is.
            </div>
          )}
          {editable && (
            <div className="mb-5 flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <LockOpen className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                {kind === "plan"
                  ? "Plans are records of what was decided. Fix typos or ticks here; for a change of direction, write a new jot and plan it."
                  : "Specs are updated when changes are archived. Edit by hand only to fix mistakes."}
              </span>
            </div>
          )}

          {artifacts.length > 1 && (
            <div className="mb-6 flex flex-wrap gap-x-4 gap-y-1 text-sm">
              {artifacts.map((a) => (
                <button
                  key={a.path}
                  type="button"
                  onClick={() => a.path !== path && onSelectArtifact(a)}
                  className={cn(
                    "py-0.5 transition-colors",
                    a.path === path ? "font-medium text-stone-900" : "text-stone-400 hover:text-stone-700"
                  )}
                >
                  {a.label}
                </button>
              ))}
            </div>
          )}

          {validation && (
            <div
              className={cn(
                "mb-5 flex items-start gap-2 rounded-lg px-3 py-2 text-xs",
                validation.ok ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"
              )}
            >
              {validation.ok ? (
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              ) : (
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              )}
              <pre className="whitespace-pre-wrap font-mono text-[11px]">
                {validation.output || (validation.ok ? "Valid." : "Invalid.")}
              </pre>
              <button type="button" onClick={() => setValidation(null)} className="ml-auto text-current opacity-60 hover:opacity-100">
                ×
              </button>
            </div>
          )}

          {error && (
            <div className="mb-4 flex items-center gap-2 text-xs text-red-600">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              {error}
            </div>
          )}

          {loading ? (
            <div className="py-20 text-center text-sm text-stone-400">Loading…</div>
          ) : editable && mode === "write" ? (
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              style={autoGrowStyle}
              spellCheck
              placeholder={`Write ${path.split("/").pop()}…`}
              className="min-h-[50vh] w-full resize-none bg-transparent font-mono text-[14px] leading-7 text-stone-800 placeholder:text-stone-300 focus:outline-none"
            />
          ) : content.trim() ? (
            <article className="plan-markdown prose prose-stone max-w-none prose-h1:text-[2rem] prose-h1:font-bold prose-h1:mb-6 prose-h2:text-xl prose-h2:mt-8 prose-h3:text-lg prose-blockquote:font-normal prose-blockquote:not-italic [&_blockquote_p]:before:content-none [&_blockquote_p]:after:content-none prose-headings:tracking-tight prose-code:rounded prose-code:bg-stone-100 prose-code:px-1 prose-code:py-0.5 prose-code:font-mono prose-code:text-[14px] prose-code:before:content-none prose-code:after:content-none">
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                components={{
                  li: ({ node, children, className, ...rest }) => {
                    const isTask = typeof className === "string" && className.includes("task-list-item");
                    if (!isTask || !node?.position) {
                      return (
                        <li className={className} {...rest}>
                          {children}
                        </li>
                      );
                    }
                    const line = node.position.start.line;
                    const sourceLine = content.split("\n")[line - 1] ?? "";
                    const checked = /\[[xX]\]/.test(sourceLine);
                    // Drop the default disabled checkbox rendered by remark-gfm
                    const rest2 = Array.isArray(children)
                      ? children.filter(
                          (c) => !(c && typeof c === "object" && "type" in c && (c as { type: unknown }).type === "input")
                        )
                      : children;
                    return (
                      <li className="task-list-item flex list-none items-start gap-2 !pl-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={!editable}
                          onChange={() => {
                            const next = toggleTaskLine(content, line);
                            setContent(next);
                            void save(next);
                          }}
                          className={cn(
                            "mt-1 h-3.5 w-3.5 shrink-0 accent-amber-600",
                            editable ? "cursor-pointer" : "cursor-default"
                          )}
                        />
                        <span className={cn(checked && "text-stone-400 line-through")}>{rest2}</span>
                      </li>
                    );
                  },
                }}
              >
                {content}
              </ReactMarkdown>
            </article>
          ) : (
            <p className="text-[16px] text-stone-300">Empty file.</p>
          )}
        </div>
      </div>

      <div className="pointer-events-none absolute bottom-2 right-3 rounded-md bg-white/90 px-2 py-1 text-[11px] text-stone-400">
        {path.split("/").pop()} · {status}
      </div>
    </div>
  );
}
