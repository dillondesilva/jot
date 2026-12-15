import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  countJotWords,
  extractReferencedDiagrams,
  extractReferencedImages,
} from "../shared/wordCount.js";
import { extractJotLinks } from "../shared/links.js";
import type {
  DiagramSummary,
  JotDocument,
  JotSummary,
  SaveDiagramPayload,
  SaveJotPayload,
} from "../shared/types.js";
import type { ProjectPaths } from "./project.js";
import { writeFileAtomic } from "./safeWrite.js";

const SLUG_REGEX = /^[a-z0-9][a-z0-9-_]{0,79}$/;
const SAFE_FILENAME_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/;
const ALLOWED_IMAGE_MIME: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/svg+xml": ".svg",
};

export function slugifyTitle(input: string): string {
  const base = input
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

  if (base.length > 0) {
    return base;
  }
  const stamp = new Date().toISOString().slice(0, 10);
  const rand = crypto.randomBytes(2).toString("hex");
  return `jot-${stamp}-${rand}`;
}

export function assertValidSlug(slug: string): string {
  if (!SLUG_REGEX.test(slug)) {
    throw new Error(`Invalid slug "${slug}". Use lowercase letters, numbers, hyphens, or underscores.`);
  }
  return slug;
}

export function resolveSafeChild(baseDir: string, fileName: string): string {
  if (!SAFE_FILENAME_REGEX.test(fileName) || fileName.includes("..")) {
    throw new Error(`Invalid filename "${fileName}".`);
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, fileName);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error("Path traversal detected.");
  }
  return resolvedTarget;
}

interface ParsedMarkdown {
  title: string;
  createdAt: string;
  updatedAt: string;
  body: string;
  /** OpenSpec change names from the `plans:` frontmatter key. */
  plans: string[];
  /** Frontmatter lines jot doesn't manage, preserved verbatim on save. */
  extraFrontmatter: string[];
}

const MANAGED_KEYS = new Set(["title", "created", "updated", "words", "plans"]);
const PLAN_NAME_REGEX = /^[a-z0-9][a-z0-9-_]{0,79}$/;

/**
 * Splits frontmatter into jot-managed keys, the `plans` list (inline
 * `[a, b]` or a `- item` block), and everything else (kept verbatim).
 */
