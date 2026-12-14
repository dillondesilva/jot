/**
 * Obsidian-style links between jots: `[[slug]]` or `[[slug|label]]`.
 * Only jots can be linked; a target that isn't a jot (a plan, a typo) stays unresolved.
 */

const LINK_REGEX = /\[\[([^[\]\n|#]+?)(?:\|([^[\]\n]+))?\]\]/g;
/** Fenced code blocks and inline code, where `[[...]]` is literal text. */
const CODE_REGEX = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g;

export interface LinkableJot {
  slug: string;
  title: string;
}

/** Run `fn` over the parts of `markdown` that are not code, keeping code as-is. */
function mapOutsideCode(markdown: string, fn: (text: string) => string): string {
  return markdown
    .split(CODE_REGEX)
    .map((part, i) => (i % 2 === 1 ? part : fn(part)))
    .join("");
}

/** Link targets as written, in order, without duplicates. */
export function extractJotLinks(markdown: string): string[] {
  const targets: string[] = [];
  mapOutsideCode(markdown, (text) => {
    for (const m of text.matchAll(LINK_REGEX)) {
      const target = m[1].trim();
      if (target && !targets.includes(target)) targets.push(target);
    }
    return text;
  });
  return targets;
}

export function slugifyLinkTarget(target: string): string {
  return target
    .trim()
    .toLowerCase()
    .replace(/\.md$/, "")
    .replace(/^jots\//, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Match a target to a jot by slug, then by title (case-insensitive). */
export function resolveJotLink<T extends LinkableJot>(target: string, jots: T[]): T | null {
  const slug = slugifyLinkTarget(target);
  const lowered = target.trim().toLowerCase();
  return jots.find((j) => j.slug === slug) ?? jots.find((j) => j.title.trim().toLowerCase() === lowered) ?? null;
}

/**
 * Rewrite `[[target|label]]` as markdown links the renderer understands:
 * `[label](jot:slug)` when it resolves, `[label](jot-missing:target)` when it doesn't.
 */
export function linkifyJotLinks(markdown: string, jots: LinkableJot[]): string {
  return mapOutsideCode(markdown, (text) =>
    text.replace(LINK_REGEX, (_whole, rawTarget: string, rawLabel?: string) => {
      const target = rawTarget.trim();
      const jot = resolveJotLink(target, jots);
      const label = (rawLabel?.trim() || jot?.title || target).replace(/[[\]]/g, "");
      return jot ? `[${label}](jot:${jot.slug})` : `[${label}](jot-missing:${encodeURIComponent(target)})`;
    })
  );
}
