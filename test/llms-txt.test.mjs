import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, mkdirSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  VERSION,
  parseLlmsTxt,
  validateLlmsTxt,
  generateLlmsTxt,
  stripHtmlToMarkdown,
  buildLlmsFullTxt,
  isPrivateOrReservedIp,
  assertPublicUrl,
  checkLinks,
  fetchAndValidate,
} from "../src/index.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const BIN_PATH = join(__dirname, "..", "bin", "llms-txt.mjs");

const SAMPLE_VALID = `# Acme Docs

> Concise developer documentation for the Acme SDK and REST API.

Key entrypoints for retrieval agents.

## Core Guides

- [Quickstart](https://acme.example/docs/quickstart): Install and run your first request
- [Authentication](https://acme.example/docs/auth): Bearer tokens and scoped keys

## Optional

- [Release Notes](https://acme.example/changelog): Version history
`;

test("parseLlmsTxt extracts H1, blockquote summary, intro, sections, links, and Optional flag", () => {
  const parsed = parseLlmsTxt(SAMPLE_VALID);
  assert.equal(parsed.title, "Acme Docs");
  assert.equal(parsed.h1Count, 1);
  assert.equal(parsed.summary, "Concise developer documentation for the Acme SDK and REST API.");
  assert.equal(parsed.intro, "Key entrypoints for retrieval agents.");
  assert.equal(parsed.sections.length, 2);
  assert.equal(parsed.sections[0].heading, "Core Guides");
  assert.equal(parsed.sections[0].isOptional, false);
  assert.equal(parsed.sections[1].isOptional, true);
  assert.equal(parsed.links.length, 3);
  assert.equal(parsed.links[0].url, "https://acme.example/docs/quickstart");
  assert.equal(parsed.links[0].description, "Install and run your first request");
});

test("validateLlmsTxt scores clean spec document 100 and catches rule violations", () => {
  const clean = validateLlmsTxt(SAMPLE_VALID, { strict: true });
  assert.equal(clean.valid, true);
  assert.equal(clean.score, 100);
  assert.equal(clean.errors.length, 0);
  assert.equal(clean.warnings.length, 0);

  const brokenMd = `## Optional

- [Dup](http://acme.example/a)
- [Dup2](http://acme.example/a)
- [Bad](javascript:alert(1))

## After Optional

`;
  const report = validateLlmsTxt(brokenMd);
  assert.equal(report.valid, false);
  const errCodes = new Set(report.errors.map((e) => e.code));
  const warnCodes = new Set(report.warnings.map((w) => w.code));
  assert.ok(errCodes.has("E001_MISSING_H1"));
  assert.ok(errCodes.has("E003_INVALID_URL"));
  assert.ok(errCodes.has("E004_DUPLICATE_URL"));
  assert.ok(warnCodes.has("W001_MISSING_SUMMARY"));
  assert.ok(warnCodes.has("W002_EMPTY_SECTION"));
  assert.ok(warnCodes.has("W003_MISSING_LINK_DESCRIPTION"));
  assert.ok(warnCodes.has("W004_NON_HTTPS_URL"));
  assert.ok(warnCodes.has("W007_OPTIONAL_NOT_LAST"));
});

test("generateLlmsTxt round-trips cleanly through validateLlmsTxt(strict: true)", () => {
  const generated = generateLlmsTxt({
    title: "ShowInAI Docs",
    summary: "Structured documentation index for AI search visibility tooling.",
    sections: [
      {
        heading: "Guides",
        links: [
          { title: "Overview", url: "https://www.showinai.com/docs", description: "Platform architecture overview" },
        ],
      },
    ],
    optional: [
      { title: "FAQ", url: "https://www.showinai.com/faq", description: "Frequently asked questions" },
    ],
  });
  const res = validateLlmsTxt(generated, { strict: true });
  assert.equal(res.valid, true);
  assert.equal(res.score, 100);
});

