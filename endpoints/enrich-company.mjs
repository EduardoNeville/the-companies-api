// Free stand-in for the-companies-api ~enrich_company_from_domain. The paid upstream
// is key-gated (only a free tier of domains), so the profile is assembled from the
// two public keyless sources a domain always has: its homepage and RDAP.
import { budget, fetchDoc, htmlToText, ToolError } from '../lib/http.mjs';
import { lruCache, singleFlight } from '../lib/cache.mjs';

// Cached for 1h: company metadata changes daily at most, and a burst of leads for
// the same domain would otherwise re-hit the origin once per row.
const CACHE_TTL_MS = 60 * 60 * 1000;
// 200 domains: each entry is a profile plus page-derived lists (~2-4 KB).
const CACHE_MAX = 200;
const cache = lruCache(CACHE_MAX);
const inflight = singleFlight();

export default async function handler(input) {
  const domain = normalizeDomain(input?.domain);
  const cached = cache.get(domain);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.data;

  return inflight(domain, async () => {
    const b = budget();
    const homepageUrl = `https://${domain}/`;
    const rdapUrl = `https://rdap.org/domain/${domain}`;

    const [doc, registration] = await Promise.all([
      fetchDoc(homepageUrl, { accept: 'text/html,application/xhtml+xml', timeoutMs: b.timeout(15_000), maxBytes: 1_500_000 }),
      rdapRegistration(rdapUrl, b),
    ]);

    const html = doc.text;
    const ld = ldOrganizations(html);
    const meta = metaTags(html);
    const links = siteLinks(html, doc.finalUrl);
    // ld+json sameAs is the primary social source on JS-rendered sites with no footer links.
    for (const url of ld.sameAs || []) {
      const hit = matchSocial(url);
      if (hit && !links.socials[hit[0]]) links.socials[hit[0]] = hit[1];
    }
    const title = tagText(html, /<title[^>]*>([\s\S]*?)<\/title>/i);

    const data = {
      domain,
      url: doc.finalUrl,
      name: firstText(ld.name, ld.legalName, meta.get('og:site_name'), title),
      description: firstText(ld.description, meta.get('description')),
      industry: ld.industry,
      logo: ld.logo,
      socials: links.socials,
      emails: links.emails.length ? links.emails : ld.email ? [ld.email] : [],
      phone: firstText(ld.telephone, links.phone),
      technologies: technologies(html),
      domain_registration: registration,
      sources: [homepageUrl, rdapUrl],
    };
    // Extracted from the same ld+json Organization block as `name`; kept only when present.
    if (ld.address) data.address = ld.address;
    if (ld.founded) data.founded = ld.founded;
    if (ld.employees) data.employees = ld.employees;

    cache.set(domain, { at: Date.now(), data });
    return data;
  });
}

