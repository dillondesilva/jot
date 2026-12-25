import { LanguageDescription, type Language } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { HighlightStyle } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";

/** Asks the app to open a project file in the code peek. */
export interface OpenFileRequest {
  /** Relative to the project (or `cwd`), absolute, or a file:// URL. */
  path: string;
  /** Folder a terminal path was printed in, to resolve relative paths. */
  cwd?: string;
  line?: number;
}

const OPEN_FILE_EVENT = "jot:open-file";

export function requestOpenFile(request: OpenFileRequest): void {
  window.dispatchEvent(new CustomEvent<OpenFileRequest>(OPEN_FILE_EVENT, { detail: request }));
}

export function onOpenFileRequest(listener: (request: OpenFileRequest) => void): () => void {
  const handler = (e: Event) => listener((e as CustomEvent<OpenFileRequest>).detail);
  window.addEventListener(OPEN_FILE_EVENT, handler);
  return () => window.removeEventListener(OPEN_FILE_EVENT, handler);
}

/** The language for a file name (or a notebook's kernel language), loaded on demand. */
export async function loadLanguage(nameOrFile: string): Promise<Language | null> {
  const desc =
    LanguageDescription.matchFilename(languages, nameOrFile) ??
    LanguageDescription.matchLanguageName(languages, nameOrFile, true);
  if (!desc) return null;
  try {
    return (await desc.load()).language;
  } catch {
    return null;
  }
}

/** Light, GitHub-like colours for code. */
export const codeHighlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword], color: "#cf222e" },
  { tag: [t.definitionKeyword, t.modifier, t.self, t.null, t.bool], color: "#cf222e" },
  { tag: [t.string, t.special(t.string), t.regexp, t.character], color: "#0a3069" },
  { tag: [t.number, t.atom, t.constant(t.name), t.unit], color: "#0550ae" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "#6e7781", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName], color: "#8250df" },
  { tag: [t.definition(t.variableName), t.definition(t.propertyName)], color: "#953800" },
  { tag: [t.typeName, t.className, t.namespace], color: "#953800" },
  { tag: [t.tagName, t.angleBracket], color: "#116329" },
  { tag: [t.attributeName, t.propertyName], color: "#0550ae" },
  { tag: [t.heading], color: "#0550ae", fontWeight: "600" },
  { tag: [t.emphasis], fontStyle: "italic" },
  { tag: [t.strong], fontWeight: "600" },
  { tag: [t.link, t.url], color: "#0a3069", textDecoration: "underline" },
  { tag: [t.meta, t.processingInstruction, t.annotation], color: "#6e7781" },
  { tag: [t.invalid], color: "#82071e" },
]);

/**
 * Scores how well `query` matches `path` as an in-order subsequence, favouring
 * matches in the file name, at word starts and in runs. Null when it doesn't match.
 */
export function fuzzyScore(query: string, path: string): { score: number; indices: number[] } | null {
  const q = query.toLowerCase().replace(/\s+/g, "");
  if (!q) return { score: 0, indices: [] };
  const p = path.toLowerCase();
  const nameStart = path.lastIndexOf("/") + 1;

  // Best case: the query sits whole in the file name
  const inName = p.indexOf(q, nameStart);
  if (inName >= 0) {
    const indices = Array.from({ length: q.length }, (_, i) => inName + i);
    return { score: 100 + (inName === nameStart ? 20 : 0) - path.length * 0.05, indices };
  }

  // Otherwise the query's letters in order: within the file name if they fit there, else anywhere
  const fitsName = subsequenceFrom(q, p, nameStart);
  const indices: number[] = [];
  let score = fitsName ? 10 : 0;
  let from = fitsName ? nameStart : 0;
  let prev = -2;
  for (const ch of q) {
    const at = p.indexOf(ch, from);
    if (at < 0) return null;
    const boundary = at === 0 || "/._- ".includes(p[at - 1]);
    score += 1;
    if (at === prev + 1) score += 5;
    if (boundary) score += 4;
    if (at >= nameStart) score += 3;
    indices.push(at);
    prev = at;
    from = at + 1;
  }
  return { score: score - path.length * 0.05, indices };
}

function subsequenceFrom(q: string, p: string, start: number): boolean {
  let at = start;
  for (const ch of q) {
    at = p.indexOf(ch, at);
    if (at < 0) return false;
    at += 1;
  }
  return true;
}

const RECENT_KEY = "jot.recent-files";

export function recentFiles(): string[] {
  try {
    const list = JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? "[]") as unknown;
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function rememberRecentFile(path: string): void {
  try {
    const next = [path, ...recentFiles().filter((p) => p !== path)].slice(0, 12);
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
