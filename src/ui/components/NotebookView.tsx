import { useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { HighlightedCode } from "@/components/CodeView";

/** The parts of an .ipynb (nbformat 4) the viewer shows. */
type Multiline = string | string[];
interface NotebookOutput {
  output_type: "stream" | "execute_result" | "display_data" | "error" | string;
  name?: string;
  text?: Multiline;
  data?: Record<string, Multiline>;
  ename?: string;
  evalue?: string;
  traceback?: string[];
}
interface NotebookCell {
  cell_type: "code" | "markdown" | "raw" | string;
  source?: Multiline;
  execution_count?: number | null;
  outputs?: NotebookOutput[];
}
interface Notebook {
  cells?: NotebookCell[];
  metadata?: {
    kernelspec?: { display_name?: string; language?: string };
    language_info?: { name?: string };
  };
}

const join = (value: Multiline | undefined) => (Array.isArray(value) ? value.join("") : (value ?? ""));
// Tracebacks and some stream output carry terminal colours
const stripAnsi = (text: string) => text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

function Markdown({ text }: { text: string }) {
  return (
    <div className="prose prose-stone prose-sm max-w-none prose-pre:bg-stone-50 prose-pre:text-stone-800">
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[rehypeKatex]}>
        {text}
      </ReactMarkdown>
    </div>
  );
}

/**
 * HTML output (pandas tables and the like) in a sandboxed frame: no scripts run,
 * and it's sized to its content.
 */
function HtmlOutput({ html }: { html: string }) {
  const ref = useRef<HTMLIFrameElement | null>(null);
  const [height, setHeight] = useState(40);
  const doc = `<!doctype html><html><head><meta charset="utf-8"><style>
    body{margin:0;font:12px/1.5 ui-sans-serif,system-ui,sans-serif;color:#292524}
    table{border-collapse:collapse;font-size:12px}th,td{border:1px solid #e7e5e4;padding:3px 8px;text-align:right}
    th{background:#fafaf9}tr:nth-child(even) td{background:#fcfcfb}
  </style></head><body>${html}</body></html>`;
  return (
    <iframe
      ref={ref}
      title="Cell output"
      sandbox="allow-same-origin"
      srcDoc={doc}
      onLoad={() => {
        const body = ref.current?.contentDocument?.documentElement;
        if (body) setHeight(Math.min(body.scrollHeight + 4, 1200));
      }}
      style={{ height }}
      className="w-full border-0 bg-transparent"
    />
  );
}

function Output({ output }: { output: NotebookOutput }) {
  if (output.output_type === "stream") {
    return (
      <pre
        className={
          "whitespace-pre-wrap break-words font-mono text-[12px] leading-[1.5] " +
          (output.name === "stderr" ? "rounded bg-red-50 px-2 py-1 text-red-800" : "text-stone-700")
        }
      >
        {stripAnsi(join(output.text))}
      </pre>
    );
  }
  if (output.output_type === "error") {
    return (
      <pre className="overflow-x-auto whitespace-pre rounded bg-red-50 px-2 py-1 font-mono text-[12px] leading-[1.5] text-red-800">
        {stripAnsi((output.traceback ?? []).join("\n")) || `${output.ename}: ${output.evalue}`}
      </pre>
    );
  }
  const data = output.data ?? {};
  for (const type of ["image/png", "image/jpeg", "image/gif"]) {
    if (data[type]) {
      return <img alt="Cell output" src={`data:${type};base64,${join(data[type]).replace(/\s/g, "")}`} className="max-w-full" />;
    }
  }
  if (data["image/svg+xml"]) {
    // As an image, so scripts in it can't run
    const svg = join(data["image/svg+xml"]);
    return <img alt="Cell output" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} className="max-w-full" />;
  }
  if (data["text/html"]) return <HtmlOutput html={join(data["text/html"])} />;
  if (data["text/markdown"]) return <Markdown text={join(data["text/markdown"])} />;
  if (data["text/latex"]) return <Markdown text={join(data["text/latex"])} />;
  if (data["text/plain"]) {
    return (
      <pre className="whitespace-pre-wrap break-words font-mono text-[12px] leading-[1.5] text-stone-700">
        {stripAnsi(join(data["text/plain"]))}
      </pre>
    );
  }
  return null;
}

/** A Jupyter notebook as cells: markdown rendered, code highlighted, saved outputs shown. */
export function NotebookView({ content }: { content: string }) {
  const notebook = useMemo(() => JSON.parse(content) as Notebook, [content]);
  const cells = notebook.cells ?? [];
  const language =
    notebook.metadata?.language_info?.name ?? notebook.metadata?.kernelspec?.language ?? "python";
  const kernel = notebook.metadata?.kernelspec?.display_name;

  return (
    <div className="h-full overflow-y-auto bg-white">
      <div className="mx-auto max-w-4xl space-y-3 px-6 py-5">
        <p className="text-[11px] uppercase tracking-wide text-stone-400">
          Notebook · {cells.length} cell{cells.length === 1 ? "" : "s"}
          {kernel ? ` · ${kernel}` : ""} · read-only, outputs as last saved
        </p>
        {cells.map((cell, i) => {
          const source = join(cell.source);
          if (cell.cell_type === "markdown") {
            return (
              <div key={i} className="px-1">
                <Markdown text={source} />
              </div>
            );
          }
          if (cell.cell_type !== "code") {
            return (
              <pre key={i} className="whitespace-pre-wrap font-mono text-[12px] text-stone-500">
                {source}
              </pre>
            );
          }
          return (
            <div key={i} className="flex gap-2">
              <span className="w-10 shrink-0 pt-2 text-right font-mono text-[11px] text-stone-400">
                [{cell.execution_count ?? " "}]
              </span>
              <div className="min-w-0 flex-1 space-y-2">
                <pre className="overflow-x-auto rounded-md border border-stone-200 bg-stone-50 px-3 py-2">
                  <HighlightedCode code={source} language={language} />
                </pre>
                {(cell.outputs ?? []).length > 0 && (
                  <div className="space-y-1.5 overflow-x-auto px-1">
                    {(cell.outputs ?? []).map((output, j) => (
                      <Output key={j} output={output} />
                    ))}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
