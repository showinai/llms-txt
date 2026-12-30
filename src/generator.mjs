import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { parseLlmsTxt } from "./parser.mjs";

export const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024; // 2 MiB per inlined doc

function isInsideRoot(rootDir, candidatePath) {
  const rel = relative(rootDir, candidatePath);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * Generate a spec-compliant `llms.txt` Markdown document from a structured manifest.
 * @param {{
 *   title: string,
 *   summary?: string,
 *   intro?: string,
 *   sections?: Array<{ heading: string, links: Array<{ title: string, url: string, description?: string }> }>,
 *   optional?: Array<{ title: string, url: string, description?: string }>
 * }} spec
 */
export function generateLlmsTxt(spec) {
  if (!spec || typeof spec.title !== "string" || !spec.title.trim()) {
    throw new Error("generateLlmsTxt requires a non-empty string 'title'.");
  }
  const out = [`# ${spec.title.trim()}`, ""];
  if (spec.summary && spec.summary.trim()) {
    out.push(`> ${spec.summary.trim()}`, "");
  }
  if (spec.intro && spec.intro.trim()) {
    out.push(spec.intro.trim(), "");
  }
  const sections = Array.isArray(spec.sections) ? spec.sections : [];
  for (const sec of sections) {
    if (!sec || !sec.heading) continue;
    out.push(`## ${sec.heading.trim()}`, "");
    for (const lk of sec.links ?? []) {
      const desc = lk.description && lk.description.trim() ? `: ${lk.description.trim()}` : "";
      out.push(`- [${lk.title.trim()}](${lk.url.trim()})${desc}`);
    }
    out.push("");
  }
  if (Array.isArray(spec.optional) && spec.optional.length > 0) {
    out.push("## Optional", "");
    for (const lk of spec.optional) {
      const desc = lk.description && lk.description.trim() ? `: ${lk.description.trim()}` : "";
      out.push(`- [${lk.title.trim()}](${lk.url.trim()})${desc}`);
    }
    out.push("");
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

/**
 * Lightweight zero-dependency HTML-to-plain-Markdown converter for building `llms-full.txt`.
 * @param {string} html
 */
export function stripHtmlToMarkdown(html) {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<nav[\s\S]*?<\/nav>/gi, "")
    .replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, "\n# $1\n")
    .replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, "\n## $1\n")
    .replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, "\n### $1\n")
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, "- $1\n")
    .replace(/<\/(p|div|section|article|br)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Compile an `llms-full.txt` bundle by inlining local Markdown/HTML files referenced by `llms.txt`.
 * Enforces cross-platform `path.relative` + `realpathSync` symlink containment and same-origin
 * filtering for absolute `http(s)://` URLs via `options.baseUrl`.
 *
 * @param {string} llmsTxtMarkdown
 * @param {{
 *   rootDir: string,
 *   baseUrl?: string | null,
 *   includeOptional?: boolean,
 *   maxFileBytes?: number,
 *   readFileImpl?: ((p: string) => string) | null
 * }} options
 */
export function buildLlmsFullTxt(llmsTxtMarkdown, options) {
  const {
    rootDir,
    baseUrl = null,
    includeOptional = false,
    maxFileBytes = DEFAULT_MAX_FILE_BYTES,
    readFileImpl = null,
  } = options ?? {};
  if (!rootDir) throw new Error("buildLlmsFullTxt requires options.rootDir");

  let allowedOrigin = null;
  if (baseUrl) {
    const bu = new URL(baseUrl);
    if (bu.protocol !== "http:" && bu.protocol !== "https:") {
      throw new Error(`Invalid baseUrl protocol "${bu.protocol}"`);
    }
    allowedOrigin = bu.origin;
  }

  const parsed = parseLlmsTxt(llmsTxtMarkdown);
  const parts = [];
  if (parsed.title) parts.push(`# ${parsed.title}`);
  if (parsed.summary) parts.push(`> ${parsed.summary}`);
  if (parsed.intro) parts.push(parsed.intro);

  const resolvedRoot = resolve(rootDir);
  const useRealFs = typeof readFileImpl !== "function";
  const realRoot = useRealFs ? realpathSync(resolvedRoot) : resolvedRoot;
  const reader = useRealFs ? (p) => readFileSync(p, "utf8") : readFileImpl;

  const included = [];
  const skipped = [];

  for (const sec of parsed.sections) {
    if (sec.isOptional && !includeOptional) continue;
    for (const lk of sec.links) {
      let relPath = lk.url;
      if (/^https?:\/\//i.test(relPath)) {
        let parsedUrl;
        try {
          parsedUrl = new URL(relPath);
        } catch {
          skipped.push({ url: lk.url, reason: "invalid_url" });
          continue;
        }
        if (!allowedOrigin || parsedUrl.origin !== allowedOrigin) {
          skipped.push({ url: lk.url, reason: "external_origin_skipped" });
          continue;
        }
        relPath = decodeURIComponent(parsedUrl.pathname).replace(/^\/+/, "");
      } else if (/^[a-z][a-z0-9+.-]*:/i.test(relPath)) {
        skipped.push({ url: lk.url, reason: "unsupported_scheme" });
        continue;
      } else {
        relPath = relPath.replace(/^(\.\/|\/)+/, "");
      }

      if (!relPath) {
        skipped.push({ url: lk.url, reason: "empty_path" });
        continue;
      }

      const absPath = resolve(resolvedRoot, relPath);
      if (!isInsideRoot(resolvedRoot, absPath)) {
        skipped.push({ url: lk.url, reason: "path_traversal_blocked" });
        continue;
      }

      let targetPath = absPath;
      if (useRealFs) {
        let realCandidate;
        try {
          realCandidate = realpathSync(absPath);
        } catch {
          skipped.push({ url: lk.url, reason: "file_not_found" });
          continue;
        }
        if (!isInsideRoot(realRoot, realCandidate)) {
          skipped.push({ url: lk.url, reason: "symlink_escape_blocked" });
          continue;
        }
        const st = statSync(realCandidate);
        if (!st.isFile()) {
          skipped.push({ url: lk.url, reason: "not_a_file" });
          continue;
        }
        if (st.size > maxFileBytes) {
          skipped.push({ url: lk.url, reason: "file_too_large" });
          continue;
        }
        targetPath = realCandidate;
      }

      try {
        let body = reader(targetPath);
        if (Buffer.byteLength(body, "utf8") > maxFileBytes) {
          skipped.push({ url: lk.url, reason: "file_too_large" });
          continue;
        }
        if (/\.html?$/i.test(targetPath)) body = stripHtmlToMarkdown(body);
        parts.push(`---\n## ${lk.title}\nSource: ${lk.url}\n\n${body.trim()}`);
        included.push({ title: lk.title, url: lk.url, path: targetPath });
      } catch {
        skipped.push({ url: lk.url, reason: "file_not_found" });
      }
    }
  }

  return {
    content: parts.join("\n\n").trimEnd() + "\n",
    included,
    skipped,
  };
}
