import { EditorState, StateField, type Range } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import katex from "katex";

/**
 * Live equation previews in the editor, like Obsidian:
 * - `$$ … $$` blocks keep their source and show the rendered equation underneath.
 * - Inline `$ … $` is shown rendered; moving the cursor into it shows the source again.
 * Code fences and inline code are left alone.
 */

function render(latex: string, displayMode: boolean): { html: string; error: boolean } {
  try {
    return { html: katex.renderToString(latex, { displayMode, throwOnError: true, output: "html" }), error: false };
  } catch (err) {
    const message = err instanceof Error ? err.message.replace(/^KaTeX parse error:\s*/, "") : "Invalid equation";
    return { html: escapeHtml(message), error: true };
  }
}

function escapeHtml(text: string) {
  return text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

class BlockMathWidget extends WidgetType {
  /** `editAt` set: the widget replaces the source, and clicking it moves the cursor there. */
  constructor(readonly latex: string, readonly editAt: number | null = null) {
    super();
  }
  eq(other: BlockMathWidget) {
    return other.latex === this.latex && other.editAt === this.editAt;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("div");
    const { html, error } = render(this.latex, true);
    wrap.className = error ? "cm-jot-math-block cm-jot-math-error" : "cm-jot-math-block";
    wrap.innerHTML = this.latex.trim() ? html : "";
    if (this.editAt !== null) {
      const at = this.editAt;
      wrap.classList.add("cm-jot-math-folded");
      wrap.title = "Click to edit";
      wrap.onmousedown = (e) => {
        e.preventDefault();
        view.dispatch({ selection: { anchor: at } });
        view.focus();
      };
    }
    return wrap;
  }
  ignoreEvent() {
    return false;
  }
}

class InlineMathWidget extends WidgetType {
  constructor(readonly latex: string, readonly from: number) {
    super();
  }
  eq(other: InlineMathWidget) {
    return other.latex === this.latex && other.from === this.from;
  }
  toDOM(view: EditorView) {
    const span = document.createElement("span");
    const { html, error } = render(this.latex, false);
    span.className = error ? "cm-jot-math-inline cm-jot-math-error" : "cm-jot-math-inline";
    span.innerHTML = html;
    span.title = "Click to edit";
    // Clicking puts the cursor inside the source, which reveals it
    span.onmousedown = (e) => {
      e.preventDefault();
      view.dispatch({ selection: { anchor: this.from + 1 } });
      view.focus();
    };
    return span;
  }
  ignoreEvent() {
    return false;
  }
}

const FENCE = /^\s*(```|~~~)/;
const INLINE_MATH = /(^|[^\\$])\$(?!\s)([^$\n]+?)(?<![\s\\])\$(?!\$|\d)/g;
const INLINE_CODE = /`+[^`\n]*`+/g;

function build(state: EditorState): DecorationSet {
  const decorations: Range<Decoration>[] = [];
  const doc = state.doc;
  const sel = state.selection.main;
  let inFence = false;

  // Outside the cursor: show only the equation. Inside: the source, with the equation under it.
  const pushBlock = (latex: string, from: number, to: number, editAt = from + 2) => {
    const editing = sel.from <= to && sel.to >= from;
    if (editing || !latex.trim()) {
      decorations.push(Decoration.widget({ widget: new BlockMathWidget(latex), block: true, side: 1 }).range(to));
    } else {
      decorations.push(
        Decoration.replace({ widget: new BlockMathWidget(latex, editAt), block: true }).range(from, to)
      );
    }
  };

  for (let i = 1; i <= doc.lines; i++) {
    const line = doc.line(i);
    const text = line.text;

    if (FENCE.test(text)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !text.includes("$")) continue;

    // Block math: a line starting with $$
    const trimmed = text.trim();
    if (trimmed.startsWith("$$")) {
      const rest = trimmed.slice(2);
      const closeSame = rest.indexOf("$$");
      if (closeSame >= 0) {
        // $$ … $$ on one line
        pushBlock(rest.slice(0, closeSame), line.from, line.to);
        continue;
      }
      // Multi-line: find the closing $$
      const body: string[] = [rest];
      let j = i + 1;
      let closed = false;
      for (; j <= doc.lines; j++) {
        const t = doc.line(j).text;
        const idx = t.indexOf("$$");
        if (idx >= 0) {
          body.push(t.slice(0, idx));
          closed = true;
          break;
        }
        body.push(t);
      }
      if (!closed) break; // unfinished block: leave the rest as source while typing
      const end = doc.line(j);
      // Clicking puts the cursor at the start of the equation itself, not after the opening $$
      pushBlock(body.join("\n"), line.from, end.to, Math.min(doc.line(i + 1).from, end.to));
      i = j;
      continue;
    }

    // Inline math, skipping inline code
    const code: Array<[number, number]> = [];
    INLINE_CODE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = INLINE_CODE.exec(text))) code.push([m.index, m.index + m[0].length]);

    INLINE_MATH.lastIndex = 0;
    while ((m = INLINE_MATH.exec(text))) {
      const start = m.index + m[1].length;
      const end = start + m[2].length + 2;
      if (code.some(([a, b]) => start < b && end > a)) continue;
      const from = line.from + start;
      const to = line.from + end;
      // Show the source while the cursor or selection touches it
      if (sel.from <= to && sel.to >= from) continue;
      decorations.push(Decoration.replace({ widget: new InlineMathWidget(m[2], from) }).range(from, to));
    }
  }
  return Decoration.set(decorations, true);
}

export const mathPreview = StateField.define<DecorationSet>({
  create: build,
  update(value, tr) {
    if (!tr.docChanged && !tr.selection) return value;
    return build(tr.state);
  },
  provide: (field) => [
    EditorView.decorations.from(field),
    EditorView.atomicRanges.of((view) => view.state.field(field)),
  ],
});
