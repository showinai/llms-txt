export const VERSION: string;
export const DEFAULT_MAX_FILE_BYTES: number;
export const DEFAULT_MAX_RESPONSE_BYTES: number;
export const DEFAULT_MAX_REDIRECTS: number;

export interface LlmsTxtLink {
  title: string;
  url: string;
  description: string;
  lineNumber: number;
  section?: string;
  isOptional?: boolean;
}

export interface LlmsTxtSection {
  heading: string;
  isOptional: boolean;
  lineNumber: number;
  notes: string[];
  links: LlmsTxtLink[];
}

export interface LlmsTxtStats {
  byteLength: number;
  lineCount: number;
  sectionCount: number;
  linkCount: number;
  estimatedTokens: number;
}

export interface ParsedLlmsTxt {
  title: string | null;
  titleLine: number | null;
  h1Count: number;
  summary: string | null;
  intro: string;
  sections: LlmsTxtSection[];
  links: LlmsTxtLink[];
  stats: LlmsTxtStats;
}

export interface LintIssue {
  code: string;
  line: number;
  message: string;
}

export interface ValidationReport {
  valid: boolean;
  score: number;
  errors: LintIssue[];
  warnings: LintIssue[];
  stats: LlmsTxtStats;
  parsed: ParsedLlmsTxt;
}

export interface LinkCheckResult {
  url: string;
  ok: boolean;
  status: number | null;
  finalUrl: string | null;
  error: string | null;
}

export type DnsLookupFn = (
  hostname: string,
  options: { all: true }
) => Promise<Array<{ address: string; family?: number } | string>>;

export function isPrivateOrReservedIp(ip: string): boolean;
export function assertPublicUrl(
  rawUrl: string,
  options?: { allowPrivateHosts?: boolean; lookupImpl?: DnsLookupFn | null; skipDns?: boolean }
): Promise<URL>;

export function fetchTextSafe(
  targetUrl: string,
  options?: {
    timeoutMs?: number;
    maxResponseBytes?: number;
    maxRedirects?: number;
    allowPrivateHosts?: boolean;
    fetchImpl?: typeof fetch;
    lookupImpl?: DnsLookupFn | null;
    userAgent?: string;
  }
): Promise<{ ok: boolean; status: number; url: string; text: string | null }>;

export function parseLlmsTxt(markdown: string): ParsedLlmsTxt;
export function validateLlmsTxt(
  markdown: string,
  options?: { maxBytes?: number; strict?: boolean; allowRelativeUrls?: boolean }
): ValidationReport;

export function generateLlmsTxt(spec: {
  title: string;
  summary?: string;
  intro?: string;
  sections?: Array<{
    heading: string;
    links: Array<{ title: string; url: string; description?: string }>;
  }>;
  optional?: Array<{ title: string; url: string; description?: string }>;
}): string;

export function stripHtmlToMarkdown(html: string): string;

export function buildLlmsFullTxt(
  llmsTxtMarkdown: string,
  options: {
    rootDir: string;
    baseUrl?: string | null;
    includeOptional?: boolean;
    maxFileBytes?: number;
    readFileImpl?: ((path: string) => string) | null;
  }
): {
  content: string;
  included: Array<{ title: string; url: string; path: string }>;
  skipped: Array<{ url: string; reason: string }>;
};

export function checkLinks(
  links: Array<string | { url: string }>,
  options?: {
    concurrency?: number;
    timeoutMs?: number;
    maxRedirects?: number;
    allowPrivateHosts?: boolean;
    fetchImpl?: typeof fetch;
    lookupImpl?: DnsLookupFn | null;
    userAgent?: string;
  }
): Promise<LinkCheckResult[]>;

export function fetchAndValidate(
  targetUrl: string,
  options?: {
    checkAllLinks?: boolean;
    strict?: boolean;
    concurrency?: number;
    timeoutMs?: number;
    maxResponseBytes?: number;
    maxRedirects?: number;
    allowPrivateHosts?: boolean;
    fetchImpl?: typeof fetch;
    lookupImpl?: DnsLookupFn | null;
  }
): Promise<{
  url: string;
  fetched: boolean;
  httpStatus: number | null;
  valid: boolean;
  score: number;
  errors: LintIssue[];
  warnings: LintIssue[];
  stats?: LlmsTxtStats;
  linkAudit: LinkCheckResult[];
}>;
