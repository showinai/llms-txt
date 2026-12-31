# llms-txt-validator

Zero-dependency JavaScript/TypeScript parser, specification linter, generator, `llms-full.txt` compiler, and dead-link auditor for [`llms.txt`](https://llmstxt.org/) — maintained by **ShowInAI Research** ([llms-txt-validator web tool](https://www.showinai.com/tools/llms-txt-validator/)).

## Features

- **Spec Parser (`parseLlmsTxt`)**: Parses H1 title, blockquote summary, intro prose, `##` sections, `## Optional` detection, Markdown links (`- [Title](url): description`), and byte/token stats.
- **Specification Linter (`validateLlmsTxt`)**: Checks `llms.txt` rules (`E001`–`E005` errors, `W001`–`W007` warnings) including duplicate URLs, invalid/non-HTTPS URLs, missing summaries, empty sections, size limits, and `## Optional` placement, returning a deterministic `0–100` score.
- **Generator & `llms-full.txt` Compiler (`generateLlmsTxt`, `buildLlmsFullTxt`)**: Emits clean spec-compliant `llms.txt` and compiles local Markdown/HTML docs into `llms-full.txt` with cross-platform path-traversal, symlink-escape, and same-origin `baseUrl` protection.
- **SSRF-Guarded Dead-Link Auditor (`checkLinks`, `fetchAndValidate`, `fetchTextSafe`)**: Zero-dependency `fetch` auditor with DNS public-IP SSRF protection, hop-by-hop redirect validation, `AbortController` timeouts, bounded streaming reads (`2 MiB` default), and HEAD→GET fallback on `405`/`501`.

## Installation

```bash
npm install llms-txt-validator
# or run CLI directly
npx llms-txt-validator --help
```

## Quick Start (ESM / TypeScript)

```js
import { parseLlmsTxt, validateLlmsTxt, generateLlmsTxt, fetchAndValidate } from "llms-txt-validator";

const markdown = generateLlmsTxt({
  title: "Acme Docs",
  summary: "Developer reference for the Acme API.",
  sections: [
    {
      heading: "Core Guides",
      links: [
        { title: "Quickstart", url: "https://acme.example/docs/quickstart", description: "Start in 5 minutes" },
      ],
    },
  ],
});

const report = validateLlmsTxt(markdown, { strict: true });
console.log(report.valid, report.score); // true 100

// Live audit of a remote site's /llms.txt and linked URLs
const live = await fetchAndValidate("https://www.showinai.com/", { checkAllLinks: true });
```

## CLI Usage

```bash
# Scaffold a spec-compliant llms.txt
npx llms-txt-validator init --title "My Docs" --url "https://example.com" --out llms.txt

# Validate local file or live domain (strict mode fails on warnings)
npx llms-txt-validator validate ./llms.txt --strict
npx llms-txt-validator validate https://www.showinai.com/ --check-links

# Parse into structured JSON AST
npx llms-txt-validator parse ./llms.txt

# Build llms-full.txt from local Markdown/HTML documentation
npx llms-txt-validator build-full ./llms.txt --root ./public --base-url https://example.com --out llms-full.txt
```

## Author & License

Maintained by Lucas Vance (`research@showinai.com`), ShowInAI Research ([https://www.showinai.com/tools/llms-txt-validator/](https://www.showinai.com/tools/llms-txt-validator/)).  
Licensed under the [MIT License](./LICENSE).
