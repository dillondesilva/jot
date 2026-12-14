import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import "katex/dist/katex.min.css";
import {
  AlertCircle,
  Check,
  ClipboardList,
  FileText,
  BookOpen,
  ImagePlus,
  Loader2,
  Paperclip,
  PenLine,
  PenTool,
} from "lucide-react";
import { countJotWords } from "@shared/wordCount";
import { linkifyJotLinks, resolveJotLink } from "@shared/links";
import type { JotSummary, PlanSummary } from "@shared/types";
import { PlanStatusPill } from "@/components/LeftSidebar";
import { EquationPopover } from "@/components/EquationPopover";
import { jotApi } from "@/lib/api";
import { cn } from "@/lib/utils";

interface JotEditorProps {
  slug: string | null;
  title: string;
  body: string;
  isDirty: boolean;
  isSaving: boolean;
  saveError: string | null;
  lastSavedAt: string | null;
  onTitleChange: (title: string) => void;
  onBodyChange: (body: string) => void;
  onSave: () => Promise<string | null>;
  onAttachToTerminal: () => Promise<void>;
  /** Hand the jot to OpenSpec (`/jot-plan`). Hidden when no planner is set up. */
  onPlan?: () => Promise<void>;
  /** Open the Excalidraw modal (owned by the workspace) for a new or existing diagram. */
  onNewDiagram: () => void;
  onEditDiagram: (name: string) => void;
  /** Bumped by the parent when diagram SVGs change, to bust image caches. */
  diagramVersion?: number;
  /** OpenSpec changes planned from this jot, shown at the foot of the page. */
  linkedPlans?: PlanSummary[];
  /** Opens a plan by id. */
  onOpenPlan?: (id: string) => void;
  /** All jots, for [[links]], autocomplete and the "Links to" list. */
  jots?: JotSummary[];
  /** Jots that link here. */
  backlinks?: JotSummary[];
  onOpenJot?: (slug: string) => void;
}

/** Pixel position of a caret in a textarea, via a mirror div with the same text styling. */
function caretCoordinates(textarea: HTMLTextAreaElement, position: number): { top: number; left: number; height: number } {
  const style = window.getComputedStyle(textarea);
  const mirror = document.createElement("div");
  for (const prop of [
    "boxSizing", "width", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
    "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
    "fontFamily", "fontSize", "fontWeight", "fontStyle", "letterSpacing", "lineHeight",
    "textTransform", "wordSpacing", "tabSize",
  ] as const) {
    mirror.style[prop] = style[prop];
  }
  mirror.style.position = "absolute";
  mirror.style.visibility = "hidden";
  mirror.style.whiteSpace = "pre-wrap";
  mirror.style.overflowWrap = "break-word";
  mirror.style.top = "0";
  mirror.style.left = "-9999px";
  mirror.textContent = textarea.value.slice(0, position);
  const marker = document.createElement("span");
  marker.textContent = textarea.value.slice(position) || ".";
  mirror.appendChild(marker);
  document.body.appendChild(mirror);
  const coords = { top: marker.offsetTop, left: marker.offsetLeft, height: parseFloat(style.lineHeight) || 24 };
  document.body.removeChild(mirror);
  return coords;
}

