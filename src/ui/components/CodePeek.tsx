import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, Copy, FileCode2, Loader2, X } from "lucide-react";
import type { CodeFile } from "@shared/types";
import { jotApi } from "@/lib/api";
import { formatBytes, rememberRecentFile, type OpenFileRequest } from "@/lib/code";
import { CodeView } from "@/components/CodeView";
import { NotebookView } from "@/components/NotebookView";

interface CodePeekProps {
  request: OpenFileRequest;
  /** What closing goes back to (the jot or plan's name). */
  backTo: string;
  onClose: () => void;
}

/**
 * A read-only look at a project file, laid over the centre pane. It's a peek,
 * not a place to work: Esc (or the back button) returns to the document.
 */
export function CodePeek({ request, backTo, onClose }: CodePeekProps) {
  const [file, setFile] = useState<CodeFile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  // Take focus so Esc works (a text file's editor takes it from here)
  useEffect(() => {
    rootRef.current?.focus();
  }, [request]);

  useEffect(() => {
    let cancelled = false;
    setFile(null);
    setError(null);
    jotApi
      .readCodeFile(request.path, request.cwd)
      .then((f) => {
        if (cancelled) return;
        setFile(f);
        rememberRecentFile(f.path);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not open the file.");
      });
    return () => {
      cancelled = true;
    };
  }, [request]);

  const fileName = file?.path.split("/").pop() ?? request.path.split("/").pop() ?? request.path;
  const folder = file && file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/") + 1) : "";

  const copyPath = () => {
    if (!file) return;
    void navigator.clipboard.writeText(file.path).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    });
  };

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      className="absolute inset-0 z-10 flex flex-col bg-white outline-none shadow-[0_0_0_1px_rgba(0,0,0,0.04)]"
      role="dialog"
      aria-label={`Viewing ${fileName}`}
      onKeyDown={(e) => {
        // CodeMirror handles Esc first when its search panel is open
        if (e.key === "Escape" && !e.defaultPrevented) {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-stone-200 bg-stone-50/80 px-2">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs text-stone-500 hover:bg-stone-200/60 hover:text-stone-800"
          title="Back (Esc)"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span className="max-w-[12rem] truncate">{backTo}</span>
        </button>
        <span className="h-4 w-px bg-stone-200" />
        <FileCode2 className="h-3.5 w-3.5 shrink-0 text-stone-400" />
        <span className="min-w-0 truncate font-mono text-xs" title={file?.absPath}>
          <span className="text-stone-400">{folder}</span>
          <span className="font-medium text-stone-800">{fileName}</span>
        </span>
        {file && <span className="shrink-0 text-[11px] text-stone-400">{formatBytes(file.size)} · read-only</span>}
        <span className="flex-1" />
        {file && (
          <button
            type="button"
            onClick={copyPath}
            className="rounded-md p-1.5 text-stone-400 hover:bg-stone-200/60 hover:text-stone-700"
            title="Copy path"
            aria-label="Copy path"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          className="rounded-md p-1.5 text-stone-400 hover:bg-stone-200/60 hover:text-stone-700"
          title="Close (Esc)"
          aria-label="Close file"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="relative min-h-0 flex-1">
        {error ? (
          <Message>{error}</Message>
        ) : !file ? (
          <Message>
            <Loader2 className="h-4 w-4 animate-spin" /> Opening…
          </Message>
        ) : file.kind === "notebook" && file.content !== undefined ? (
          <NotebookView content={file.content} />
        ) : file.kind === "text" && file.content !== undefined ? (
          <CodeView content={file.content} fileName={fileName} line={request.line} />
        ) : file.kind === "image" ? (
          <div className="flex h-full items-center justify-center overflow-auto bg-[radial-gradient(circle,#e7e5e4_1px,transparent_1px)] [background-size:12px_12px] p-6">
            <img src={jotApi.codeRawUrl(file.absPath)} alt={fileName} className="max-h-full max-w-full object-contain" />
          </div>
        ) : file.kind === "too-large" ? (
          <Message>This file is too large to show here ({formatBytes(file.size)}).</Message>
        ) : (
          <Message>This looks like a binary file, so there's nothing to show.</Message>
        )}
      </div>
    </div>
  );
}

function Message({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full items-center justify-center gap-2 px-6 text-center text-sm text-stone-500">{children}</div>;
}
