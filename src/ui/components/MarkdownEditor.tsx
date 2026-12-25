import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { Annotation, EditorState, StateEffect, StateField, type Range } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  WidgetType,
  keymap,
  placeholder as placeholderExt,
  type DecorationSet,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { autocompletion, completionKeymap, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { tags } from "@lezer/highlight";
import type { JotSummary } from "@shared/types";
import { mathPreview } from "./mathPreview";
import { markdownFormatKeymap } from "./markdownFormat";
import "katex/dist/katex.min.css";

/** Where an @jotai request sits in the document while it runs. */
export interface AiRequest {
  prompt: string;
  /** Text before and after the request, for context. */
  before: string;
  after: string;
}

export interface AiCallbacks {
  /** Streamed text so far (replaces what was shown before). */
  onText: (text: string) => void;
  signal: AbortSignal;
}

export interface MarkdownEditorHandle {
  insertAtCursor: (snippet: string) => void;
  getSelection: () => string;
  focus: () => void;
}

interface MarkdownEditorProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** Jots offered by [[ autocomplete. */
  jots: JotSummary[];
  currentSlug: string | null;
  /** Turns a markdown image path into a URL the browser can load ("" to skip). */
  resolveImage: (src: string) => string;
  /** Bumped when diagrams change, to refresh previews. */
  imageVersion: number;
  onEditDiagram: (name: string) => void;
  onImageFile: (file: File) => void;
  /** Runs an @jotai request; resolves with the final markdown. Absent: @jotai is plain text. */
  runAi?: (request: AiRequest, callbacks: AiCallbacks) => Promise<string>;
}

/* ---------------- image and diagram previews ---------------- */

const IMAGE_REGEX = /!\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

class ImagePreviewWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
    readonly diagram: string | null,
    readonly onEditDiagram: (name: string) => void
  ) {
    super();
  }

  eq(other: ImagePreviewWidget) {
    return other.src === this.src && other.alt === this.alt && other.diagram === this.diagram;
  }

  toDOM() {
    const wrap = document.createElement("div");
    wrap.className = "cm-jot-preview";
    const img = document.createElement("img");
    img.src = this.src;
    img.alt = this.alt;
    img.draggable = false;
    img.onerror = () => wrap.classList.add("cm-jot-preview-broken");
    wrap.appendChild(img);
    if (this.diagram) {
      const name = this.diagram;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "cm-jot-preview-edit";
      button.textContent = "Edit diagram";
      button.onmousedown = (e) => e.preventDefault();
      button.onclick = () => this.onEditDiagram(name);
      wrap.appendChild(button);
    }
    return wrap;
  }

  ignoreEvent() {
    return true;
  }
}

interface PreviewConfig {
  resolveImage: (src: string) => string;
  onEditDiagram: (name: string) => void;
  version: number;
}

function buildPreviews(state: EditorState, config: PreviewConfig): DecorationSet {
  const decorations: Range<Decoration>[] = [];
  const doc = state.doc;
  for (let i = 1; i <= doc.lines; i++) {
    const line = doc.line(i);
    if (!line.text.includes("![")) continue;
    IMAGE_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = IMAGE_REGEX.exec(line.text))) {
      const url = config.resolveImage(match[2]);
      if (!url) continue;
      const diagram = url.match(/\/api\/files\/diagrams\/([^?]+)\.svg/);
      decorations.push(
        Decoration.widget({
          widget: new ImagePreviewWidget(
            url,
            match[1],
            diagram ? decodeURIComponent(diagram[1]) : null,
            config.onEditDiagram
          ),
          block: true,
          side: 1,
        }).range(line.to)
      );
    }
  }
  return Decoration.set(decorations, true);
}

const setPreviewConfig = StateEffect.define<PreviewConfig>();

function previewField(initial: PreviewConfig) {
  return StateField.define<{ config: PreviewConfig; decorations: DecorationSet }>({
    create: (state) => ({ config: initial, decorations: buildPreviews(state, initial) }),
    update(value, tr) {
      let config = value.config;
      for (const effect of tr.effects) if (effect.is(setPreviewConfig)) config = effect.value;
      if (config === value.config && !tr.docChanged) return value;
      return { config, decorations: buildPreviews(tr.state, config) };
    },
    provide: (field) => EditorView.decorations.from(field, (v) => v.decorations),
  });
}