const LINK_TRIGGER = /\[\[([^\[\]\n|]*)$/;

export interface JotEditorHandle {
  insertAtCursor: (snippet: string) => void;
  /** Currently selected text in the body, if any. */
  getSelection: () => string;
}

const autoGrowStyle = { fieldSizing: "content" } as CSSProperties;

function resolveMediaSrc(rawSrc: string | undefined, diagramVersion: number): string {
  if (!rawSrc) return "";
  const trimmed = rawSrc.trim();
  if (trimmed.startsWith("./assets/") || trimmed.startsWith("assets/")) {
    const fileName = trimmed.replace(/^\.?\/?assets\//, "");
    return `/api/files/assets/${encodeURIComponent(fileName)}`;
  }
  if (trimmed.startsWith("./diagrams/") || trimmed.startsWith("diagrams/")) {
    const fileName = trimmed.replace(/^\.?\/?diagrams\//, "");
    return `/api/files/diagrams/${encodeURIComponent(fileName)}?v=${diagramVersion}`;
  }
  // Allow only safe http(s) URLs; block javascript:, data:, etc.
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://") || trimmed.startsWith("/api/files/")) {
    return trimmed;
  }
  return "";
}

export const JotEditor = forwardRef<JotEditorHandle, JotEditorProps>(function JotEditor({
  slug,
  title,
  body,
  isDirty,
  isSaving,
  saveError,
  lastSavedAt,
  onTitleChange,
  onBodyChange,
  onSave,
  onAttachToTerminal,
  onPlan,
  onNewDiagram,
  onEditDiagram,
  diagramVersion = 0,
  linkedPlans,
  onOpenPlan,
  jots = [],
  backlinks = [],
  onOpenJot,
}, ref) {
  const [mode, setMode] = useState<"write" | "preview">("write");
  const [uploadingImage, setUploadingImage] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [justAttached, setJustAttached] = useState(false);
  const [justPlanned, setJustPlanned] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const wordCount = useMemo(() => countJotWords(body), [body]);

  // [[ autocomplete: the open "[[" before the caret, what's typed after it, and where to draw the list
  const [linkQuery, setLinkQuery] = useState<{ start: number; text: string; top: number; left: number } | null>(null);
  const [linkIndex, setLinkIndex] = useState(0);
  const linkOptions = useMemo(() => {
    if (!linkQuery) return [];
    const q = linkQuery.text.trim().toLowerCase();
    return jots
      .filter((j) => j.slug !== slug)
      .filter((j) => !q || j.title.toLowerCase().includes(q) || j.slug.includes(q))
      .slice(0, 8);
  }, [linkQuery, jots, slug]);

  const updateLinkQuery = useCallback((textarea: HTMLTextAreaElement) => {
    const caret = textarea.selectionStart;
    if (caret !== textarea.selectionEnd) return setLinkQuery(null);
    const match = textarea.value.slice(0, caret).match(LINK_TRIGGER);
    if (!match) return setLinkQuery(null);
    const coords = caretCoordinates(textarea, caret);
    setLinkQuery((prev) => {
      if (!prev || prev.start !== caret - match[1].length) setLinkIndex(0);
      return { start: caret - match[1].length, text: match[1], top: coords.top + coords.height, left: coords.left };
    });
  }, []);

  const completeLink = useCallback(
    (jot: JotSummary) => {
      const textarea = textareaRef.current;
      if (!textarea || !linkQuery) return;
      const caret = textarea.selectionStart;
      // Swallow a "]]" the user already typed after the caret
      const after = body.slice(caret).startsWith("]]") ? caret + 2 : caret;
      const inserted = `${jot.slug}]]`;
      const next = body.slice(0, linkQuery.start) + inserted + body.slice(after);
      onBodyChange(next);
      setLinkQuery(null);
      const pos = linkQuery.start + inserted.length;
      window.requestAnimationFrame(() => {
        textarea.focus();
        textarea.setSelectionRange(pos, pos);
      });
    },
    [body, linkQuery, onBodyChange]
  );

  const outgoing = useMemo(() => {
    const seen = new Set<string>();
    const resolved: JotSummary[] = [];
    const missing: string[] = [];
    for (const target of jots.find((j) => j.slug === slug)?.links ?? []) {
      const jot = resolveJotLink(target, jots);
      const key = jot ? jot.slug : `?${target}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (jot) resolved.push(jot);
      else missing.push(target);
    }
    return { resolved, missing };
  }, [jots, slug]);

  const renderedBody = useMemo(() => linkifyJotLinks(body, jots), [body, jots]);

  const insertAtCursor = useCallback(
    (snippet: string) => {
      const textarea = textareaRef.current;
      if (!textarea) {
        const prefix = body.length > 0 && !body.endsWith("\n") ? "\n" : "";
        onBodyChange(`${body}${prefix}${snippet}`);
        return;
      }

      const start = textarea.selectionStart ?? body.length;
      const end = textarea.selectionEnd ?? body.length;
      const before = body.slice(0, start);
      const after = body.slice(end);
      const next = `${before}${snippet}${after}`;
      onBodyChange(next);

      window.requestAnimationFrame(() => {
        textarea.focus();
        const cursor = start + snippet.length;
        textarea.setSelectionRange(cursor, cursor);
      });
    },
    [body, onBodyChange]
  );

  const uploadImageFile = useCallback(
    async (file: File) => {
      if (!file.type.startsWith("image/")) {
        setMediaError("Only image files (PNG, JPEG, WebP, GIF, SVG) can be inserted.");
        return;
      }
      setUploadingImage(true);
      setMediaError(null);
      try {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(new Error("Could not read image file."));
          reader.readAsDataURL(file);
        });
        const uploaded = await jotApi.uploadImage(dataUrl, file.name);
        insertAtCursor(`\n${uploaded.markdownEmbed}\n`);
      } catch (err) {
        setMediaError(err instanceof Error ? err.message : "Image upload failed.");
      } finally {
        setUploadingImage(false);
      }
    },
    [insertAtCursor]
  );

  const handlePaste = useCallback(
    (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            void uploadImageFile(file);
            return;
          }
        }
      }
    },
    [uploadImageFile]
  );

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      setIsDraggingFile(false);
      // Plain-text drops (e.g. a diagram dragged from the sidebar) are inserted
      // natively by the textarea at the drop position.
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      const file = e.dataTransfer.files?.[0];
      if (file && file.type.startsWith("image/")) {
        void uploadImageFile(file);
      }
    },
    [uploadImageFile]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.code === "KeyE") {
        e.preventDefault();
        setMode((m) => (m === "write" ? "preview" : "write"));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleOpenNewDiagram = onNewDiagram;
  const handleEditDiagram = onEditDiagram;

  useImperativeHandle(
    ref,
    () => ({
      insertAtCursor(snippet: string) {
        setMode("write");
        insertAtCursor(snippet);
      },
      getSelection() {
        const textarea = textareaRef.current;
        if (!textarea || mode !== "write") return "";
        return body.slice(textarea.selectionStart ?? 0, textarea.selectionEnd ?? 0);
      },
    }),
    [insertAtCursor, body, mode]
  );

  const handlePlanClick = async () => {
    if (!onPlan) return;
    await onPlan();
    setJustPlanned(true);
    window.setTimeout(() => setJustPlanned(false), 1800);
  };

  const handleAttachClick = async () => {
    await onAttachToTerminal();
    setJustAttached(true);
    window.setTimeout(() => setJustAttached(false), 1800);
  };

  const canSave = !isSaving && (title.trim().length > 0 || body.trim().length > 0);

  const status = !slug
    ? "Draft"
    : isSaving
      ? "Saving…"
      : isDirty
        ? "Edited"
        : lastSavedAt
          ? "Saved"
          : "";

  const iconBtn =
    "inline-flex h-8 w-8 items-center justify-center rounded-md text-stone-400 transition-colors hover:bg-stone-100 hover:text-stone-800 disabled:pointer-events-none disabled:opacity-40";
  const nothingToSend = (!slug && !body.trim() && !title.trim());

  return (
    <div
      className="relative flex h-full flex-col bg-white"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setIsDraggingFile(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setIsDraggingFile(false);
      }}
      onDrop={handleDrop}
    >
      {/* View header: quiet icon toolbar, like Obsidian's note header */}
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 px-3">
        <div className="flex items-center">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                void uploadImageFile(file);
                e.target.value = "";
              }
            }}
          />
          <button
            type="button"
            className={iconBtn}
            onClick={() => fileInputRef.current?.click()}
            disabled={uploadingImage}
            title="Insert image (or paste / drop one)"
          >
            {uploadingImage ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImagePlus className="h-4 w-4" />}
          </button>
          <EquationPopover onInsert={insertAtCursor} />
          <button type="button" className={iconBtn} onClick={handleOpenNewDiagram} title="Draw an Excalidraw diagram">
            <PenTool className="h-4 w-4" />
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            className={iconBtn}
            onClick={() => setMode(mode === "write" ? "preview" : "write")}
            title={mode === "write" ? "Reading view (⌘E)" : "Editing view (⌘E)"}
            aria-label="Toggle reading view"
          >
            {mode === "write" ? <BookOpen className="h-4 w-4" /> : <PenLine className="h-4 w-4" />}
          </button>
          <button
            type="button"
            className={iconBtn}
            onClick={handleAttachClick}
            disabled={nothingToSend}
            title="Attach to Claude in the terminal (/jot-attach)"
          >
            {justAttached ? <Check className="h-4 w-4 text-emerald-600" /> : <Paperclip className="h-4 w-4" />}
          </button>
          {onPlan && (
            <button
              type="button"
              onClick={handlePlanClick}
              disabled={nothingToSend}
              title="Turn this jot into an OpenSpec change (/jot-plan)"
              className="ml-1 inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-amber-800 transition-colors hover:bg-amber-50 disabled:pointer-events-none disabled:opacity-40"
            >
              {justPlanned ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <ClipboardList className="h-3.5 w-3.5" />}
              {justPlanned ? "Planning…" : "Plan this"}
            </button>
          )}
        </div>
      </div>

      {/* The page */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex min-h-full w-full max-w-[46rem] flex-col px-8 pb-24 pt-8 sm:px-12">
          <input
            type="text"
            value={title}
            onChange={(e) => onTitleChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === "ArrowDown") {
                e.preventDefault();
                setMode("write");
                window.requestAnimationFrame(() => textareaRef.current?.focus());
              }
            }}
            placeholder="Untitled"
            className="w-full bg-transparent text-[2rem] font-bold leading-tight tracking-tight text-stone-900 placeholder:text-stone-300 focus:outline-none"
          />

          {(saveError || mediaError) && (
            <div className="mt-3 flex items-center gap-2 text-xs text-red-600">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>
                {saveError || mediaError}
              </span>
            </div>
          )}

          <div className="relative mt-5 flex-1">
            {mode === "write" ? (
              <textarea
                ref={textareaRef}
                value={body}
                onChange={(e) => {
                  onBodyChange(e.target.value);
                  updateLinkQuery(e.target);
                }}
                onKeyDown={(e) => {
                  if (!linkQuery || linkOptions.length === 0) {
                    if (linkQuery && e.key === "Escape") setLinkQuery(null);
                    return;
                  }
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault();
                    const step = e.key === "ArrowDown" ? 1 : -1;
                    setLinkIndex((i) => (i + step + linkOptions.length) % linkOptions.length);
                  } else if (e.key === "Enter" || e.key === "Tab") {
                    e.preventDefault();
                    completeLink(linkOptions[Math.min(linkIndex, linkOptions.length - 1)]);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setLinkQuery(null);
                  }
                }}
                onClick={(e) => updateLinkQuery(e.currentTarget)}
                onBlur={() => window.setTimeout(() => setLinkQuery(null), 120)}
                onPaste={handlePaste}
                placeholder="Start writing. Type [[ to link another jot, paste or drop images, add $equations$…"
                style={autoGrowStyle}
                className="min-h-[50vh] w-full resize-none bg-transparent text-[16px] leading-7 text-stone-800 placeholder:text-stone-300 focus:outline-none"
                spellCheck
              />
            ) : null}
            {mode === "write" && linkQuery && (
              <div
                className="absolute z-20 w-72 overflow-hidden rounded-lg border border-stone-200 bg-white py-1 shadow-lg"
                style={{ top: linkQuery.top + 4, left: Math.min(linkQuery.left, 400) }}
                role="listbox"
                aria-label="Link a jot"
              >
                <div className="px-3 pb-1 pt-0.5 text-[10px] font-medium uppercase tracking-wider text-stone-400">
                  Link a jot
                </div>
                {linkOptions.length === 0 ? (
                  <div className="px-3 py-1.5 text-xs text-stone-400">No matching jots</div>
                ) : (
                  linkOptions.map((jot, i) => (
                    <button
                      key={jot.slug}
                      type="button"
                      role="option"
                      aria-selected={i === linkIndex}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        completeLink(jot);
                      }}
                      onMouseEnter={() => setLinkIndex(i)}
                      className={cn(
                        "flex w-full flex-col px-3 py-1.5 text-left",
                        i === linkIndex ? "bg-stone-100" : "hover:bg-stone-50"
                      )}
                    >
                      <span className="truncate text-sm text-stone-800">{jot.title}</span>
                      <span className="truncate font-mono text-[10px] text-stone-400">{jot.slug}</span>
                    </button>
                  ))
                )}
              </div>
            )}
            {mode === "write" ? null : body.trim() ? (
              <article className="jot-markdown prose prose-stone max-w-none prose-h1:text-[2rem] prose-h1:font-bold prose-h1:mb-6 prose-h2:text-xl prose-h2:mt-8 prose-h3:text-lg prose-headings:tracking-tight prose-code:rounded prose-code:bg-stone-100 prose-code:px-1 prose-code:py-0.5 prose-code:font-mono prose-code:text-[14px] prose-code:before:content-none prose-code:after:content-none">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm, remarkMath]}
                  rehypePlugins={[rehypeKatex]}
                  urlTransform={(url) =>
                    url.startsWith("jot:") || url.startsWith("jot-missing:") ? url : resolveMediaSrc(url, diagramVersion)
                  }
                  components={{
                    a: ({ href, children }) => {
                      if (href?.startsWith("jot:")) {
                        const target = href.slice(4);
                        return (
                          <a
                            href={`#${target}`}
                            onClick={(e) => {
                              e.preventDefault();
                              onOpenJot?.(target);
                            }}
                            className="jot-wikilink"
                          >
                            {children}
                          </a>
                        );
                      }
                      if (href?.startsWith("jot-missing:")) {
                        return (
                          <span
                            className="jot-wikilink-missing"
                            title={`No jot called “${decodeURIComponent(href.slice(12))}” yet`}
                          >
                            {children}
                          </span>
                        );
                      }
                      return href ? (
                        <a href={href} target="_blank" rel="noreferrer">
                          {children}
                        </a>
                      ) : (
                        <>{children}</>
                      );
                    },
                    img: ({ src, alt }) => {
                      const diagramMatch = src?.match(/\/api\/files\/diagrams\/([^?]+)\.svg/);
                      const diagramName = diagramMatch ? decodeURIComponent(diagramMatch[1]) : null;
                      return (
                        <span className="group relative my-4 block not-prose">
                          <img src={src} alt={alt ?? ""} className="max-w-full rounded-lg" />
                          {diagramName && (
                            <button
                              type="button"
                              onClick={() => handleEditDiagram(diagramName)}
                              className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-md bg-white/90 px-2 py-1 text-xs font-medium text-stone-600 opacity-0 shadow-sm ring-1 ring-stone-200 transition-opacity hover:text-stone-900 group-hover:opacity-100"
                            >
                              <PenTool className="h-3 w-3" />
                              Edit
                            </button>
                          )}
                        </span>
                      );
                    },
                  }}
                >
                  {renderedBody}
                </ReactMarkdown>
              </article>
            ) : (
              <button
                type="button"
                onClick={() => setMode("write")}
                className="text-[16px] text-stone-300 hover:text-stone-500"
              >
                Nothing here yet. Click to start writing.
              </button>
            )}
          </div>

          {slug && ((linkedPlans?.length ?? 0) > 0 || outgoing.resolved.length > 0 || outgoing.missing.length > 0 || backlinks.length > 0) && (
            <div className="mt-12 space-y-5 border-t border-stone-100 pt-5">
              {linkedPlans && linkedPlans.length > 0 && (
                <FooterSection title="Plans">
                  {linkedPlans.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => onOpenPlan?.(p.id)}
                      className="flex w-full items-center gap-3 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-stone-50"
                    >
                      <ClipboardList className="h-3.5 w-3.5 shrink-0 text-stone-400" />
                      <span className="min-w-0 flex-1 truncate text-sm text-stone-800">{p.title}</span>
                      <PlanStatusPill status={p.status} />
                      <span className="w-28 shrink-0 text-right font-mono text-[10px] text-stone-400">
                        {p.status === "archived"
                          ? `shipped ${p.archivedAt ?? ""}`
                          : p.tasksTotal > 0
                            ? `${p.tasksDone}/${p.tasksTotal} tasks`
                            : p.createdAt
                              ? `since ${p.createdAt}`
                              : ""}
                      </span>
                    </button>
                  ))}
                </FooterSection>
              )}
              {(outgoing.resolved.length > 0 || outgoing.missing.length > 0) && (
                <FooterSection title="Links to">
                  <div className="flex flex-wrap gap-1.5 px-1">
                    {outgoing.resolved.map((j) => (
                      <JotChip key={j.slug} jot={j} onOpen={onOpenJot} />
                    ))}
                    {outgoing.missing.map((target) => (
                      <span
                        key={target}
                        className="inline-flex items-center rounded-md px-2 py-1 text-sm text-stone-400 line-through decoration-stone-300"
                        title="No jot with this name yet"
                      >
                        {target}
                      </span>
                    ))}
                  </div>
                </FooterSection>
              )}
              {backlinks.length > 0 && (
                <FooterSection title="Referenced by">
                  <div className="flex flex-wrap gap-1.5 px-1">
                    {backlinks.map((j) => (
                      <JotChip key={j.slug} jot={j} onOpen={onOpenJot} />
                    ))}
                  </div>
                </FooterSection>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Status bar, bottom-right like Obsidian */}
      <div className="pointer-events-none absolute bottom-2 right-3 flex items-center gap-2 rounded-md bg-white/90 px-2 py-1 text-[11px] text-stone-400">
        <span className="tabular-nums">
          {wordCount} {wordCount === 1 ? "word" : "words"}
        </span>
        {status && <span>· {status}</span>}
        {!slug && (
          <button
            type="button"
            onClick={() => void onSave()}
            disabled={!canSave}
            className="pointer-events-auto rounded px-1.5 py-0.5 font-medium text-stone-700 hover:bg-stone-100 disabled:opacity-40"
            title="Create jots/<title>.md (⌘S)"
          >
            Create ⌘S
          </button>
        )}
      </div>

      {isDraggingFile && (
        <div className="pointer-events-none absolute inset-3 flex items-center justify-center rounded-xl border-2 border-dashed border-amber-400 bg-amber-50/85 text-sm font-medium text-amber-900">
          Drop image to upload into jots/assets/
        </div>
      )}
    </div>
  );
});

function FooterSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 px-1 text-[11px] font-medium uppercase tracking-wider text-stone-400">{title}</div>
      {children}
    </div>
  );
}

function JotChip({ jot, onOpen }: { jot: JotSummary; onOpen?: (slug: string) => void }) {
  return (
    <button
      type="button"
      onClick={() => onOpen?.(jot.slug)}
      className="inline-flex items-center gap-1.5 rounded-md bg-stone-50 px-2 py-1 text-sm text-stone-700 ring-1 ring-stone-200/70 transition-colors hover:bg-stone-100 hover:text-stone-900"
    >
      <FileText className="h-3.5 w-3.5 text-stone-400" />
      {jot.title}
    </button>
  );
}