// ---------------------------------------------------------------- input
function normalizeDomain(raw) {
  if (typeof raw !== 'string' || !raw.trim()) throw new ToolError('invalid_input', 'domain is required');
  const s = raw.trim();
  if (/\s|[\u0000-\u001f]/.test(s)) throw new ToolError('invalid_input', 'domain must not contain spaces or control characters');
  let u;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    throw new ToolError('invalid_input', `not a domain or URL: ${raw}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new ToolError('invalid_input', 'only http(s) domains are supported');
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  // URL() already punycodes IDNs; a real domain needs a dot and a TLD-shaped label.
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host || '') || !/\.[a-z]{2,}$|\.xn--/.test(host)) {
    throw new ToolError('invalid_input', `not a valid hostname: ${raw}`);
  }
  return host;
}

// ---------------------------------------------------------------- HTML helpers
function attr(tag, name) {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i'));
  return m ? (m[1] ?? m[2] ?? m[3] ?? '').trim() : null;
}

const decode = (s) => htmlToText(String(s)).replace(/\s+/g, ' ').trim();

function tagText(html, re) {
  const m = html.match(re);
  return m ? decode(m[1]) : undefined;
}

function firstText(...vals) {
  for (const v of vals) {
    if (typeof v === 'string' && v.trim()) return decode(v);
    if (typeof v === 'number') return v;
  }
  return undefined;
}

function metaTags(html) {
  const out = new Map();
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const key = (attr(m[0], 'property') || attr(m[0], 'name') || '').toLowerCase();
    const content = attr(m[0], 'content');
    if (key && content && !out.has(key)) out.set(key, decode(content));
  }
  return out;
}

function absolutize(href, base) {
  try {
    return new URL(href, base).href;
  } catch {
    return null;
  }
}

const SOCIAL_RULES = [
  ['linkedin', /(^|\.)linkedin\.com$/i, /^\/company\/[^/]+/i],
  ['x', /(^|\.)(x|twitter)\.com$/i, /^\/[A-Za-z0-9_]{1,15}\/?$/],
  ['github', /(^|\.)github\.com$/i, /^\/[A-Za-z0-9][A-Za-z0-9-]*\/?$/],
  ['facebook', /(^|\.)facebook\.com$/i, /^\/[A-Za-z0-9.\-]{2,}\/?$/],
  ['youtube', /(^|\.)youtube\.com$/i, /^\/(@|channel\/|c\/|user\/)[^/]+/i],
  ['instagram', /(^|\.)instagram\.com$/i, /^\/[A-Za-z0-9._]{2,}\/?$/],
  ['crunchbase', /(^|\.)crunchbase\.com$/i, /^\/organization\/[^/]+/i],
];

// Links that match a network path but are share widgets, not the company profile.
const SHARE_PATH = /\/(share|sharer|intent|dialog|plugins|tr|home|login|signup|about|features|pricing|search|explore)(\/|$|\?)/i;

function matchSocial(raw) {
  const u = absolutize(raw, 'https://example.invalid');
  if (!u) return null;
  const parsed = new URL(u);
  for (const [network, hostRe, pathRe] of SOCIAL_RULES) {
    if (!hostRe.test(parsed.hostname)) continue;
    if (!pathRe.test(parsed.pathname) || SHARE_PATH.test(parsed.pathname)) return null;
    return [network, `${parsed.origin}${parsed.pathname.replace(/\/$/, '')}`];
  }
  return null;
}

function siteLinks(html, base) {
  const socials = {};
  const emails = [];
  let phone;
  for (const m of html.matchAll(/href\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const href = (m[1] ?? m[2] ?? '').trim();
    if (!href) continue;
    if (/^mailto:/i.test(href)) {
      const addr = decodeURIComponent(href.slice(7).split('?')[0]).trim().toLowerCase();
      if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(addr) && !emails.includes(addr) && emails.length < 10) emails.push(addr);
      continue;
    }
    if (/^tel:/i.test(href)) {
      if (!phone) phone = href.slice(4).replace(/[^\d+().\-\s]/g, '').trim() || undefined;
      continue;
    }
    if (/^(#|javascript:|data:)/i.test(href)) continue;
    const abs = absolutize(href, base);
    if (!abs) continue;
    const hit = matchSocial(abs);
    if (hit && !socials[hit[0]]) socials[hit[0]] = hit[1];
  }
  return { socials, emails, phone };
}

// ---------------------------------------------------------------- ld+json
const ORG_TYPES = new Set(['organization', 'corporation', 'website']);

function ldOrganizations(html) {
  const out = {};
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let parsed;
    try {
      parsed = JSON.parse(m[1].trim());
    } catch {
      continue;
    }
    for (const node of walkLd(parsed)) {
      if (!isOrg(node)) continue;
      fill(out, node);
    }
  }
  return out;
}

function walkLd(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 6) return [];
  if (Array.isArray(value)) return value.flatMap((v) => walkLd(v, depth + 1));
  const kids = Array.isArray(value['@graph']) ? value['@graph'].flatMap((v) => walkLd(v, depth + 1)) : [];
  return [value, ...kids];
}

function isOrg(node) {
  const t = node['@type'];
  const types = (Array.isArray(t) ? t : [t]).filter(Boolean).map((x) => String(x).toLowerCase());
  return types.some((x) => ORG_TYPES.has(x));
}

function fill(out, node) {
  const str = (v) => (typeof v === 'string' && v.trim() ? decode(v) : typeof v === 'number' ? v : undefined);

  out.name ??= str(node.name);
  out.legalName ??= str(node.legalName);
  out.url ??= str(node.url);
  out.description ??= str(node.description);
  out.industry ??= str(node.industry);
  if (!out.sameAs && Array.isArray(node.sameAs)) {
    out.sameAs = node.sameAs.filter((u) => typeof u === 'string' && /^https?:/i.test(u));
  }
  out.founded ??= str(node.foundingDate);
  out.telephone ??= str(node.telephone);
  out.email ??= str(node.email);

  if (!out.logo) {
    const logo = Array.isArray(node.logo) ? node.logo[0] : node.logo;
    out.logo = str(typeof logo === 'object' && logo ? logo.url ?? logo.contentUrl : logo);
  }

  if (!out.employees) {
    const n = node.numberOfEmployees;
    const raw = typeof n === 'object' && n ? n.value ?? n.minValue ?? n.maxValue : n;
    const num = typeof raw === 'number' ? raw : parseInt(String(raw ?? '').replace(/[^\d]/g, ''), 10);
    if (Number.isFinite(num) && num > 0) out.employees = num;
  }

  if (!out.address) {
    const a = Array.isArray(node.address) ? node.address[0] : node.address;
    if (a && typeof a === 'object') {
      const country = typeof a.addressCountry === 'object' && a.addressCountry ? a.addressCountry.name : a.addressCountry;
      const address = {};
      const city = str(a.addressLocality);
      const region = str(a.addressRegion);
      const cc = str(country);
      const line = str(a.streetAddress);
      const postal = str(a.postalCode);
      if (line) address.street = line;
      if (city) address.city = city;
      if (region) address.region = region;
      if (postal) address.postal_code = postal;
      if (cc) address.country = cc;
      if (Object.keys(address).length) out.address = address;
    } else if (typeof a === 'string' && a.trim()) {
      out.address = { formatted: decode(a) };
    }
  }
}

// ---------------------------------------------------------------- technologies
// Only literal fingerprints in <script> tags count; nothing is inferred from prose.
const TECH_TOKENS = [
  ['hubspot', /hubspot|hs-scripts\.com|hsforms\.(?:net|com)/i],
  ['salesforce', /salesforce|\.force\.com|pardot/i],
  ['intercom', /intercom/i],
  ['segment', /segment\.(?:com|io)/i],
  ['google analytics', /google-analytics\.com|googletagmanager\.com\/gtag|\bgtag\s*\(/i],
  ['stripe', /js\.stripe\.com|\bstripe\b/i],
  ['shopify', /shopify/i],
  ['wordpress', /wp-content|wp-includes|wordpress/i],
  ['cloudflare', /cloudflare|cdnjs\.cloudflare\.com/i],
  ['hotjar', /hotjar/i],
  ['facebook pixel', /connect\.facebook\.net|fbevents\.js|\bfbq\s*\(/i],
];

function technologies(html) {
  const scripts = [...html.matchAll(/<script\b[^>]*>[\s\S]*?<\/script>/gi)].map((m) => m[0]).join('\n');
  if (!scripts) return [];
  return TECH_TOKENS.filter(([, re]) => re.test(scripts)).map(([name]) => name);
}

// ---------------------------------------------------------------- RDAP
async function rdapRegistration(url, b) {
  let json;
  try {
    const doc = await fetchDoc(url, { accept: 'application/rdap+json', timeoutMs: b.timeout(12_000), maxBytes: 1_000_000 });
    json = JSON.parse(doc.text);
  } catch {
    return null; // not every TLD has RDAP; the profile is still valid without it
  }
  if (!json || typeof json !== 'object') return null;

  const out = {};
  const registrar = vcardName(findRole(json.entities, 'registrar', 0));
  if (registrar) out.registrar = registrar;

  const events = Array.isArray(json.events) ? json.events : [];
  const dateOf = (action) => {
    const e = events.find((x) => x && String(x.eventAction).toLowerCase() === action);
    return e && typeof e.eventDate === 'string' ? e.eventDate : undefined;
  };
  const registered = dateOf('registration');
  const expires = dateOf('expiration');
  const changed = dateOf('last changed');
  if (registered) out.registered = registered;
  if (expires) out.expires = expires;
  if (changed) out.last_changed = changed;

  const ns = (Array.isArray(json.nameservers) ? json.nameservers : [])
    .map((n) => (n && typeof n.ldhName === 'string' ? n.ldhName.toLowerCase() : null))
    .filter(Boolean);
  if (ns.length) out.nameservers = ns;

  const status = (Array.isArray(json.status) ? json.status : []).filter((s) => typeof s === 'string');
  if (status.length) out.status = status;

  return Object.keys(out).length ? out : null;
}

function findRole(entities, role, depth) {
  if (!Array.isArray(entities) || depth > 2) return null;
  for (const e of entities) {
    if (!e || typeof e !== 'object') continue;
    const roles = (Array.isArray(e.roles) ? e.roles : []).map((r) => String(r).toLowerCase());
    if (roles.includes(role)) return e;
    const nested = findRole(e.entities, role, depth + 1);
    if (nested) return nested;
  }
  return null;
}

function vcardName(entity) {
  const v = entity && entity.vcardArray;
  if (!Array.isArray(v) || !Array.isArray(v[1])) return null;
  const fn = v[1].find((p) => Array.isArray(p) && p[0] === 'fn' && typeof p[3] === 'string');
  return fn ? decode(fn[3]) : null;
}
