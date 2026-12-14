import {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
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
  Eye,
  ImagePlus,
  Loader2,
  Paperclip,
  PenLine,
  PenTool,
  Save,
} from "lucide-react";
import {
  countJotWords,
  extractReferencedDiagrams,
  extractReferencedImages,
} from "@shared/wordCount";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { WordCountRing } from "@/components/WordCountRing";
import { EquationPopover } from "@/components/EquationPopover";
import { jotApi } from "@/lib/api";
import { cn } from "@/lib/utils";

interface JotEditorProps {
  slug: string | null;
  title: string;
  body: string;
  maxWords: number;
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
}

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
  maxWords,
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
  const isOverLimit = wordCount > maxWords;
  const diagrams = useMemo(() => extractReferencedDiagrams(body), [body]);
  const images = useMemo(() => extractReferencedImages(body), [body]);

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

  const canSave = !isOverLimit && !isSaving && (title.trim().length > 0 || body.trim().length > 0);

  return (
    <div className="flex h-full flex-col overflow-y-auto px-4 py-8 sm:px-10">
      <div className="mx-auto flex w-full max-w-3xl flex-col">
        {/* Tweet-like focused composer card */}
        <div
          onDragOver={(e) => {
            if (!e.dataTransfer.types.includes("Files")) return;
            e.preventDefault();
            setIsDraggingFile(true);
          }}
          onDragLeave={() => setIsDraggingFile(false)}
          onDrop={handleDrop}
          className={cn(
            "flex flex-col rounded-2xl border bg-white shadow-[0_1px_3px_rgba(0,0,0,0.04),0_8px_24px_rgba(0,0,0,0.03)] transition-all",
            isDraggingFile
              ? "border-amber-400 ring-2 ring-amber-200/80"
              : isOverLimit
                ? "border-red-300 ring-1 ring-red-100"
                : "border-stone-200/90"
          )}
        >
          {/* Card top bar: title + mode pill */}
          <div className="flex items-center justify-between gap-3 border-b border-stone-100 px-5 pt-4 pb-3">
            <input
              type="text"
              value={title}
              onChange={(e) => onTitleChange(e.target.value)}
              placeholder="Title this jot..."
              className="w-full bg-transparent text-lg font-semibold tracking-tight text-stone-900 placeholder:text-stone-300 focus:outline-none"
            />

            <div className="inline-flex shrink-0 rounded-lg border border-stone-200 bg-stone-50 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setMode("write")}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors",
                  mode === "write"
                    ? "bg-white text-stone-900 shadow-sm"
                    : "text-stone-500 hover:text-stone-800"
                )}
              >
                <PenLine className="h-3 w-3" />
                Write
              </button>
              <button
                type="button"
                onClick={() => setMode("preview")}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors",
                  mode === "preview"
                    ? "bg-white text-stone-900 shadow-sm"
                    : "text-stone-500 hover:text-stone-800"
                )}
              >
                <Eye className="h-3 w-3" />
                Preview
              </button>
            </div>
          </div>

          {/* Body area */}
          <div className="relative min-h-[320px] flex-1 px-5 py-4">
            {mode === "write" ? (
              <textarea
                ref={textareaRef}
                value={body}
                onChange={(e) => onBodyChange(e.target.value)}
                onPaste={handlePaste}
                placeholder="Write a focused note — drop an image, sketch a diagram, add $equations$, and keep it under 800 words..."
                style={autoGrowStyle}
                className="min-h-[300px] w-full resize-none bg-transparent text-[15px] leading-relaxed text-stone-800 placeholder:text-stone-300 focus:outline-none"
                spellCheck
              />
            ) : body.trim() ? (
              <article className="jot-markdown prose prose-stone prose-sm max-w-none min-h-[300px] prose-headings:tracking-tight prose-code:rounded prose-code:bg-stone-100 prose-code:px-1 prose-code:py-0.5 prose-code:font-mono prose-code:text-[13px] prose-code:before:content-none prose-code:after:content-none">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm, remarkMath]}
                  rehypePlugins={[rehypeKatex]}
                  urlTransform={(url) => resolveMediaSrc(url, diagramVersion)}
                  components={{
                    img: ({ src, alt }) => {
                      const diagramMatch = src?.match(/\/api\/files\/diagrams\/([^?]+)\.svg/);
                      const diagramName = diagramMatch ? decodeURIComponent(diagramMatch[1]) : null;
                      return (
                        <figure className="my-3 not-prose">
                          <img
                            src={src}
                            alt={alt ?? ""}
                            className="max-w-full rounded-xl border border-stone-200 bg-white p-2 shadow-sm"
                          />
                          {diagramName && (
                            <figcaption className="mt-1.5 flex items-center justify-between text-xs text-stone-400">
                              <span className="font-mono">jots/diagrams/{diagramName}.excalidraw</span>
                              <button
                                type="button"
                                onClick={() => handleEditDiagram(diagramName)}
                                className="inline-flex items-center gap-1 font-medium text-stone-600 hover:text-stone-900"
                              >
                                <PenTool className="h-3 w-3" />
                                Edit in Excalidraw
                              </button>
                            </figcaption>
                          )}
                        </figure>
                      );
                    },
                  }}
                >
                  {body}
                </ReactMarkdown>
              </article>
            ) : (
              <div className="flex min-h-[300px] items-center justify-center text-sm text-stone-400">
                Nothing to preview yet. Switch to Write to start jotting.
              </div>
            )}

            {isDraggingFile && (
              <div className="pointer-events-none absolute inset-2 flex items-center justify-center rounded-xl border-2 border-dashed border-amber-400 bg-amber-50/85 text-sm font-medium text-amber-900">
                Drop image to upload into jots/assets/
              </div>
            )}
          </div>

          {/* Over-limit or error banner */}
          {(isOverLimit || saveError || mediaError) && (
            <div className="mx-5 mb-3 flex items-center gap-2 rounded-lg border border-red-200 bg-red-50/80 px-3 py-2 text-xs text-red-700">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>
                {isOverLimit
                  ? `Over the ${maxWords}-word limit by ${wordCount - maxWords} words. Trim it down to keep this jot crisp.`
                  : saveError || mediaError}
              </span>
            </div>
          )}

          {/* Tweet-style bottom composer toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-stone-100 px-4 py-3">
            <div className="flex items-center gap-0.5">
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
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 gap-1.5 px-2.5 text-stone-600 hover:text-stone-900"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploadingImage}
                title="Insert image (or paste / drag-and-drop)"
              >
                {uploadingImage ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <ImagePlus className="h-4 w-4" />
                )}
                <span className="hidden sm:inline">Image</span>
              </Button>

              <EquationPopover onInsert={insertAtCursor} />

              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 gap-1.5 px-2.5 text-stone-600 hover:text-stone-900"
                onClick={handleOpenNewDiagram}
                title="Draw an Excalidraw diagram"
              >
                <PenTool className="h-4 w-4" />
                <span className="hidden sm:inline">Diagram</span>
              </Button>
            </div>

            <div className="flex items-center gap-3">
              <WordCountRing wordCount={wordCount} maxWords={maxWords} />

              <div className="h-4 w-px bg-stone-200" />

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleAttachClick}
                disabled={isOverLimit || (!slug && !body.trim() && !title.trim())}
                title="Send /jot-attach to the side terminal"
                className="gap-1.5 text-xs"
              >
                {justAttached ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <Paperclip className="h-3.5 w-3.5 text-stone-500" />
                )}
                <span className="hidden sm:inline">
                  {justAttached ? "Sent" : "Attach"}
                </span>
              </Button>

              {onPlan && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handlePlanClick}
                  disabled={isOverLimit || (!slug && !body.trim() && !title.trim())}
                  title="Turn this jot into an OpenSpec change (/jot-plan)"
                  className="gap-1.5 border-amber-300 bg-amber-50 text-xs text-amber-900 hover:bg-amber-100"
                >
                  {justPlanned ? (
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <ClipboardList className="h-3.5 w-3.5 text-amber-700" />
                  )}
                  <span className="hidden sm:inline">{justPlanned ? "Planning…" : "Plan this →"}</span>
                </Button>
              )}

              <Button
                type="button"
                size="sm"
                onClick={() => void onSave()}
                disabled={!canSave}
                className="rounded-full px-4 gap-1.5"
              >
                {isSaving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                {slug ? (isDirty ? "Save" : "Saved") : "Jot it"}
              </Button>
            </div>
          </div>
        </div>

        {/* Metadata & linked Excalidraw/image chips below composer */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-stone-400">
          <div className="flex flex-wrap items-center gap-1.5">
            {slug ? (
              <span className="font-mono text-[11px] text-stone-500">jots/{slug}.md</span>
            ) : (
              <span>Unsaved draft · ⌘S to save</span>
            )}
            {lastSavedAt && !isDirty && (
              <span className="text-stone-400">· saved</span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {diagrams.map((diag) => (
              <button
                key={diag}
                type="button"
                onClick={() => handleEditDiagram(diag)}
                className="inline-flex items-center gap-1 rounded-full border border-stone-200 bg-white px-2.5 py-0.5 font-mono text-[11px] text-stone-600 transition-colors hover:border-stone-300 hover:bg-stone-50 hover:text-stone-900"
                title={`Edit ${diag}.excalidraw`}
              >
                <PenTool className="h-2.5 w-2.5 text-amber-600" />
                {diag}.excalidraw
              </button>
            ))}
            {images.length > 0 && (
              <Badge variant="outline" className="font-mono text-[11px] font-normal">
                {images.length} image{images.length > 1 ? "s" : ""}
              </Badge>
            )}
          </div>
        </div>
      </div>

    </div>
  );
});
