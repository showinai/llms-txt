import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { validateLlmsTxt } from "./validator.mjs";

export const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MiB
export const DEFAULT_MAX_REDIRECTS = 5;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function isPrivateIpv4(ip) {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function expandIpv6ToWords(raw) {
  const zoneIdx = raw.indexOf("%");
  const clean = (zoneIdx >= 0 ? raw.slice(0, zoneIdx) : raw).toLowerCase();
  const halves = clean.split("::");
  if (halves.length > 2) return null;

  const parseSide = (side) => {
    if (!side) return [];
    const tokens = side.split(":");
    const words = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.includes(".")) {
        if (i !== tokens.length - 1) return null;
        const octets = tok.split(".").map(Number);
        if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
          return null;
        }
        words.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        words.push(parseInt(tok, 16));
      }
    }
    return words;
  };

  const left = parseSide(halves[0]);
  if (!left) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const right = parseSide(halves[1]);
  if (!right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array(missing).fill(0), ...right];
}

/**
 * Return true if an IPv4 or IPv6 address is loopback, private, link-local, metadata, or reserved.
 * @param {string} ip
 */
export function isPrivateOrReservedIp(ip) {
  const unwrapped = String(ip).trim().replace(/^\[|\]$/g, "");
  const kind = isIP(unwrapped);
  if (kind === 4) return isPrivateIpv4(unwrapped);
  if (kind === 6) {
    const words = expandIpv6ToWords(unwrapped);
    if (!words) return true;
    const isZeroPrefix = words.slice(0, 5).every((w) => w === 0);
    // Unspecified :: or loopback ::1
    if (isZeroPrefix && words[5] === 0 && words[6] === 0 && (words[7] === 0 || words[7] === 1)) {
      return true;
    }
    // IPv4-mapped ::ffff:a.b.c.d
    if (isZeroPrefix && words[5] === 0xffff) {
      const v4 = `${words[6] >> 8}.${words[6] & 0xff}.${words[7] >> 8}.${words[7] & 0xff}`;
      return isPrivateIpv4(v4);
    }
    const first = words[0];
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (first === 0x2001 && words[1] === 0x0db8) return true; // documentation
    return false;
  }
  return true;
}

/**
 * Validate that a URL uses http(s): and does not target private, loopback, or metadata hosts.
 * Performs DNS resolution against `lookupImpl` unless `allowPrivateHosts` is set or a mock fetch
 * is injected without an explicit `lookupImpl`.
 */