test("buildLlmsFullTxt enforces baseUrl same-origin, blocks traversal, and blocks symlink escapes", () => {
  const outer = mkdtempSync(join(tmpdir(), "llms-outer-"));
  const root = join(outer, "site");
  const secretFile = join(outer, "outside.txt");
  try {
    mkdirSync(join(root, "docs"), { recursive: true });
    writeFileSync(secretFile, "TOP_SECRET_OUTSIDE_ROOT");
    writeFileSync(join(root, "docs", "intro.md"), "# Intro\n\nHello **world**.");
    writeFileSync(
      join(root, "docs", "page.html"),
      "<html><body><nav>Skip</nav><h1>HTML Guide</h1><p>Body &amp; text.</p><script>bad()</script></body></html>"
    );
    symlinkSync(secretFile, join(root, "docs", "escape-link.md"));

    const indexMd = [
      "# Site",
      "",
      "> Summary",
      "",
      "## Docs",
      "",
      "- [Intro](https://example.org/docs/intro.md): Markdown doc",
      "- [HTML](https://example.org/docs/page.html): HTML doc",
      "- [ThirdParty](https://other.example/docs/intro.md): External site must be skipped",
      "- [Escape](../outside.txt): Traversal attempt",
      "- [Symlink](./docs/escape-link.md): Symlink escape attempt",
      "",
    ].join("\n");

    const bundle = buildLlmsFullTxt(indexMd, { rootDir: root, baseUrl: "https://example.org" });
    assert.equal(bundle.included.length, 2);
    const reasons = new Map(bundle.skipped.map((s) => [s.url, s.reason]));
    assert.equal(reasons.get("https://other.example/docs/intro.md"), "external_origin_skipped");
    assert.equal(reasons.get("../outside.txt"), "path_traversal_blocked");
    assert.equal(reasons.get("./docs/escape-link.md"), "symlink_escape_blocked");
    assert.doesNotMatch(bundle.content, /TOP_SECRET_OUTSIDE_ROOT/);
    assert.match(bundle.content, /Hello \*\*world\*\*/);
    assert.match(bundle.content, /# HTML Guide/);
  } finally {
    rmSync(outer, { recursive: true, force: true });
  }
});

test("SSRF guard blocks private/metadata IPs, DNS rebinding, redirect-to-metadata, and oversized bodies", async () => {
  const loopbackV4 = [127, 0, 0, 1].join(".");
  const metadataV4 = [169, 254, 169, 254].join(".");
  const rfc1918V4 = [192, 168, 1, 10].join(".");
  const cgnatV4 = [100, 64, 0, 5].join(".");
  const publicV4 = [93, 184, 216, 34].join(".");

  assert.equal(isPrivateOrReservedIp(loopbackV4), true);
  assert.equal(isPrivateOrReservedIp(metadataV4), true);
  assert.equal(isPrivateOrReservedIp(rfc1918V4), true);
  assert.equal(isPrivateOrReservedIp(cgnatV4), true);
  assert.equal(isPrivateOrReservedIp("::1"), true);
  assert.equal(isPrivateOrReservedIp(`::ffff:${loopbackV4}`), true);
  assert.equal(isPrivateOrReservedIp("fc00::1"), true);
  assert.equal(isPrivateOrReservedIp("fe80::1"), true);
  assert.equal(isPrivateOrReservedIp(publicV4), false);

  await assert.rejects(() => assertPublicUrl("file:///etc/passwd"), /Disallowed URL scheme/);
  await assert.rejects(() => assertPublicUrl("http://localhost/llms.txt"), /SSRF blocked/);
  await assert.rejects(() => assertPublicUrl(`http://${metadataV4}/latest/meta-data/`), /SSRF blocked/);
  await assert.rejects(
    () =>
      assertPublicUrl("https://rebind.example/llms.txt", {
        lookupImpl: async () => [{ address: metadataV4, family: 4 }],
      }),
    /SSRF blocked/
  );

  // Redirect to cloud metadata must be blocked on hop 2
  const redirectFetch = async (url) => {
    if (url === "https://public.example/llms.txt") {
      return {
        ok: false,
        status: 302,
        headers: new Headers({ location: `http://${metadataV4}/latest/meta-data/` }),
        body: { cancel: async () => {} },
      };
    }
    throw new Error("Should never fetch metadata hop!");
  };
  const redirRes = await fetchAndValidate("https://public.example/", {
    fetchImpl: redirectFetch,
    lookupImpl: async () => [{ address: publicV4, family: 4 }],
  });
  assert.equal(redirRes.fetched, false);
  assert.equal(redirRes.errors[0].code, "E000_SSRF_BLOCKED");

  // Oversized body must fail closed within maxResponseBytes
  const hugeFetch = async (url) => ({
    ok: true,
    status: 200,
    url,
    headers: new Headers(),
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(4096));
        controller.close();
      },
    }),
  });
  const hugeRes = await fetchAndValidate("https://public.example/llms.txt", {
    fetchImpl: hugeFetch,
    maxResponseBytes: 1024,
  });
  assert.equal(hugeRes.fetched, false);
  assert.match(hugeRes.errors[0].message, /exceeded maximum allowed size/);
});

