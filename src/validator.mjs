import { parseLlmsTxt } from "./parser.mjs";

const RELATIVE_URL_RE = /^(\/|\.\/|\.\.\/)/;

/**
 * Validate an `llms.txt` document against llmstxt.org conventions.
 * @param {string} markdown
 * @param {{ maxBytes?: number, strict?: boolean, allowRelativeUrls?: boolean }} [options]
 */
export function validateLlmsTxt(markdown, options = {}) {
  const { maxBytes = 102400, strict = false, allowRelativeUrls = false } = options;
  const parsed = parseLlmsTxt(markdown);
  const errors = [];
  const warnings = [];

  if (!parsed.title) {
    errors.push({
      code: "E001_MISSING_H1",
      line: 1,
      message: "Missing required top-level H1 (# Project Name) heading.",
    });
  }
  if (parsed.h1Count > 1) {
    errors.push({
      code: "E002_MULTIPLE_H1",
      line: parsed.titleLine ?? 1,
      message: `Found ${parsed.h1Count} H1 headings; llmstxt.org recommends a single H1 title.`,
    });
  }

  if (!parsed.summary) {
    warnings.push({
      code: "W001_MISSING_SUMMARY",
      line: (parsed.titleLine ?? 1) + 1,
      message: "Missing blockquote summary (> Short description) after H1.",
    });
  }

  if (parsed.stats.byteLength > maxBytes) {
    warnings.push({
      code: "W006_OVERSIZED_DOCUMENT",
      line: 1,
      message: `Document size (${parsed.stats.byteLength} bytes) exceeds recommended limit (${maxBytes} bytes). Consider moving full prose to llms-full.txt.`,
    });
  }

  const seenUrls = new Map();
  let optionalSeenIndex = -1;

  parsed.sections.forEach((sec, idx) => {
    if (sec.isOptional) {
      optionalSeenIndex = idx;
    } else if (optionalSeenIndex !== -1) {
      warnings.push({
        code: "W007_OPTIONAL_NOT_LAST",
        line: sec.lineNumber,
        message: `Section "## ${sec.heading}" appears after "## Optional"; place Optional last so context-limited agents can drop it cleanly.`,
      });
    }

    if (sec.links.length === 0) {
      warnings.push({
        code: "W002_EMPTY_SECTION",
        line: sec.lineNumber,
        message: `Section "## ${sec.heading}" contains no Markdown links.`,
      });
    }

    for (const link of sec.links) {
      if (!link.description) {
        warnings.push({
          code: "W003_MISSING_LINK_DESCRIPTION",
          line: link.lineNumber,
          message: `Link "${link.title}" has no trailing ': description' summary.`,
        });
      }

      const isRelative = RELATIVE_URL_RE.test(link.url);
      if (isRelative) {
        if (!allowRelativeUrls) {
          warnings.push({
            code: "W005_RELATIVE_URL",
            line: link.lineNumber,
            message: `Link "${link.url}" is relative; absolute https:// URLs are preferred for external LLM fetchers.`,
          });
        }
      } else {
        let u = null;
        try {
          u = new URL(link.url);
        } catch {
          errors.push({
            code: "E003_INVALID_URL",
            line: link.lineNumber,
            message: `Invalid URL "${link.url}" in section "## ${sec.heading}".`,
          });
        }
        if (u && u.protocol === "http:") {
          warnings.push({
            code: "W004_NON_HTTPS_URL",
            line: link.lineNumber,
            message: `URL "${link.url}" uses plain HTTP instead of HTTPS.`,
          });
        } else if (u && u.protocol !== "https:") {
          errors.push({
            code: "E003_INVALID_URL",
            line: link.lineNumber,
            message: `Unsupported URL scheme "${u.protocol}" in "${link.url}".`,
          });
        }
      }

      const normKey = link.url.trim();
      if (seenUrls.has(normKey)) {
        errors.push({
          code: "E004_DUPLICATE_URL",
          line: link.lineNumber,
          message: `Duplicate URL "${normKey}" (first seen on line ${seenUrls.get(normKey)}).`,
        });
      } else {
        seenUrls.set(normKey, link.lineNumber);
      }
    }
  });

  if (parsed.stats.linkCount === 0) {
    errors.push({
      code: "E005_NO_LINKS",
      line: 1,
      message: "Document contains zero curated Markdown links.",
    });
  }

  const penalty = errors.length * 25 + warnings.length * 5;
  const score = Math.max(0, 100 - penalty);
  const valid = errors.length === 0 && (!strict || warnings.length === 0);

  return {
    valid,
    score,
    errors,
    warnings,
    stats: parsed.stats,
    parsed,
  };
}