export async function assertPublicUrl(
  rawUrl,
  { allowPrivateHosts = false, lookupImpl = null, skipDns = false } = {}
) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: "${rawUrl}"`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new Error(`Disallowed URL scheme "${u.protocol}" (only http: and https: are permitted)`);
  }
  if (allowPrivateHosts) return u;

  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  const bareHost = host.replace(/^\[|\]$/g, "");
  if (
    !bareHost ||
    bareHost === "localhost" ||
    bareHost.endsWith(".localhost") ||
    bareHost.endsWith(".local") ||
    bareHost.endsWith(".internal")
  ) {
    throw new Error(`SSRF blocked: private or local hostname "${host}"`);
  }
  if (isIP(bareHost) !== 0) {
    if (isPrivateOrReservedIp(bareHost)) {
      throw new Error(`SSRF blocked: non-public IP literal "${bareHost}"`);
    }
    return u;
  }
  if (!skipDns) {
    const resolver = lookupImpl ?? dnsLookup;
    const records = await resolver(bareHost, { all: true });
    if (!Array.isArray(records) || records.length === 0) {
      throw new Error(`DNS lookup returned no addresses for "${bareHost}"`);
    }
    for (const rec of records) {
      const addr = typeof rec === "string" ? rec : rec?.address;
      if (!addr || isPrivateOrReservedIp(addr)) {
        throw new Error(`SSRF blocked: "${bareHost}" resolved to non-public address "${addr}"`);
      }
    }
  }
  return u;
}

async function cancelBodySafely(resp) {
  try {
    if (resp && resp.body && typeof resp.body.cancel === "function") {
      await resp.body.cancel();
    }
  } catch {
    // Ignore stream cancellation errors.
  }
}

async function readResponseTextBounded(resp, maxBytes) {
  if (resp.body && typeof resp.body.getReader === "function") {
    const reader = resp.body.getReader();
    const decoder = new TextDecoder("utf-8");
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`Response body exceeded maximum allowed size (${maxBytes} bytes)`);
        }
        chunks.push(decoder.decode(value, { stream: true }));
      }
      chunks.push(decoder.decode());
      return chunks.join("");
    } finally {
      reader.releaseLock();
    }
  }
  const text = await resp.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    throw new Error(`Response body exceeded maximum allowed size (${maxBytes} bytes)`);
  }
  return text;
}

async function fetchWithSsrfAndRedirects(
  rawUrl,
  {
    method = "GET",
    headers = {},
    timeoutMs = 8000,
    maxRedirects = DEFAULT_MAX_REDIRECTS,
    allowPrivateHosts = false,
    fetchImpl = globalThis.fetch,
    lookupImpl = null,
  } = {}
) {
  if (typeof fetchImpl !== "function") {
    throw new Error("No fetch implementation available.");
  }
  const skipDns = fetchImpl !== globalThis.fetch && !lookupImpl;
  let currentUrl = rawUrl;
  let currentMethod = method;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const validated = await assertPublicUrl(currentUrl, {
      allowPrivateHosts,
      lookupImpl,
      skipDns,
    });
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let resp;
    try {
      resp = await fetchImpl(validated.toString(), {
        method: currentMethod,
        redirect: "manual",
        headers,
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if (REDIRECT_STATUSES.has(resp.status)) {
      const loc = resp.headers && typeof resp.headers.get === "function" ? resp.headers.get("location") : null;
      await cancelBodySafely(resp);
      if (!loc) {
        return { resp, finalUrl: validated.toString() };
      }
      if (hop === maxRedirects) {
        throw new Error(`Too many redirects (exceeded ${maxRedirects} hops)`);
      }
      currentUrl = new URL(loc, validated).toString();
      if (resp.status === 303 && currentMethod !== "HEAD") {
        currentMethod = "GET";
      }
      continue;
    }

    return { resp, finalUrl: resp.url || validated.toString() };
  }
  throw new Error(`Too many redirects (exceeded ${maxRedirects} hops)`);
}

/**
 * Safely fetch a remote `llms.txt` text document with SSRF protection, redirect validation,
 * AbortController timeout, and bounded byte streaming.
 */
export async function fetchTextSafe(
  targetUrl,
  {
    timeoutMs = 8000,
    maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
    maxRedirects = DEFAULT_MAX_REDIRECTS,
    allowPrivateHosts = false,
    fetchImpl = globalThis.fetch,
    lookupImpl = null,
    userAgent = "llms-txt-auditor/0.1.0",
  } = {}
) {
  const u = await assertPublicUrl(targetUrl, {
    allowPrivateHosts,
    lookupImpl,
    skipDns: fetchImpl !== globalThis.fetch && !lookupImpl,
  });
  if (u.pathname === "/" || u.pathname === "") {
    u.pathname = "/llms.txt";
  }
  const { resp, finalUrl } = await fetchWithSsrfAndRedirects(u.toString(), {
    method: "GET",
    headers: {
      Accept: "text/plain, text/markdown;q=0.9, */*;q=0.1",
      "User-Agent": userAgent,
    },
    timeoutMs,
    maxRedirects,
    allowPrivateHosts,
    fetchImpl,
    lookupImpl,
  });
  if (!resp.ok) {
    await cancelBodySafely(resp);
    return { ok: false, status: resp.status, url: finalUrl, text: null };
  }
  const text = await readResponseTextBounded(resp, maxResponseBytes);
  return { ok: true, status: resp.status, url: finalUrl, text };
}

/**
 * Check a list of HTTP/HTTPS links with SSRF protection, bounded concurrency, and HEAD->GET fallback.
 */
export async function checkLinks(
  links,
  {
    concurrency = 6,
    timeoutMs = 8000,
    maxRedirects = DEFAULT_MAX_REDIRECTS,
    allowPrivateHosts = false,
    fetchImpl = globalThis.fetch,
    lookupImpl = null,
    userAgent = "llms-txt-auditor/0.1.0",
  } = {}
) {
  if (typeof fetchImpl !== "function") {
    throw new Error("No fetch implementation available.");
  }
  const urls = links.map((l) => (typeof l === "string" ? l : l.url));
  const results = new Array(urls.length);
  let cursor = 0;

  async function probeOne(url) {
    try {
      let { resp, finalUrl } = await fetchWithSsrfAndRedirects(url, {
        method: "HEAD",
        headers: { "User-Agent": userAgent },
        timeoutMs,
        maxRedirects,
        allowPrivateHosts,
        fetchImpl,
        lookupImpl,
      });
      await cancelBodySafely(resp);

      if (resp.status === 405 || resp.status === 501) {
        const retry = await fetchWithSsrfAndRedirects(url, {
          method: "GET",
          headers: { "User-Agent": userAgent },
          timeoutMs,
          maxRedirects,
          allowPrivateHosts,
          fetchImpl,
          lookupImpl,
        });
        resp = retry.resp;
        finalUrl = retry.finalUrl;
        await cancelBodySafely(resp);
      }

      return {
        url,
        ok: resp.status >= 200 && resp.status < 400,
        status: resp.status,
        finalUrl,
        error: null,
      };
    } catch (err) {
      return {
        url,
        ok: false,
        status: null,
        finalUrl: null,
        error: err?.name === "AbortError" ? "timeout" : err?.message ?? String(err),
      };
    }
  }

  async function worker() {
    while (cursor < urls.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await probeOne(urls[idx]);
    }
  }

  const workerCount = Math.max(1, Math.min(concurrency, urls.length || 1));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

/**
 * Fetch a remote `llms.txt` (accepting either a domain root or explicit `/llms.txt` URL),
 * validate against the specification, and optionally audit all linked URLs.
 */
export async function fetchAndValidate(
  targetUrl,
  {
    checkAllLinks = false,
    strict = false,
    concurrency = 6,
    timeoutMs = 8000,
    maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES,
    maxRedirects = DEFAULT_MAX_REDIRECTS,
    allowPrivateHosts = false,
    fetchImpl = globalThis.fetch,
    lookupImpl = null,
  } = {}
) {
  let fetched;
  try {
    fetched = await fetchTextSafe(targetUrl, {
      timeoutMs,
      maxResponseBytes,
      maxRedirects,
      allowPrivateHosts,
      fetchImpl,
      lookupImpl,
    });
  } catch (err) {
    return {
      url: String(targetUrl),
      fetched: false,
      httpStatus: null,
      valid: false,
      score: 0,
      errors: [
        {
          code: /SSRF blocked|Disallowed URL scheme/i.test(err?.message ?? "")
            ? "E000_SSRF_BLOCKED"
            : "E000_FETCH_FAILED",
          line: 0,
          message: err?.name === "AbortError" ? `Timeout fetching ${targetUrl}` : err?.message ?? String(err),
        },
      ],
      warnings: [],
      linkAudit: [],
    };
  }

  if (!fetched.ok) {
    return {
      url: fetched.url,
      fetched: false,
      httpStatus: fetched.status,
      valid: false,
      score: 0,
      errors: [{ code: "E000_FETCH_FAILED", line: 0, message: `HTTP ${fetched.status} fetching ${fetched.url}` }],
      warnings: [],
      linkAudit: [],
    };
  }

  const report = validateLlmsTxt(fetched.text, { strict });
  let linkAudit = [];
  if (checkAllLinks && report.parsed.links.length > 0) {
    linkAudit = await checkLinks(report.parsed.links, {
      concurrency,
      timeoutMs,
      maxRedirects,
      allowPrivateHosts,
      fetchImpl,
      lookupImpl,
    });
  }
  const brokenLinks = linkAudit.filter((r) => !r.ok);
  return {
    url: fetched.url,
    fetched: true,
    httpStatus: fetched.status,
    valid: report.valid && brokenLinks.length === 0,
    score: Math.max(0, report.score - brokenLinks.length * 10),
    errors: report.errors,
    warnings: report.warnings,
    stats: report.stats,
    linkAudit,
  };
}
