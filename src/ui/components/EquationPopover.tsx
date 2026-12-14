import { useMemo, useState } from "react";
import katex from "katex";
import { Sigma } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

interface EquationPopoverProps {
  onInsert: (snippet: string) => void;
}

const PRESETS = [
  { label: "Latency p99", latex: "T_{p99} = T_{\\text{net}} + T_{\\text{compute}}" },
  { label: "Softmax", latex: "\\sigma(z)_i = \\frac{e^{z_i}}{\\sum_{j=1}^{K} e^{z_j}}" },
  { label: "Big-O", latex: "\\mathcal{O}(n \\log n)" },
  { label: "Bayes", latex: "P(A\\mid B) = \\frac{P(B\\mid A)P(A)}{P(B)}" },
];

export function EquationPopover({ onInsert }: EquationPopoverProps) {
  const [open, setOpen] = useState(false);
  const [latex, setLatex] = useState("E = mc^2");
  const [displayMode, setDisplayMode] = useState(true);

  const previewHtml = useMemo(() => {
    if (!latex.trim()) return { html: "", error: "" };
    try {
      const html = katex.renderToString(latex, {
        displayMode,
        throwOnError: false,
      });
      return { html, error: "" };
    } catch (err) {
      return { html: "", error: err instanceof Error ? err.message : "Invalid LaTeX" };
    }
  }, [latex, displayMode]);

  const handleInsert = () => {
    const trimmed = latex.trim();
    if (!trimmed) return;
    const snippet = displayMode ? `\n$$\n${trimmed}\n$$\n` : `$${trimmed}$`;
    onInsert(snippet);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 w-8 p-0 text-stone-400 hover:bg-stone-100 hover:text-stone-800"
          title="Insert LaTeX equation"
        >
          <Sigma className="h-4 w-4" />
          <span className="sr-only">Equation</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[360px] space-y-3" align="start">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">
            Insert Equation (KaTeX)
          </span>
          <div className="inline-flex rounded-md border border-stone-200 bg-stone-50 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setDisplayMode(false)}
              className={cn(
                "rounded px-2 py-0.5 transition-colors",
                !displayMode ? "bg-white font-medium text-stone-900 shadow-sm" : "text-stone-500"
              )}
            >
              Inline $
            </button>
            <button
              type="button"
              onClick={() => setDisplayMode(true)}
              className={cn(
                "rounded px-2 py-0.5 transition-colors",
                displayMode ? "bg-white font-medium text-stone-900 shadow-sm" : "text-stone-500"
              )}
            >
              Block $$
            </button>
          </div>
        </div>

        <Input
          value={latex}
          onChange={(e) => setLatex(e.target.value)}
          placeholder="e.g. \sum_{i=1}^n x_i"
          className="font-mono text-xs"
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              handleInsert();
            }
          }}
        />

        <div className="flex flex-wrap gap-1.5">
          {PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              onClick={() => setLatex(preset.latex)}
              className="rounded-md border border-stone-200 bg-stone-50 px-2 py-0.5 text-[11px] text-stone-600 transition-colors hover:border-stone-300 hover:bg-stone-100 hover:text-stone-900"
            >
              {preset.label}
            </button>
          ))}
        </div>

        <div className="min-h-[56px] overflow-x-auto rounded-lg border border-stone-200 bg-stone-50/80 px-3 py-2 text-center">
          {previewHtml.error ? (
            <p className="text-xs text-red-600">{previewHtml.error}</p>
          ) : (
            <div
              className="text-stone-900"
              dangerouslySetInnerHTML={{ __html: previewHtml.html }}
            />
          )}
        </div>

        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type="button" size="sm" onClick={handleInsert} disabled={!latex.trim()}>
            Insert
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