/* ---------------- @jotai: inline AI ---------------- */

const AI_LINE = /^\s*@jotai\b\s*(.*)$/i;

interface AiRun {
  id: number;
  pos: number;
  text: string;
  error: string | null;
}

const aiStart = StateEffect.define<{ id: number; pos: number }>();
const aiUpdate = StateEffect.define<{ id: number; text?: string; error?: string }>();
const aiEnd = StateEffect.define<{ id: number }>();

class AiWidget extends WidgetType {
  constructor(
    readonly run: AiRun,
    readonly onCancel: (id: number) => void
  ) {
    super();
  }

  eq(other: AiWidget) {
    return other.run.id === this.run.id && other.run.text === this.run.text && other.run.error === this.run.error;
  }

  toDOM() {
    const wrap = document.createElement("div");
    wrap.className = "cm-jot-ai" + (this.run.error ? " cm-jot-ai-error" : "");
    const head = document.createElement("div");
    head.className = "cm-jot-ai-head";
    const label = document.createElement("span");
    label.className = "cm-jot-ai-label";
    label.textContent = this.run.error ? "jotai couldn't write this" : this.run.text ? "jotai is writing…" : "AI thinking…";
    head.appendChild(label);
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "cm-jot-ai-cancel";
    cancel.textContent = this.run.error ? "Dismiss" : "Stop";
    cancel.onmousedown = (e) => e.preventDefault();
    cancel.onclick = () => this.onCancel(this.run.id);
    head.appendChild(cancel);
    wrap.appendChild(head);
    const body = document.createElement("div");
    body.className = "cm-jot-ai-body";
    body.textContent = this.run.error ?? this.run.text;
    if (body.textContent) wrap.appendChild(body);
    return wrap;
  }

  ignoreEvent() {
    return true;
  }
}

function aiField(onCancel: (id: number) => void) {
  return StateField.define<AiRun[]>({
    create: () => [],
    update(runs, tr) {
      let next = tr.docChanged ? runs.map((r) => ({ ...r, pos: tr.changes.mapPos(r.pos, 1) })) : runs;
      for (const effect of tr.effects) {
        if (effect.is(aiStart)) next = [...next, { id: effect.value.id, pos: effect.value.pos, text: "", error: null }];
        else if (effect.is(aiUpdate)) {
          const { id, text, error } = effect.value;
          next = next.map((r) => (r.id === id ? { ...r, text: text ?? r.text, error: error ?? r.error } : r));
        } else if (effect.is(aiEnd)) next = next.filter((r) => r.id !== effect.value.id);
      }
      return next;
    },
    provide: (field) =>
      EditorView.decorations.from(field, (runs) =>
        Decoration.set(
          runs.map((run) => Decoration.widget({ widget: new AiWidget(run, onCancel), block: true, side: 1 }).range(run.pos)),
          true
        )
      ),
  });
}

/* ---------------- look ---------------- */

