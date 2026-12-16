import { budget, fetchDoc, jsonDoc, htmlToText, assertPublicUrl, slug, ToolError } from '../lib/http.mjs';
import { lruCache, singleFlight } from '../lib/cache.mjs';

const JINA = 'https://r.jina.ai/';
const MAX_ABOUT = 800;
const MAX_HEADINGS = 15;

// company sites and their Wikipedia summaries change on the order of weeks,
// and jina/ Wikipedia are rate limited, so cache each domain for 1h.
const CACHE_TTL_MS = 60 * 60 * 1000;
// 100 domains: each entry is ~2 KB (about prose, Wikipedia extract, headings, links).
const CACHE_MAX = 100;
const cache = lruCache(CACHE_MAX);
const inflight = singleFlight();

function normalizeDomain(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new ToolError('invalid_input', 'domain is required (e.g. microsoft.com)');
  }
  const d = raw.trim().toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .replace(/^www\./, '')
    .split(/[/?#]/)[0]
    .replace(/\.$/, '');
  if (d.length > 253 || !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(d)) {
    throw new ToolError('invalid_input', `not a valid domain: ${raw}`);
  }
  return d;
}

function titleName(title, domain) {
  const flat = String(title || '').replace(/\s+/g, ' ').trim();
  const label = slug(domain.split('.')[0]);
  if (flat) {
    const parts = flat.split(/\s+[|–—]\s*|\s+-\s+|\s*:\s*/).map((p) => p.trim()).filter(Boolean);
    // brand is not always first ("Agentic Infrastructure - Vercel"); prefer the part matching the domain
    const name = parts.find((p) => slug(p) === label) || parts[0] || '';
    if (name && name.length <= 80) return name;
  }
  return domain.split('.')[0].replace(/[-_]+/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

function stripMarkdown(line) {
  return line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isProse(line) {
  return line.length >= 50 && line.split(/\s+/).length >= 8;
}

const PROSE_SKIP = /^(url source|published time|markdown content|title|image \d|read more)/i;

function proseFromLines(lines) {
  const paragraphs = [];
  for (const raw of lines) {
    const line = stripMarkdown(raw.replace(/^#{1,6}\s*/, '').replace(/^[>*+-]\s+/, ''));
    if (!line || PROSE_SKIP.test(line) || !isProse(line)) continue;
    if (/cookie|we use .*to improve/i.test(line)) continue;
    paragraphs.push(line);
    if (paragraphs.length === 3) break;
  }
  const about = paragraphs.join(' ');
  return cap(about, MAX_ABOUT);
}

function cap(text, max) {
  if (text.length <= max) return text;
  const at = text.lastIndexOf(' ', max);
  return text.slice(0, at > 0 ? at : max).trim();
}

function headingsFromLines(lines) {
  const out = [];
  for (const raw of lines) {
    if (!/^#{2,3}\s+\S/.test(raw)) continue;
    const text = cap(stripMarkdown(raw.replace(/^#{1,6}\s+/, '')), 160);
    if (text && !out.includes(text)) out.push(text);
    if (out.length === MAX_HEADINGS) break;
  }
  return out;
}

// first same-site link per page kind; the paid product's idea of "pricing",
// "customers" etc. is AI-authored, these are the site's own nav links.
const PAGE_KINDS = {
  pricing: /(^|[/_.-])pricing([/_.-]|$)/i,
  customers: /(^|[/_.-])customers?([/_.-]|$)/i,
  features: /(^|[/_.-])features?([/_.-]|$)/i,
  about: /(^|[/_.-])about([/_.-]|$)/i,
  careers: /(^|[/_.-])careers?([/_.-]|$)/i,
  contact: /(^|[/_.-])contact([/_.-]|$)/i,
  blog: /(^|[/_.-])blog([/_.-]|$)/i,
};
const PAGE_KIND_COUNT = Object.keys(PAGE_KINDS).length;
const ASSET_PATH = /\.(png|jpe?g|gif|webp|svg|ico|css|js|mjs|json|pdf|zip|mp4|woff2?)$/i;

function sameSite(hostname, domain) {
  return hostname === domain || hostname === `www.${domain}`;
}

function pagesFromMarkdown(body, siteUrl, domain) {
  const pages = {};
  let found = 0;
  for (const m of body.matchAll(/\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    let u;
    try {
      u = new URL(m[1], siteUrl);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(u.protocol) || !sameSite(u.hostname, domain) || ASSET_PATH.test(u.pathname)) continue;
    for (const [kind, re] of Object.entries(PAGE_KINDS)) {
      if (pages[kind] || !re.test(u.pathname)) continue;
      pages[kind] = u.origin + u.pathname;
      found++;
    }
    if (found === PAGE_KIND_COUNT) break;
  }
  return pages;
}

async function wikipediaSummary(name, b) {
  // secondary source: a missing or ambiguous article is an empty answer, not an error.
  try {
    const data = await jsonDoc(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(name)}`, { timeoutMs: b.timeout(3_000) });
    if (!data || data.type === 'disambiguation' || typeof data.extract !== 'string' || !data.extract) return null;
    // Wikipedia redirects loose titles to nearby topics (linear.app -> "Linearity"),
    // so only trust an article whose title starts with the name we looked up.
    const title = String(data.title || name);
    if (!new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(title)) return null;
    return {
      title,
      extract: data.extract,
      url: data.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${encodeURIComponent(name.replace(/ /g, '_'))}`,
    };
  } catch {
    return null;
  }
}

async function siteDoc(siteUrl, jinaUrl, b) {
  try {
    const doc = await fetchDoc(jinaUrl, { accept: 'text/plain', timeoutMs: b.timeout(10_000), maxBytes: 300_000 });
    if (doc.text.includes('Markdown Content:')) return { kind: 'markdown', text: doc.text };
  } catch (err) {
    if (!['rate_limited', 'upstream_error', 'fetch_failure'].includes(err.code)) throw err;
  }
  const doc = await fetchDoc(siteUrl, { timeoutMs: b.timeout(5_000), maxBytes: 300_000 });
  return { kind: 'html', text: doc.text };
}

export default async function handler(input = {}) {
  const domain = normalizeDomain(input?.domain);
  const cached = cache.get(domain);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.value;

  return inflight(domain, async () => {
    const b = budget();
    const siteUrl = `https://${domain}/`;
    await assertPublicUrl(siteUrl); // keep private targets away from the jina relay too
    const jinaUrl = `${JINA}${siteUrl}`;
    const doc = await siteDoc(siteUrl, jinaUrl, b);

    let title = '';
    let body = doc.text;
    let headings = [];
    let pages = {};

    if (doc.kind === 'markdown') {
      title = (doc.text.match(/^Title:\s*(.+)$/m) || [])[1]?.trim() || '';
      const at = doc.text.indexOf('Markdown Content:');
      body = at >= 0 ? doc.text.slice(at + 'Markdown Content:'.length) : doc.text;
      const lines = body.split('\n');
      headings = headingsFromLines(lines);
      pages = pagesFromMarkdown(body, siteUrl, domain);
    } else {
      // htmlToText drops markup, so the fallback path has no headings or links.
      title = htmlToText((doc.text.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '');
      body = htmlToText(doc.text);
    }

    const name = titleName(title, domain);
    const wikipedia = await wikipediaSummary(name, b);

    const result = {
      domain,
      name,
      about: proseFromLines(body.split('\n')),
      wikipedia,
      pages,
      headings,
      sources: [doc.kind === 'markdown' ? jinaUrl : siteUrl, wikipedia ? wikipedia.url : null],
    };
    cache.set(domain, { at: Date.now(), value: result });
    return result;
  });
}
