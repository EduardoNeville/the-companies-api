import { budget, jsonDoc, ToolError } from '../lib/http.mjs';
import { lruCache, singleFlight } from '../lib/cache.mjs';

const ORIGIN = 'https://api.thecompaniesapi.com/v1/companies';
const DOH = 'https://cloudflare-dns.com/dns-query';

// 6h TTL: patterns and MX change rarely, and the origin 404s for every
// non-free-tier domain, so a repeat call must not hit it twice.
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
// 500 domains: each entry is a few patterns plus MX records (~500 bytes).
const CACHE_MAX = 500;
const cache = lruCache(CACHE_MAX);
const inflight = singleFlight();

const MAIL_PROVIDERS = [
  [/microsoft|outlook/, 'microsoft_365'],
  [/google|googlemail|gsuite/, 'google_workspace'],
  [/proofpoint/, 'proofpoint'],
  [/mimecast/, 'mimecast'],
  [/yahoo/, 'yahoo'],
  [/zoho/, 'zoho'],
  [/(^|\.)qq\.com$/, 'tencent'],
  [/yandex/, 'yandex'],
];

function normalizeDomain(raw) {
  const host = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/^[^@/]*@/, '')
    .replace(/[/?#].*$/, '')
    .replace(/:\d+$/, '')
    .replace(/^www\./, '')
    .replace(/\.$/, '');
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(host)) {
    throw new ToolError('invalid_input', `domain is not a valid hostname: ${raw}`);
  }
  return host;
}

function mailProviderFromMx(mx) {
  for (const host of mx) {
    for (const [re, provider] of MAIL_PROVIDERS) if (re.test(host)) return provider;
  }
  return null;
}

const FALLBACK_CODES = new Set(['not_found', 'upstream_forbidden', 'upstream_error', 'upstream_invalid']);

async function originPatterns(domain, b) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const body = await jsonDoc(`${ORIGIN}/${encodeURIComponent(domain)}/email-patterns`, { timeoutMs: b.timeout(6_000) });
      if (!Array.isArray(body)) return null;
      return body
        .filter((p) => p && typeof p.pattern === 'string' && typeof p.usagePercentage === 'number')
        .map((p) => ({ pattern: p.pattern, usage_percentage: p.usagePercentage }));
    } catch (err) {
      // one retry for a network blip, then the MX fallback answers instead of failing.
      if (err instanceof ToolError && err.code === 'fetch_failure' && !attempt) continue;
      if (err instanceof ToolError && (FALLBACK_CODES.has(err.code) || err.code === 'fetch_failure')) return null;
      throw err;
    }
  }
  return null;
}

async function mxHosts(domain, b) {
  const data = await jsonDoc(`${DOH}?name=${encodeURIComponent(domain)}&type=MX`, { accept: 'application/dns-json', timeoutMs: b.timeout(6_000) });
  if (!Array.isArray(data?.Answer)) return [];
  return data.Answer
    .filter((a) => a?.type === 15 && typeof a.data === 'string')
    .map((a) => a.data.trim().replace(/^\d+\s+/, '').replace(/\.$/, '').toLowerCase())
    .filter(Boolean);
}

export default async function handler(input = {}) {
  const domain = normalizeDomain(input.domain);

  const hit = cache.get(domain);
  if (hit && hit.expires > Date.now()) return hit.value;

  return inflight(domain, async () => {
    const b = budget();
    const patterns = await originPatterns(domain, b);
    const mx = await mxHosts(domain, b);
    const value = {
      domain,
      patterns: patterns ?? [],
      mail_provider: mailProviderFromMx(mx),
      mx,
      pattern_source: patterns ? 'thecompaniesapi.com' : null,
    };

    cache.set(domain, { expires: Date.now() + CACHE_TTL_MS, value });
    return value;
  });
}