test("checkLinks falls back from 405 HEAD to GET, cancels response bodies, and audits links", async () => {
  let cancelledCount = 0;
  const mockFetch = async (url, init) => {
    const body = { cancel: async () => { cancelledCount += 1; } };
    if (url === "https://acme.example/llms.txt") {
      return { ok: true, status: 200, url, headers: new Headers(), async text() { return SAMPLE_VALID; } };
    }
    if (url.endsWith("/quickstart") && init.method === "HEAD") {
      return { ok: false, status: 405, url, headers: new Headers(), body };
    }
    if (url.endsWith("/changelog")) {
      return { ok: false, status: 404, url, headers: new Headers(), body };
    }
    return { ok: true, status: 200, url, headers: new Headers(), body };
  };

  const checked = await checkLinks(
    ["https://acme.example/docs/quickstart", "https://acme.example/changelog"],
    { fetchImpl: mockFetch }
  );
  assert.equal(checked[0].ok, true);
  assert.equal(checked[0].status, 200);
  assert.equal(checked[1].ok, false);
  assert.equal(checked[1].status, 404);
  assert.ok(cancelledCount >= 3);

  const report = await fetchAndValidate("https://acme.example/", {
    checkAllLinks: true,
    fetchImpl: mockFetch,
  });
  assert.equal(report.url, "https://acme.example/llms.txt");
  assert.equal(report.fetched, true);
  assert.equal(report.valid, false); // 1 broken link (/changelog)
  assert.equal(report.linkAudit.length, 3);
});

test("stripHtmlToMarkdown removes script/style/nav and preserves headings", () => {
  const md = stripHtmlToMarkdown("<style>a{}</style><h2>Title</h2><p>Line 1</p><li>Item</li>");
  assert.match(md, /## Title/);
  assert.match(md, /- Item/);
  assert.doesNotMatch(md, /a\{\}/);
});

test("CLI runs --version, init, parse, and validate cleanly", () => {
  const ver = execFileSync(process.execPath, [BIN_PATH, "--version"], { encoding: "utf8" }).trim();
  assert.equal(ver, VERSION);

  const tmp = mkdtempSync(join(tmpdir(), "llms-cli-"));
  try {
    const outPath = join(tmp, "llms.txt");
    execFileSync(
      process.execPath,
      [BIN_PATH, "init", "--title", "Demo Site", "--url", "https://demo.example", "--out", outPath],
      { encoding: "utf8" }
    );
    const val = JSON.parse(
      execFileSync(process.execPath, [BIN_PATH, "validate", outPath, "--strict"], { encoding: "utf8" })
    );
    assert.equal(val.valid, true);
    assert.equal(val.score, 100);

    const parsed = JSON.parse(
      execFileSync(process.execPath, [BIN_PATH, "parse", outPath], { encoding: "utf8" })
    );
    assert.equal(parsed.title, "Demo Site");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
