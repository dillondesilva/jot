import { EditorSelection, type EditorState, type Transaction } from "@codemirror/state";
import type { Command, KeyBinding } from "@codemirror/view";

/** How many `*` run back from `pos` (direction -1) or forward from it (direction 1). */
function starRun(state: EditorState, pos: number, direction: 1 | -1, limit: number): number {
  const line = state.doc.lineAt(direction === -1 ? Math.max(0, pos - 1) : pos);
  let n = 0;
  while (n < limit) {
    const at = direction === -1 ? pos - n - 1 : pos + n;
    if (at < line.from || at >= line.to) break;
    if (state.sliceDoc(at, at + 1) !== "*") break;
    n += 1;
  }
  return n;
}

/** `**` (bold) is on when a run has at least two stars, `*` (italic) when it has an odd count. */
function hasStyle(run: number, marker: "**" | "*"): boolean {
  return marker === "**" ? run >= 2 : run % 2 === 1;
}

/**
 * Turns bold (`**`) or italic (`*`) on or off for each selection, the way word
 * processors do: wraps the selection (or the word at the cursor, or an empty pair
 * to type into), and unwraps it if it's already styled, whether the markers are
 * just outside the selection or included in it.
 */
function toggleMarker(marker: "**" | "*"): Command {
  const size = marker.length;
  return ({ state, dispatch }) => {
    if (state.readOnly) return false;
    const tr: Transaction = state.update(
      state.changeByRange((range) => {
        let { from, to } = range;
        // A bare cursor in a word styles the whole word
        if (from === to) {
          const word = state.wordAt(from);
          if (word && word.from < from && from < word.to) ({ from, to } = word);
          // At either edge of a styled word (`**word|**`), unstyle it rather than add an empty pair
          else if (
            word &&
            hasStyle(starRun(state, word.from, -1, 3), marker) &&
            hasStyle(starRun(state, word.to, 1, 3), marker)
          )
            ({ from, to } = word);
        }

        // Markers just outside the selection: `**|text|**`
        const before = starRun(state, from, -1, 3);
        const after = starRun(state, to, 1, 3);
        if (hasStyle(before, marker) && hasStyle(after, marker)) {
          return {
            changes: [
              { from: from - size, to: from },
              { from: to, to: to + size },
            ],
            range: EditorSelection.range(range.anchor - size, range.head - size),
          };
        }

        // Markers included in the selection: `|**text**|`
        if (to - from > size * 2) {
          const text = state.sliceDoc(from, to);
          const lead = text.match(/^\*{0,3}/)![0].length;
          const trail = text.match(/\*{0,3}$/)![0].length;
          if (lead + trail < text.length && hasStyle(lead, marker) && hasStyle(trail, marker)) {
            return {
              changes: [
                { from: from + lead - size, to: from + lead },
                { from: to - trail, to: to - trail + size },
              ],
              range: EditorSelection.range(from, to - size * 2),
            };
          }
        }

        // Not styled: wrap it, keeping the same text selected (or the cursor where it was)
        const shift = (pos: number) => (pos >= from ? (pos > to ? pos + size * 2 : pos + size) : pos);
        return {
          changes: [
            { from, insert: marker },
            { from: to, insert: marker },
          ],
          range:
            range.empty && from === to
              ? EditorSelection.cursor(from + size)
              : EditorSelection.range(shift(range.anchor), shift(range.head)),
        };
      }),
      { scrollIntoView: true, userEvent: "input.format" }
    );
    dispatch(tr);
    return true;
  };
}

export const toggleBold = toggleMarker("**");
export const toggleItalic = toggleMarker("*");

/** Mod is ⌘ on macOS and Ctrl elsewhere. */
export const markdownFormatKeymap: KeyBinding[] = [
  { key: "Mod-b", run: toggleBold, preventDefault: true },
  { key: "Mod-i", run: toggleItalic, preventDefault: true },
];
