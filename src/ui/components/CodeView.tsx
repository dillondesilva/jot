import { useEffect, useRef, useState, type ReactNode } from "react";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, drawSelection, highlightActiveLine, keymap, lineNumbers } from "@codemirror/view";
import { defaultKeymap } from "@codemirror/commands";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { highlightCode } from "@lezer/highlight";
import { syntaxHighlighting, type Language } from "@codemirror/language";
import { StyleModule } from "style-mod";
import { codeHighlight, loadLanguage } from "@/lib/code";

const viewTheme = EditorView.theme({
  "&": { height: "100%", fontSize: "12.5px", backgroundColor: "#ffffff" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    lineHeight: "1.6",
  },
  ".cm-gutters": { backgroundColor: "#fafaf9", color: "#a8a29e", borderRight: "1px solid #e7e5e4" },
  ".cm-activeLine": { backgroundColor: "#fafaf9" },
  ".cm-activeLineGutter": { backgroundColor: "#f5f5f4", color: "#57534e" },
  ".cm-line.jot-target-line": { backgroundColor: "#fef3c7" },
  ".cm-panels": { backgroundColor: "#fafaf9", borderColor: "#e7e5e4" },
});

/** A whole file, read-only, with line numbers and ⌘F search. Scrolls to `line` (1-based) if given. */
export function CodeView({ content, fileName, line }: { content: string; fileName: string; line?: number }) {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const language = new Compartment();
    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: content,
        extensions: [
          EditorState.readOnly.of(true),
          lineNumbers(),
          highlightActiveLine(),
          drawSelection(),
          search({ top: true }),
          highlightSelectionMatches(),
          keymap.of([...searchKeymap, ...defaultKeymap]),
          syntaxHighlighting(codeHighlight),
          language.of([]),
          viewTheme,
          EditorView.contentAttributes.of({ "aria-label": `Contents of ${fileName}` }),
        ],
      }),
    });

    let cancelled = false;
    void loadLanguage(fileName).then((lang) => {
      if (!cancelled && lang) view.dispatch({ effects: language.reconfigure(lang) });
    });

    if (line && line >= 1 && line <= view.state.doc.lines) {
      const target = view.state.doc.line(line);
      view.dispatch({
        selection: { anchor: target.from },
        effects: EditorView.scrollIntoView(target.from, { y: "center" }),
      });
    }
    view.focus();

    return () => {
      cancelled = true;
      view.destroy();
    };
  }, [content, fileName, line]);

  return <div ref={hostRef} className="h-full min-h-0" />;
}

/** Syntax-highlighted code as plain markup, for notebook cells (cheaper than an editor per cell). */
export function HighlightedCode({ code, language: languageName }: { code: string; language: string }) {
  const [language, setLanguage] = useState<Language | null>(null);

  useEffect(() => {
    // Outside an editor the colours' stylesheet has to be added by hand
    if (codeHighlight.module) StyleModule.mount(document, codeHighlight.module);
    let cancelled = false;
    void loadLanguage(languageName).then((lang) => {
      if (!cancelled) setLanguage(lang);
    });
    return () => {
      cancelled = true;
    };
  }, [languageName]);

  const nodes: ReactNode[] = [];
  if (language) {
    let key = 0;
    highlightCode(
      code,
      language.parser.parse(code),
      codeHighlight,
      (text, classes) => {
        nodes.push(
          classes ? (
            <span key={key++} className={classes}>
              {text}
            </span>
          ) : (
            text
          )
        );
      },
      () => nodes.push("\n")
    );
  } else {
    nodes.push(code);
  }

  return <code className="block whitespace-pre font-mono text-[12.5px] leading-[1.6] text-stone-800">{nodes}</code>;
}
