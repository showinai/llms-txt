const H1_RE = /^#\s+(.+?)\s*$/;
const H2_RE = /^##\s+(.+?)\s*$/;
const LINK_ITEM_RE = /^\s*[-*]\s+\[([^\]]+)\]\(([^)\s]*(?:\([^)\s]*\)[^)\s]*)*)\)(?:\s*:\s*(.*))?\s*$/;

/**
 * Parse an `llms.txt` Markdown document according to the llmstxt.org specification.
 * @param {string} markdown
 */
export function parseLlmsTxt(markdown) {
  if (typeof markdown !== "string") {
    throw new TypeError("markdown input must be a string");
  }
  const normalized = markdown.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");

  let title = null;
  let titleLine = null;
  let h1Count = 0;
  const summaryLines = [];
  const introLines = [];
  const sections = [];
  let currentSection = null;
  let inSummary = false;
  let summaryClosed = false;
  let inFence = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNumber = i + 1;
    const trimmed = line.trim();

    if (trimmed.startsWith("```")) {
      inFence = !inFence;
      if (currentSection) currentSection.notes.push(line);
      else if (title !== null) introLines.push(line);
      continue;
    }
    if (inFence) {
      if (currentSection) currentSection.notes.push(line);
      else if (title !== null) introLines.push(line);
      continue;
    }

    const h1Match = H1_RE.exec(line);
    if (h1Match) {
      h1Count += 1;
      if (title === null) {
        title = h1Match[1].trim();
        titleLine = lineNumber;
      }
      continue;
    }

    const h2Match = H2_RE.exec(line);
    if (h2Match) {
      inSummary = false;
      summaryClosed = true;
      const heading = h2Match[1].trim();
      currentSection = {
        heading,
        isOptional: heading.toLowerCase() === "optional",
        lineNumber,
        notes: [],
        links: [],
      };
      sections.push(currentSection);
      continue;
    }

    if (currentSection === null) {
      if (title !== null && !summaryClosed) {
        if (trimmed.startsWith(">")) {
          inSummary = true;
          summaryLines.push(trimmed.replace(/^>\s?/, ""));
          continue;
        }
        if (inSummary && trimmed === "") {
          inSummary = false;
          summaryClosed = true;
          continue;
        }
        if (trimmed !== "") {
          summaryClosed = true;
        }
      }
      if (title !== null && trimmed !== "") {
        introLines.push(trimmed);
      }
      continue;
    }

    const linkMatch = LINK_ITEM_RE.exec(line);
    if (linkMatch) {
      currentSection.links.push({
        title: linkMatch[1].trim(),
        url: linkMatch[2].trim(),
        description: (linkMatch[3] ?? "").trim(),
        lineNumber,
      });
    } else if (trimmed !== "") {
      currentSection.notes.push(trimmed);
    }
  }

  const allLinks = sections.flatMap((s) =>
    s.links.map((l) => ({ ...l, section: s.heading, isOptional: s.isOptional }))
  );
  const byteLength = Buffer.byteLength(normalized, "utf8");
  const estimatedTokens = Math.ceil(normalized.length / 4);

  return {
    title,
    titleLine,
    h1Count,
    summary: summaryLines.length > 0 ? summaryLines.join(" ").trim() : null,
    intro: introLines.join("\n").trim(),
    sections,
    links: allLinks,
    stats: {
      byteLength,
      lineCount: lines.length,
      sectionCount: sections.length,
      linkCount: allLinks.length,
      estimatedTokens,
    },
  };
}
