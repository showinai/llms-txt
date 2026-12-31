#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import {
  VERSION,
  parseLlmsTxt,
  validateLlmsTxt,
  generateLlmsTxt,
  buildLlmsFullTxt,
  fetchTextSafe,
  checkLinks,
  fetchAndValidate,
} from "../src/index.mjs";

const HELP = `llms-txt-validator v${VERSION} — Parser, spec linter, generator & dead-link auditor for llms.txt

Usage:
  llms-txt-validator parse <file-or-url> [--json]
  llms-txt-validator validate <file-or-url> [--check-links] [--strict] [--json]
  llms-txt-validator init --title <name> --url <https://site> [--summary <text>] [--out llms.txt]
  llms-txt-validator build-full <llms.txt> --root <dir> [--base-url <https://site>] [--include-optional] [--out llms-full.txt]

Options:
  -h, --help       Show this help text
  -v, --version    Print version
`;

function parseFlags(args) {
  const flags = {};
  const positionals = [];
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = args[i + 1];
      if (next === undefined || next.startsWith("-")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    } else if (token === "-h") {
      flags.help = true;
    } else if (token === "-v") {
      flags.version = true;
    } else {
      positionals.push(token);
    }
  }
  return { flags, positionals };
}

async function readSource(target) {
  if (/^https?:\/\//i.test(target)) {
    const res = await fetchTextSafe(target);
    if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${res.url}`);
    return res.text;
  }
  return target === "-" ? readFileSync(0, "utf8") : readFileSync(target, "utf8");
}

async function main() {
  const { flags, positionals } = parseFlags(process.argv.slice(2));
  if (flags.version) {
    console.log(VERSION);
    return;
  }
  const cmd = positionals[0];
  if (!cmd || flags.help) {
    console.log(HELP);
    return;
  }

  if (cmd === "parse") {
    const target = positionals[1];
    if (!target) {
      console.error("Error: parse requires a local file path, '-', or https:// URL.");
      process.exitCode = 2;
      return;
    }
    const md = await readSource(target);
    console.log(JSON.stringify(parseLlmsTxt(md), null, 2));
    return;
  }

  if (cmd === "validate") {
    const target = positionals[1];
    if (!target) {
      console.error("Error: validate requires a local file path, '-', or https:// URL.");
      process.exitCode = 2;
      return;
    }
    const strict = Boolean(flags.strict);
    const checkAll = Boolean(flags["check-links"]);
    if (/^https?:\/\//i.test(target)) {
      const report = await fetchAndValidate(target, { checkAllLinks: checkAll, strict });
      console.log(JSON.stringify(report, null, 2));
      if (!report.valid) process.exitCode = 1;
      return;
    }
    const md = await readSource(target);
    const report = validateLlmsTxt(md, { strict });
    let linkAudit = [];
    if (checkAll && report.parsed.links.length > 0) {
      linkAudit = await checkLinks(report.parsed.links);
    }
    const brokenCount = linkAudit.filter((r) => !r.ok).length;
    const output = {
      valid: report.valid && brokenCount === 0,
      score: Math.max(0, report.score - brokenCount * 10),
      errors: report.errors,
      warnings: report.warnings,
      stats: report.stats,
      ...(checkAll ? { linkAudit } : {}),
    };
    console.log(JSON.stringify(output, null, 2));
    if (!output.valid) process.exitCode = 1;
    return;
  }

  if (cmd === "init") {
    const title = String(flags.title ?? "My Project");
    const baseUrl = String(flags.url ?? "https://example.com").replace(/\/+$/, "");
    const summary = String(flags.summary ?? "Concise overview of project documentation for language models.");
    const content = generateLlmsTxt({
      title,
      summary,
      sections: [
        {
          heading: "Documentation",
          links: [
            { title: "Getting Started", url: `${baseUrl}/docs/getting-started`, description: "Quickstart guide and core concepts" },
            { title: "API Reference", url: `${baseUrl}/docs/api`, description: "Endpoints, schemas, and authentication" },
          ],
        },
      ],
      optional: [
        { title: "Changelog", url: `${baseUrl}/changelog`, description: "Release history and upgrade notes" },
      ],
    });
    if (typeof flags.out === "string") {
      writeFileSync(flags.out, content, "utf8");
      console.log(`Wrote ${flags.out} (${Buffer.byteLength(content, "utf8")} bytes)`);
    } else {
      process.stdout.write(content);
    }
    return;
  }

  if (cmd === "build-full") {
    const target = positionals[1];
    const rootDir = flags.root;
    if (!target || typeof rootDir !== "string") {
      console.error("Error: build-full requires <llms.txt> and --root <dir>.");
      process.exitCode = 2;
      return;
    }
    const md = readFileSync(target, "utf8");
    const bundle = buildLlmsFullTxt(md, {
      rootDir,
      baseUrl: typeof flags["base-url"] === "string" ? flags["base-url"] : null,
      includeOptional: Boolean(flags["include-optional"]),
    });
    if (typeof flags.out === "string") {
      writeFileSync(flags.out, bundle.content, "utf8");
      console.log(
        JSON.stringify({ out: flags.out, included: bundle.included.length, skipped: bundle.skipped }, null, 2)
      );
    } else {
      process.stdout.write(bundle.content);
    }
    return;
  }

  console.error(`Unknown command: ${cmd}\nRun 'llms-txt-validator --help' for usage.`);
  process.exitCode = 2;
}

main().catch((err) => {
  console.error(err?.message ?? String(err));
  process.exitCode = 1;
});
