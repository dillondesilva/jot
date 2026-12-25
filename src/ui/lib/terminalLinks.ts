import type { IBufferRange, ILink, ILinkHandler, ILinkProvider, Terminal } from "@xterm/xterm";
import { jotApi } from "@/lib/api";
import { requestOpenFile } from "@/lib/code";

/**
 * Links in agent terminals: file paths an agent prints (and file:// links, which
 * Claude Code prints for files it wrote) open in jot's read-only peek, instead
 * of handing the file to another app. Web links still open in the browser.
 */

/** OSC 8 hyperlinks (text an app marked as a link). */
export function terminalLinkHandler(cwd: string | undefined): ILinkHandler {
  return {
    allowNonHttpProtocols: true,
    activate(_event, uri) {
      if (uri.startsWith("file://")) {
        const match = uri.match(/#L?(\d+)$/);
        requestOpenFile({ path: uri.replace(/#.*$/, ""), cwd, line: match ? Number(match[1]) : undefined });
      } else if (/^https?:\/\//.test(uri)) {
        window.open(uri, "_blank", "noopener");
      }
    },
  };
}

// Path-like runs: letters, digits and the usual path punctuation, maybe ending in :line[:col]
const CANDIDATE = /[\w@.+~/-]+(?::\d+(?::\d+)?)?/g;
const CACHE_MS = 10_000;

/** Plain paths in the output (`src/app.py`, `./notebooks/x.ipynb:12`), checked against the project. */
export function filePathLinkProvider(term: Terminal, cwd: string | undefined): ILinkProvider {
  const cache = new Map<string, { at: number; exists: Promise<boolean> }>();
  const exists = (path: string) => {
    const hit = cache.get(path);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.exists;
    const lookup = jotApi.resolveCodePath(path, cwd).then(Boolean, () => false);
    cache.set(path, { at: Date.now(), exists: lookup });
    return lookup;
  };

  return {
    provideLinks(y, callback) {
      // Work on the whole logical line, so a path that wrapped onto the next row still links
      const buffer = term.buffer.active;
      const cols = term.cols;
      let first = y - 1;
      while (first > 0 && buffer.getLine(first)?.isWrapped) first -= 1;
      let last = y - 1;
      while (buffer.getLine(last + 1)?.isWrapped) last += 1;
      let line = "";
      for (let row = first; row <= last; row++) {
        const text = buffer.getLine(row)?.translateToString(row === last) ?? "";
        line += row === last ? text : text.padEnd(cols);
      }
      if (!line.trim()) return callback(undefined);
      // Buffer position (1-based) of a character in the logical line
      const at = (index: number) => ({ x: (index % cols) + 1, y: first + 1 + Math.floor(index / cols) });
      const found: { start: number; path: string; text: string; line?: number }[] = [];
      for (const m of line.matchAll(CANDIDATE)) {
        if (found.length >= 20) break;
        let text = m[0];
        const start = m.index ?? 0;
        // The rest of a URL after its "scheme:": the web links addon has it
        if (text.startsWith("//")) continue;
        let lineNo: number | undefined;
        const pos = text.match(/:(\d+)(?::\d+)?$/);
        let path = text;
        if (pos) {
          lineNo = Number(pos[1]);
          path = text.slice(0, pos.index);
        }
        // Sentence punctuation isn't part of the path
        const trimmed = path.replace(/[.,]+$/, "");
        if (trimmed !== path) {
          path = trimmed;
          if (!pos) text = trimmed;
        }
        const looksLikeFile = path.includes("/") || /\.[A-Za-z][A-Za-z0-9]{0,9}$/.test(path);
        if (path.length < 3 || !looksLikeFile || /^[\d.]+$/.test(path)) continue;
        found.push({ start, path, text, line: lineNo });
      }
      if (found.length === 0) return callback(undefined);

      void Promise.all(found.map((f) => exists(f.path))).then((ok) => {
        const links: ILink[] = [];
        found.forEach((f, i) => {
          if (!ok[i]) return;
          const range: IBufferRange = { start: at(f.start), end: at(f.start + f.text.length - 1) };
          // Each row is asked for separately: only links that touch this one
          if (range.end.y < y || range.start.y > y) return;
          links.push({
            range,
            text: f.text,
            decorations: { underline: true, pointerCursor: true },
            activate: () => requestOpenFile({ path: f.path, cwd, line: f.line }),
          });
        });
        callback(links.length > 0 ? links : undefined);
      });
    },
  };
}
