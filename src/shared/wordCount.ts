/**
 * Counts words in a jot's markdown body using tweet-like fairness:
 * - Excludes markdown image/diagram embed paths like ![alt](./diagrams/flow.svg)
 * - Strips URL targets from links [label](https://...) so only visible words count
 * - Strips markdown formatting markers while preserving prose, code identifiers, and equation tokens
 */
export function countJotWords(markdown: string): number {
  if (!markdown || !markdown.trim()) {
    return 0;
  }

  const cleaned = markdown
    // Remove HTML comments (e.g. diagram metadata)
    .replace(/<!--[\s\S]*?-->/g, " ")
    // Remove image/diagram embeds completely so asset filenames don't inflate word count
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    // Keep visible link text, drop URL target
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    // Strip code fence delimiter lines (keep code body words)
    .replace(/^```[^\n]*$/gm, " ")
    // Strip inline formatting symbols
    .replace(/[*_~`>#]+/g, " ")
    // Strip LaTeX delimiters
    .replace(/\$\$/g, " ")
    .replace(/\$/g, " ");

  const tokens = cleaned
    .trim()
    .split(/\s+/)
    .filter((token) => /[A-Za-z0-9\u00C0-\u024F\u0400-\u04FF\u4E00-\u9FFF]/.test(token));

  return tokens.length;
}

/**
 * Extracts referenced relative diagram basenames (from ./diagrams/<name>.svg or .excalidraw)
 */
export function extractReferencedDiagrams(markdown: string): string[] {
  const matches = new Set<string>();
  const regex = /(?:\.\/)?diagrams\/([a-zA-Z0-9_-]+)\.(?:svg|excalidraw)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(markdown)) !== null) {
    matches.add(match[1]);
  }
  return Array.from(matches);
}

/**
 * Extracts referenced relative image filenames (from ./assets/<filename>)
 */
export function extractReferencedImages(markdown: string): string[] {
  const matches = new Set<string>();
  const regex = /(?:\.\/)?assets\/([a-zA-Z0-9._-]+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(markdown)) !== null) {
    matches.add(match[1]);
  }
  return Array.from(matches);
}