function splitFrontmatter(header: string): {
  meta: Record<string, string>;
  plans: string[];
  extra: string[];
} {
  const meta: Record<string, string> = {};
  const plans: string[] = [];
  const extra: string[] = [];
  let currentKey: string | null = null;

  for (const line of header.split(/\r?\n/)) {
    const isContinuation = /^\s+\S/.test(line) || /^\s*-\s/.test(line);
    if (isContinuation && currentKey) {
      if (currentKey === "plans") {
        const item = line.replace(/^\s*-\s*/, "").trim().replace(/^["']|["']$/g, "");
        if (PLAN_NAME_REGEX.test(item)) plans.push(item);
      } else if (!MANAGED_KEYS.has(currentKey)) {
        extra.push(line);
      }
      continue;
    }

    const idx = line.indexOf(":");
    if (idx === -1) {
      if (line.trim()) extra.push(line);
      currentKey = null;
      continue;
    }
    const key = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();
    currentKey = key;

    if (key === "plans") {
      const inline = value.replace(/^\[|\]$/g, "");
      for (const raw of inline.split(",")) {
        const item = raw.trim().replace(/^["']|["']$/g, "");
        if (PLAN_NAME_REGEX.test(item)) plans.push(item);
      }
      continue;
    }
    if (!MANAGED_KEYS.has(key)) {
      extra.push(line);
      continue;
    }
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1).replace(/\\"/g, '"');
    }
    meta[key] = value;
  }

  return { meta, plans: [...new Set(plans)], extra };
}

function parseFrontmatter(raw: string, fallbackSlug: string, mtimeIso: string): ParsedMarkdown {
  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!fmMatch) {
    const firstHeading = raw.match(/^#\s+(.+)$/m)?.[1]?.trim();
    return {
      title: firstHeading || fallbackSlug.replace(/-/g, " "),
      createdAt: mtimeIso,
      updatedAt: mtimeIso,
      body: raw.trimEnd(),
      plans: [],
      extraFrontmatter: [],
    };
  }

  const header = fmMatch[1];
  const body = fmMatch[2].replace(/^\r?\n/, "");
  const { meta, plans, extra } = splitFrontmatter(header);

  return {
    title: meta.title || fallbackSlug.replace(/-/g, " "),
    createdAt: meta.created || mtimeIso,
    updatedAt: meta.updated || mtimeIso,
    body,
    plans,
    extraFrontmatter: extra,
  };
}

function serializeJotMarkdown(doc: {
  title: string;
  createdAt: string;
  updatedAt: string;
  wordCount: number;
  body: string;
  plans?: string[];
  extraFrontmatter?: string[];
}): string {
  const safeTitle = doc.title.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const lines = [
    "---",
    `title: "${safeTitle}"`,
    `created: ${doc.createdAt}`,
    `updated: ${doc.updatedAt}`,
    `words: ${doc.wordCount}`,
    ...(doc.plans && doc.plans.length > 0 ? [`plans: [${doc.plans.join(", ")}]`] : []),
    ...(doc.extraFrontmatter ?? []),
    "---",
    "",
    doc.body.trimEnd(),
    "",
  ];
  return lines.join("\n");
}

function makeExcerpt(body: string): string {
  const plain = body
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "[media]")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[#*_`>~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > 140 ? `${plain.slice(0, 137)}...` : plain;
}

export class JotStorage {
  constructor(private readonly paths: ProjectPaths) {}

  listJots(): JotSummary[] {
    if (!fs.existsSync(this.paths.jotsDir)) {
      return [];
    }
    const entries = fs.readdirSync(this.paths.jotsDir, { withFileTypes: true });
    const jots: JotSummary[] = [];

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".md") || entry.name.startsWith(".")) {
        continue;
      }
      const slug = entry.name.slice(0, -3);
      if (!SLUG_REGEX.test(slug)) {
        continue;
      }
      const doc = this.readJot(slug);
      if (doc) {
        const { body: _body, ...summary } = doc;
        jots.push(summary);
      }
    }

    return jots.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  readJot(slug: string): JotDocument | null {
    const validSlug = assertValidSlug(slug);
    const filePath = resolveSafeChild(this.paths.jotsDir, `${validSlug}.md`);
    if (!fs.existsSync(filePath)) {
      return null;
    }
    const stat = fs.statSync(filePath);
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = parseFrontmatter(raw, validSlug, stat.mtime.toISOString());
    const wordCount = countJotWords(parsed.body);

    return {
      slug: validSlug,
      title: parsed.title,
      excerpt: makeExcerpt(parsed.body),
      wordCount,
      createdAt: parsed.createdAt,
      updatedAt: parsed.updatedAt,
      diagrams: extractReferencedDiagrams(parsed.body),
      images: extractReferencedImages(parsed.body),
      plans: parsed.plans,
      links: extractJotLinks(parsed.body),
      body: parsed.body,
    };
  }

  /** Frontmatter `plans` + unmanaged lines for a jot, used to preserve them across saves. */
  private readFrontmatterExtras(slug: string): { plans: string[]; extra: string[] } {
    const filePath = resolveSafeChild(this.paths.jotsDir, `${slug}.md`);
    if (!fs.existsSync(filePath)) return { plans: [], extra: [] };
    const parsed = parseFrontmatter(fs.readFileSync(filePath, "utf8"), slug, new Date().toISOString());
    return { plans: parsed.plans, extra: parsed.extraFrontmatter };
  }

  /** Adds an OpenSpec change to a jot's `plans:` frontmatter without touching the body. */
  linkPlan(slug: string, planName: string): void {
    const validSlug = assertValidSlug(slug);
    if (!PLAN_NAME_REGEX.test(planName)) {
      throw new Error(`Invalid plan name "${planName}".`);
    }
    const doc = this.readJot(validSlug);
    if (!doc || doc.plans.includes(planName)) return;
    const { extra } = this.readFrontmatterExtras(validSlug);
    const filePath = resolveSafeChild(this.paths.jotsDir, `${validSlug}.md`);
    writeFileAtomic(
      filePath,
      serializeJotMarkdown({
        title: doc.title,
        createdAt: doc.createdAt,
        updatedAt: doc.updatedAt,
        wordCount: doc.wordCount,
        body: doc.body,
        plans: [...doc.plans, planName],
        extraFrontmatter: extra,
      }),
      "utf8"
    );
  }

  saveJot(payload: SaveJotPayload): JotDocument {
    const title = payload.title.trim() || "Untitled jot";
    const body = payload.body ?? "";
    const wordCount = countJotWords(body);

    fs.mkdirSync(this.paths.jotsDir, { recursive: true });

    let slug: string;
    if (payload.slug && payload.slug.trim()) {
      slug = assertValidSlug(payload.slug.trim());
    } else {
      const baseSlug = slugifyTitle(title);
      slug = baseSlug;
      let suffix = 2;
      while (fs.existsSync(path.join(this.paths.jotsDir, `${slug}.md`))) {
        slug = `${baseSlug}-${suffix}`;
        suffix += 1;
      }
    }

    const existing = this.readJot(slug);
    const extras = existing ? this.readFrontmatterExtras(slug) : { plans: [], extra: [] };
    const now = new Date().toISOString();
    const createdAt = existing?.createdAt ?? now;
    const filePath = resolveSafeChild(this.paths.jotsDir, `${slug}.md`);

    const content = serializeJotMarkdown({
      title,
      createdAt,
      updatedAt: now,
      wordCount,
      body,
      plans: extras.plans,
      extraFrontmatter: extras.extra,
    });
    writeFileAtomic(filePath, content, "utf8");

    return {
      slug,
      title,
      excerpt: makeExcerpt(body),
      wordCount,
      createdAt,
      updatedAt: now,
      diagrams: extractReferencedDiagrams(body),
      images: extractReferencedImages(body),
      plans: extras.plans,
      links: extractJotLinks(body),
      body,
    };
  }

  deleteJot(slug: string): boolean {
    const validSlug = assertValidSlug(slug);
    const filePath = resolveSafeChild(this.paths.jotsDir, `${validSlug}.md`);
    if (!fs.existsSync(filePath)) {
      return false;
    }
    // Deleted jots go to jots/.trash/ rather than disappearing, so they can be recovered
    const trashDir = path.join(this.paths.jotsDir, ".trash");
    fs.mkdirSync(trashDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    fs.renameSync(filePath, path.join(trashDir, `${validSlug}--${stamp}.md`));
    return true;
  }

  listDiagrams(): DiagramSummary[] {
    if (!fs.existsSync(this.paths.diagramsDir)) {
      return [];
    }
    const entries = fs.readdirSync(this.paths.diagramsDir, { withFileTypes: true });
    const items: DiagramSummary[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".excalidraw")) {
        continue;
      }
      const name = entry.name.slice(0, -".excalidraw".length);
      if (!SLUG_REGEX.test(name)) {
        continue;
      }
      const fullPath = path.join(this.paths.diagramsDir, entry.name);
      const svgPath = path.join(this.paths.diagramsDir, `${name}.svg`);
      items.push({
        name,
        hasSvg: fs.existsSync(svgPath),
        updatedAt: fs.statSync(fullPath).mtime.toISOString(),
      });
    }
    return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  readDiagram(name: string): { name: string; sceneJson: string; hasSvg: boolean } | null {
    const validName = assertValidSlug(name);
    const jsonPath = resolveSafeChild(this.paths.diagramsDir, `${validName}.excalidraw`);
    if (!fs.existsSync(jsonPath)) {
      return null;
    }
    const svgPath = resolveSafeChild(this.paths.diagramsDir, `${validName}.svg`);
    return {
      name: validName,
      sceneJson: fs.readFileSync(jsonPath, "utf8"),
      hasSvg: fs.existsSync(svgPath),
    };
  }

  saveDiagram(payload: SaveDiagramPayload): {
    name: string;
    markdownEmbed: string;
    excalidrawPath: string;
    svgPath: string;
  } {
    // Validate JSON structure before writing
    const parsed = JSON.parse(payload.sceneJson) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.elements)) {
      throw new Error("Invalid Excalidraw scene payload.");
    }

    fs.mkdirSync(this.paths.diagramsDir, { recursive: true });

    let name: string;
    if (payload.name && payload.name.trim()) {
      name = assertValidSlug(slugifyTitle(payload.name.trim()));
    } else {
      const rand = crypto.randomBytes(3).toString("hex");
      name = `diagram-${rand}`;
    }

    // A new diagram never overwrites an existing one with the same name
    if (payload.create) {
      const base = name;
      for (let i = 2; fs.existsSync(resolveSafeChild(this.paths.diagramsDir, `${name}.excalidraw`)); i++) {
        name = `${base}-${i}`;
      }
    }

    const jsonFile = resolveSafeChild(this.paths.diagramsDir, `${name}.excalidraw`);
    const svgFile = resolveSafeChild(this.paths.diagramsDir, `${name}.svg`);

    writeFileAtomic(jsonFile, payload.sceneJson, "utf8");
    if (payload.svg && payload.svg.trim().startsWith("<svg")) {
      writeFileAtomic(svgFile, payload.svg, "utf8");
    }

    return {
      name,
      markdownEmbed: `![${name}](./diagrams/${name}.svg)`,
      excalidrawPath: `./diagrams/${name}.excalidraw`,
      svgPath: `./diagrams/${name}.svg`,
    };
  }

  saveImage(dataUrl: string, originalName?: string): {
    fileName: string;
    markdownEmbed: string;
  } {
    const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/);
    if (!match) {
      throw new Error("Unsupported image format. Provide a valid PNG, JPEG, WebP, GIF, or SVG image.");
    }
    const mime = match[1].toLowerCase();
    const ext = ALLOWED_IMAGE_MIME[mime];
    if (!ext) {
      throw new Error(`Unsupported image MIME type "${mime}".`);
    }

    const buffer = Buffer.from(match[2], "base64");
    const maxBytes = 10 * 1024 * 1024;
    if (buffer.length === 0 || buffer.length > maxBytes) {
      throw new Error("Image must be non-empty and under 10 MB.");
    }

    fs.mkdirSync(this.paths.assetsDir, { recursive: true });

    const stemBase = originalName
      ? slugifyTitle(path.basename(originalName, path.extname(originalName))).slice(0, 32)
      : "image";
    const rand = crypto.randomBytes(3).toString("hex");
    const fileName = `${stemBase}-${rand}${ext}`;
    const targetPath = resolveSafeChild(this.paths.assetsDir, fileName);

    writeFileAtomic(targetPath, buffer);

    return {
      fileName,
      markdownEmbed: `![${stemBase}](./assets/${fileName})`,
    };
  }
}
