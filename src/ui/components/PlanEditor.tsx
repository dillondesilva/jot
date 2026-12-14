import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AlertCircle,
  Archive,
  CheckCircle2,
  ClipboardList,
  Eye,
  Loader2,
  PenLine,
  Play,
  Save,
  ShieldCheck,
} from "lucide-react";
import type { PlanArtifact, PlanSummary, ValidationResult } from "@shared/types";
import { Button } from "@/components/ui/button";
import { jotApi } from "@/lib/api";
import { cn } from "@/lib/utils";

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
  onDirtyChange: (dirty: boolean) => void;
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
  onDirtyChange,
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

  const isTasks = path.endsWith("/tasks.md");
  const dirty = content !== savedContent;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  const load = useCallback(
    async (opts: { keepMode?: boolean } = {}) => {
      setError(null);
      try {
        const file = await jotApi.readOpenSpecFile(path);
        setContent(file.content);
        setSavedContent(file.content);
        if (!opts.keepMode) {
          setMode(file.content.trim() ? "preview" : "write");
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not load file.");
        setContent("");
        setSavedContent("");
        setMode("write");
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
      const toSave = next ?? content;
      setSaving(true);
      setError(null);
      try {
        const file = await jotApi.writeOpenSpecFile(path, toSave);
        setContent(file.content);
        setSavedContent(file.content);
        onSaved();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to save.");
      } finally {
        setSaving(false);
      }
    },
    [content, path, onSaved]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void save();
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

  return (
    <div className="flex h-full flex-col overflow-y-auto px-4 py-8 sm:px-10">
      <div className="mx-auto w-full max-w-3xl">
        {/* Plan header */}
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="mb-1 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-amber-700">
              <ClipboardList className="h-3 w-3" />
              {kind === "plan" ? "OpenSpec change" : "OpenSpec spec"}
            </div>
            <h1 className="truncate text-2xl font-semibold tracking-tight text-stone-900">{title}</h1>
            <p className="mt-0.5 font-mono text-[11px] text-stone-400">openspec/{path}</p>
          </div>

          {kind === "plan" && (
            <div className="flex shrink-0 items-center gap-1.5">
              {total > 0 && (
                <span className="mr-1 flex items-center gap-1.5 text-xs text-stone-500">
                  <span className="h-1.5 w-16 overflow-hidden rounded-full bg-stone-200">
                    <span
                      className={cn("block h-full", done === total ? "bg-emerald-500" : "bg-amber-500")}
                      style={{ width: `${Math.round((done / total) * 100)}%` }}
                    />
                  </span>
                  <span className="font-mono">
                    {done}/{total}
                  </span>
                </span>
              )}
              <Button
                variant="outline"
                size="sm"
                className="gap-1.5 text-xs"
                onClick={handleValidate}
                disabled={validating}
                title="openspec validate"
              >
                {validating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
                Validate
              </Button>
              {onApply && (
                <Button
                  size="sm"
                  className="gap-1.5 text-xs"
                  onClick={() => onApply(name)}
                  title="Implement the tasks with Claude Code (/openspec-apply-change)"
                >
                  <Play className="h-3.5 w-3.5" />
                  Apply
                </Button>
              )}
              {onArchive && total > 0 && done === total && (
                <Button
                  variant="outline"
                  size="sm"
                  className="gap-1.5 text-xs"
                  onClick={() => onArchive(name)}
                  title="Archive the change and merge its specs (/openspec-archive-change)"
                >
                  <Archive className="h-3.5 w-3.5" />
                  Archive
                </Button>
              )}
            </div>
          )}
        </div>

        {validation && (
          <div
            className={cn(
              "mb-4 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs",
              validation.ok
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-red-200 bg-red-50 text-red-800"
            )}
          >
            {validation.ok ? (
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            ) : (
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            )}
            <pre className="whitespace-pre-wrap font-mono text-[11px]">{validation.output || (validation.ok ? "Valid." : "Invalid.")}</pre>
          </div>
        )}

        {/* Artifact tabs */}
        {artifacts.length > 0 && (
          <div className="mb-3 flex flex-wrap gap-1 border-b border-stone-200">
            {artifacts.map((a) => (
              <button
                key={a.path}
                type="button"
                onClick={() => {
                  if (a.path === path) return;
                  if (dirty && !window.confirm("Discard unsaved changes to this file?")) return;
                  onSelectArtifact(a);
                }}
                className={cn(
                  "-mb-px border-b-2 px-2.5 py-1.5 font-mono text-[12px] transition-colors",
                  a.path === path
                    ? "border-stone-900 text-stone-900"
                    : "border-transparent text-stone-500 hover:text-stone-800"
                )}
              >
                {a.label}
              </button>
            ))}
          </div>
        )}

        <div className="rounded-2xl border border-stone-200/90 bg-white shadow-[0_1px_3px_rgba(0,0,0,0.04),0_8px_24px_rgba(0,0,0,0.03)]">
          <div className="flex items-center justify-between gap-2 border-b border-stone-100 px-4 py-2">
            <div className="inline-flex rounded-lg border border-stone-200 bg-stone-50 p-0.5 text-xs">
              {(["preview", "write"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium",
                    mode === m ? "bg-white text-stone-900 shadow-sm" : "text-stone-500 hover:text-stone-800"
                  )}
                >
                  {m === "write" ? <PenLine className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                  {m === "write" ? "Edit" : isTasks ? "Checklist" : "Read"}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-stone-400">{dirty ? "Unsaved · ⌘S" : "Saved"}</span>
              <Button size="sm" className="h-7 gap-1.5 rounded-full px-3 text-xs" onClick={() => void save()} disabled={!dirty || saving}>
                {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Save className="h-3 w-3" />}
                Save
              </Button>
            </div>
          </div>

          <div className="px-6 py-5">
            {loading ? (
              <div className="flex min-h-[240px] items-center justify-center text-sm text-stone-400">Loading…</div>
            ) : mode === "write" ? (
              <textarea
                value={content}
                onChange={(e) => setContent(e.target.value)}
                style={autoGrowStyle}
                spellCheck
                placeholder={`Write ${path.split("/").pop()}…`}
                className="min-h-[360px] w-full resize-none bg-transparent font-mono text-[13px] leading-relaxed text-stone-800 placeholder:text-stone-300 focus:outline-none"
              />
            ) : content.trim() ? (
              <article className="plan-markdown prose prose-stone prose-sm max-w-none prose-blockquote:font-normal prose-blockquote:not-italic [&_blockquote_p]:before:content-none [&_blockquote_p]:after:content-none prose-headings:tracking-tight prose-code:rounded prose-code:bg-stone-100 prose-code:px-1 prose-code:py-0.5 prose-code:font-mono prose-code:text-[12px] prose-code:before:content-none prose-code:after:content-none">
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
                            onChange={() => {
                              const next = toggleTaskLine(content, line);
                              setContent(next);
                              void save(next);
                            }}
                            className="mt-1 h-3.5 w-3.5 shrink-0 cursor-pointer accent-amber-600"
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
              <button
                type="button"
                onClick={() => setMode("write")}
                className="flex min-h-[240px] w-full items-center justify-center text-sm text-stone-400 hover:text-stone-600"
              >
                Empty file. Click to start writing.
              </button>
            )}
          </div>

          {error && (
            <div className="mx-5 mb-4 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50/80 px-3 py-2 text-xs text-red-700">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              {error}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