const editorTheme = EditorView.theme({
  "&": { fontSize: "16px", color: "#292524", backgroundColor: "transparent" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "inherit", lineHeight: "1.75rem", overflow: "visible" },
  ".cm-content": { padding: "0", minHeight: "50vh", caretColor: "#292524" },
  ".cm-line": { padding: "0" },
  ".cm-placeholder": { color: "#d6d3d1" },
  ".cm-cursor": { borderLeftColor: "#292524" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": { backgroundColor: "#fde68a99 !important" },
  ".cm-tooltip": { border: "1px solid #e7e5e4", borderRadius: "8px", overflow: "hidden", boxShadow: "0 8px 24px rgb(0 0 0 / 0.08)" },
  ".cm-tooltip-autocomplete > ul": { fontFamily: "inherit", maxHeight: "16rem" },
  ".cm-tooltip-autocomplete > ul > li": { padding: "4px 10px !important", lineHeight: "1.4" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "#f5f5f4", color: "#1c1917" },
  ".cm-completionDetail": { marginLeft: "8px", fontStyle: "normal", fontFamily: "ui-monospace, monospace", fontSize: "11px", color: "#a8a29e" },
});

const markdownHighlight = HighlightStyle.define([
  { tag: tags.heading1, fontSize: "1.5em", fontWeight: "700" },
  { tag: tags.heading2, fontSize: "1.25em", fontWeight: "700" },
  { tag: tags.heading3, fontSize: "1.1em", fontWeight: "600" },
  { tag: [tags.heading4, tags.heading5, tags.heading6], fontWeight: "600" },
  { tag: tags.strong, fontWeight: "700" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: tags.link, color: "#92400e" },
  { tag: tags.url, color: "#a8a29e" },
  { tag: tags.monospace, fontFamily: "ui-monospace, monospace", fontSize: "0.9em", backgroundColor: "#f5f5f4", borderRadius: "3px" },
  { tag: tags.quote, color: "#57534e", fontStyle: "italic" },
  { tag: [tags.processingInstruction, tags.meta, tags.punctuation], color: "#a8a29e" },
]);

/** Changes the editor makes to match `value`, so they don't echo back through onChange. */
const External = Annotation.define<boolean>();

/* ---------------- component ---------------- */

export const MarkdownEditor = forwardRef<MarkdownEditorHandle, MarkdownEditorProps>(function MarkdownEditor(
  { value, onChange, placeholder, jots, currentSlug, resolveImage, imageVersion, onEditDiagram, onImageFile, runAi },
  ref
) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  // Latest props for callbacks created once with the editor
  const latest = useRef({ onChange, jots, currentSlug, onImageFile, runAi, onEditDiagram });
  latest.current = { onChange, jots, currentSlug, onImageFile, runAi, onEditDiagram };
  const aborts = useRef(new Map<number, AbortController>());

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let nextId = 1;

    const finishRun = (view: EditorView, id: number) => {
      aborts.current.get(id)?.abort();
      aborts.current.delete(id);
      view.dispatch({ effects: aiEnd.of({ id }) });
    };

    const startAi = (view: EditorView): boolean => {
      const run = latest.current.runAi;
      if (!run) return false;
      const { state } = view;
      const sel = state.selection.main;
      if (!sel.empty) return false;
      const line = state.doc.lineAt(sel.head);
      const match = line.text.match(AI_LINE);
      if (!match || sel.head !== line.to) return false;
      const prompt = match[1].trim();
      if (!prompt) return false;

      const id = nextId++;
      const controller = new AbortController();
      aborts.current.set(id, controller);
      const before = state.doc.sliceString(0, line.from);
      const after = state.doc.sliceString(line.to);
      // Swap the @jotai line for a live "thinking" block; the prompt isn't saved into the jot
      view.dispatch({
        changes: { from: line.from, to: line.to, insert: "" },
        effects: aiStart.of({ id, pos: line.from }),
        selection: { anchor: line.from },
      });

      run({ prompt, before, after }, {
        signal: controller.signal,
        onText: (text) => {
          if (!controller.signal.aborted) view.dispatch({ effects: aiUpdate.of({ id, text }) });
        },
      })
        .then((text) => {
          if (controller.signal.aborted) return;
          const runs = view.state.field(ai, false) ?? [];
          const current = runs.find((r) => r.id === id);
          aborts.current.delete(id);
          if (!current) return;
          const insert = text.trim();
          view.dispatch({
            changes: insert ? { from: current.pos, insert } : undefined,
            effects: aiEnd.of({ id }),
          });
        })
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          aborts.current.delete(id);
          const runs = view.state.field(ai, false) ?? [];
          const current = runs.find((r) => r.id === id);
          if (!current) return;
          // Put the request back so nothing typed is lost, and show why it failed
          view.dispatch({
            changes: { from: current.pos, insert: line.text },
            effects: aiUpdate.of({ id, error: err instanceof Error ? err.message : "Something went wrong." }),
          });
        });
      return true;
    };

    const ai = aiField((id) => {
      const view = viewRef.current;
      if (view) finishRun(view, id);
    });

    const jotCompletions = (context: CompletionContext): CompletionResult | null => {
      const match = context.matchBefore(/\[\[[^[\]\n|]*/);
      if (!match) return null;
      const options = latest.current.jots
        .filter((j) => j.slug !== latest.current.currentSlug)
        .map((j) => ({
          label: j.title || j.slug,
          detail: j.slug,
          apply: (view: EditorView, _c: unknown, from: number, to: number) => {
            const closing = view.state.sliceDoc(to, to + 2) === "]]" ? 2 : 0;
            const insert = `${j.slug}]]`;
            view.dispatch({
              changes: { from, to: to + closing, insert },
              selection: { anchor: from + insert.length },
            });
          },
        }));
      return {
        from: match.from + 2,
        options,
        filter: true,
        validFor: /^[^[\]\n|]*$/,
      };
    };

    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: value,
        extensions: [
          history(),
          EditorView.lineWrapping,
          markdown({ base: markdownLanguage }),
          syntaxHighlighting(markdownHighlight),
          editorTheme,
          placeholderExt(placeholder ?? ""),
          autocompletion({ override: [jotCompletions], icons: false, activateOnTyping: true }),
          keymap.of([{ key: "Enter", run: startAi }]),
          keymap.of(markdownFormatKeymap),
          keymap.of([...completionKeymap, ...defaultKeymap, ...historyKeymap, indentWithTab]),
          mathPreview,
          previewField({ resolveImage, onEditDiagram: (n) => latest.current.onEditDiagram(n), version: imageVersion }),
          ai,
          EditorView.contentAttributes.of({ spellcheck: "true", "aria-label": "Jot body" }),
          EditorView.domEventHandlers({
            paste(event) {
              for (const item of Array.from(event.clipboardData?.items ?? [])) {
                const file = item.type.startsWith("image/") ? item.getAsFile() : null;
                if (file) {
                  event.preventDefault();
                  latest.current.onImageFile(file);
                  return true;
                }
              }
              return false;
            },
            drop(event) {
              const file = event.dataTransfer?.files?.[0];
              if (!file) return false;
              // Images are uploaded; CodeMirror would otherwise paste a file's raw bytes as text
              event.preventDefault();
              if (file.type.startsWith("image/")) latest.current.onImageFile(file);
              return true;
            },
          }),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return;
            if (update.transactions.some((tr) => tr.annotation(External))) return;
            latest.current.onChange(update.state.doc.toString());
          }),
        ],
      }),
    });
    viewRef.current = view;
    return () => {
      for (const controller of aborts.current.values()) controller.abort();
      aborts.current.clear();
      view.destroy();
      viewRef.current = null;
    };
    // The editor is created once; later prop changes are applied below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Follow `value` when it changes from outside (another jot opened, file changed on disk)
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === value) return;
    const head = Math.min(view.state.selection.main.head, value.length);
    view.dispatch({
      changes: { from: 0, to: current.length, insert: value },
      selection: { anchor: head },
      annotations: [External.of(true)],
    });
  }, [value]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: setPreviewConfig.of({
        resolveImage,
        onEditDiagram: (n) => latest.current.onEditDiagram(n),
        version: imageVersion,
      }),
    });
  }, [resolveImage, imageVersion]);

  useImperativeHandle(
    ref,
    () => ({
      insertAtCursor(snippet: string) {
        const view = viewRef.current;
        if (!view) return;
        const { from, to } = view.state.selection.main;
        view.dispatch({
          changes: { from, to, insert: snippet },
          selection: { anchor: from + snippet.length },
          scrollIntoView: true,
        });
        view.focus();
      },
      getSelection() {
        const view = viewRef.current;
        if (!view) return "";
        const { from, to } = view.state.selection.main;
        return view.state.sliceDoc(from, to);
      },
      focus() {
        viewRef.current?.focus();
      },
    }),
    []
  );

  return <div ref={hostRef} className="jot-cm" />;
});
