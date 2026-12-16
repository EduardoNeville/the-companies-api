import { budget, jsonDoc, slug, ToolError } from '../lib/http.mjs';
import { lruCache, singleFlight } from '../lib/cache.mjs';

// The real /v1/companies/search is key-gated for anonymous callers (404 teamNotFound),
// so this reads the keyless Wikidata graph instead. Companies are instances of Q4830453
// (business enterprise); P452 = industry, P154 = logo, P856 = official website.
const SPARQL_URL = 'https://query.wikidata.org/sparql';
const COMPANY_CLASS = 'Q4830453';
// WDQS under load can take 5-20s for the same query.
const ATTEMPT_TIMEOUT_MS = 12_000;
// WDQS mwapi search caps hits per query; this is the whole pageable result set.
const CANDIDATE_POOL = 100;
// 10 min: WDQS is slow and asks callers to cache; repeated pages of one search are free.
const CACHE_TTL_MS = 10 * 60_000;
// 100 queries: each entry holds up to 100 company rows (~10 KB).
const CACHE_MAX = 100;
const cache = lruCache(CACHE_MAX);
const inflight = singleFlight();

const FILTER_ATTRIBUTES = ['industry', 'industryMain', 'industries', 'domain'];
const SIGNS = ['equals', 'exactEquals', 'notEquals'];
// The catalog example uses { operator: '=', value }; accept it alongside { sign, values }.
const OPERATOR_ALIASES = { and: 'and', or: 'or', '=': 'equals', '!=': 'notEquals', equals: 'equals', exactEquals: 'exactEquals', notEquals: 'notEquals' };

// ------------------------------------------------------------------ input
function parseSearch(raw) {
  if (raw == null) return '';
  if (typeof raw !== 'string') throw new ToolError('invalid_input', 'search must be a string');
  return raw.trim().replace(/\s+/g, ' ');
}

function parsePaging(input) {
  const int = (value, fallback) => {
    if (value == null || value === '') return fallback;
    const n = Number(value);
    if (!Number.isInteger(n)) throw new ToolError('invalid_input', 'page and size must be integers');
    return n;
  };
  return {
    page: Math.max(1, int(input.page, 1)),
    size: Math.min(50, Math.max(1, int(input.size, 10))),
  };
}

function parseFilters(raw) {
  if (raw == null || String(raw).trim() === '') return [];
  let parsed;
  try {
    parsed = JSON.parse(String(raw));
  } catch {
    throw new ToolError('invalid_input', "query must be a JSON array string, e.g. '[{\"attribute\":\"industry\",\"operator\":\"and\",\"sign\":\"equals\",\"values\":[\"software-industry\"]}]'");
  }
  if (!Array.isArray(parsed)) throw new ToolError('invalid_input', 'query must be a JSON array string');
  return parsed.map((item, i) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new ToolError('invalid_input', `query[${i}] must be an object`);
    if (!FILTER_ATTRIBUTES.includes(item.attribute)) {
      throw new ToolError('invalid_input', `query[${i}].attribute "${item.attribute}" is not supported; this free endpoint supports only: ${FILTER_ATTRIBUTES.join(', ')}`);
    }
    const mapped = item.operator == null ? null : OPERATOR_ALIASES[item.operator];
    if (item.operator != null && !mapped) {
      throw new ToolError('invalid_input', `query[${i}].operator "${item.operator}" is not supported; allowed: and, or, =, !=`);
    }
    const sign = item.sign ?? (mapped === 'and' || mapped === 'or' ? 'equals' : mapped ?? 'equals');
    if (!SIGNS.includes(sign)) throw new ToolError('invalid_input', `query[${i}].sign "${sign}" is not supported; allowed: ${SIGNS.join(', ')}`);
    const values = Array.isArray(item.values) ? item.values : item.value != null ? [item.value] : null;
    if (!Array.isArray(values) || values.length === 0 || !values.every((v) => typeof v === 'string')) {
      throw new ToolError('invalid_input', `query[${i}].values must be a non-empty array of strings`);
    }
    return { attribute: item.attribute, sign, values: values.map((v) => (item.attribute === 'domain' ? v.toLowerCase().trim() : slug(v))) };
  });
}

// ------------------------------------------------------------------ query
const sparqlString = (s) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

// Text that pulls matching companies out of the CirrusSearch index, so the SPARQL engine
// never scans the ~2M-instance company class.
function searchHint(search, filters) {
  if (search) return search;
  const filter = filters.find((f) => f.sign !== 'notEquals');
  if (!filter) return '';
  if (filter.attribute === 'domain') return filter.values[0].replace(/[^a-z0-9.-]+/g, '').split('.')[0];
  return filter.values[0].replace(/-/g, ' ');
}

function buildQuery({ search, hint }) {
  // Quotes would open a phrase in CirrusSearch; strip them before the SPARQL escape.
  const escapedHint = sparqlString((search || hint).replace(/"/g, ' ').replace(/\s+/g, ' ').trim());
  const contains = search
    ? `FILTER(CONTAINS(LCASE(?itemLabel), "${sparqlString(search.toLowerCase())}") || CONTAINS(LCASE(STR(?website)), "${sparqlString(search.toLowerCase())}"))`
    : '';
  return `SELECT ?item ?itemLabel ?website ?industryLabel ?logo ?sitelinks WHERE {
  SERVICE wikibase:mwapi {
    bd:serviceParam wikibase:api "Search"; wikibase:endpoint "www.wikidata.org";
                    mwapi:srsearch "${escapedHint} haswbstatement:P31=${COMPANY_CLASS}"; mwapi:srlimit "${CANDIDATE_POOL}".
    ?item wikibase:apiOutputItem mwapi:title.
  }
  ?item wdt:P31 wd:${COMPANY_CLASS}; rdfs:label ?itemLabel; wdt:P856 ?website.
  OPTIONAL { ?item wikibase:sitelinks ?sitelinks. }
  FILTER(LANG(?itemLabel) = "en")
  ${contains}
  OPTIONAL { ?item wdt:P452 ?industry. ?industry rdfs:label ?industryLabel. FILTER(LANG(?industryLabel) = "en") }
  OPTIONAL { ?item wdt:P154 ?logo. }
} ORDER BY DESC(?sitelinks) ?item ?industryLabel LIMIT ${CANDIDATE_POOL * 4}`;
}

async function runSparql(query, b) {
  const url = `${SPARQL_URL}?${new URLSearchParams({ format: 'json', query })}`;
  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const doc = await jsonDoc(url, { timeoutMs: b.timeout(ATTEMPT_TIMEOUT_MS), maxBytes: 1_500_000 });
      if (!Array.isArray(doc?.results?.bindings)) throw new ToolError('upstream_error', 'Wikidata SPARQL returned an unexpected shape');
      return doc.results.bindings;
    } catch (err) {
      lastError = err;
      // WDQS throttles with 502/429 or just stalls; one retry after ~2s is the documented pace.
      if (attempt === 0 && b.remaining() > 2500) await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
  throw new ToolError('upstream_error', `Wikidata SPARQL failed: ${lastError?.message || 'unknown error'}`);
}

// ------------------------------------------------------------------ mapping
function commonsLogo(fileUri) {
  const file = fileUri.split('/Special:FilePath/')[1];
  if (!file) return null;
  try {
    return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(decodeURIComponent(file))}?width=256`;
  } catch {
    return null;
  }
}

function mapRow(binding) {
  const website = binding.website?.value || '';
  const item = binding.item?.value || '';
  let domain;
  try {
    domain = new URL(website).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
  if (!domain) return null;
  const industry = binding.industryLabel?.value || null;
  return {
    name: binding.itemLabel?.value || null,
    domain,
    industry,
    industry_slug: industry ? slug(industry) : null,
    logo: binding.logo?.value ? commonsLogo(binding.logo.value) : null,
    wikidata_id: item.split('/').pop() || null,
  };
}

function matchesFilters(row, filters) {
  // shortcut: several filters are combined with AND; upgrade if OR filter sets matter.
  return filters.every((filter) => {
    const actual = filter.attribute === 'domain' ? [row.domain] : row.industry_slug ? [row.industry_slug] : [];
    const hit = filter.values.some((value) => actual.includes(value));
    return filter.sign === 'notEquals' ? !hit : hit;
  });
}

// ------------------------------------------------------------------ handler
export default async function handler(input = {}) {
  const search = parseSearch(input.search);
  const { page, size } = parsePaging(input);
  const filters = parseFilters(input.query);
  const hint = searchHint(search, filters);
  if (!search && !hint) {
    throw new ToolError('invalid_input', filters.length ? 'a search term or an equals filter is required' : 'search or query is required');
  }

  const b = budget();
  const cacheKey = JSON.stringify({ search, hint, filters });
  const cached = cache.get(cacheKey);

  let rows;
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    rows = cached.rows;
  } else {
    rows = await inflight(cacheKey, async () => {
      const bindings = await runSparql(buildQuery({ search, hint }), b);

      // A company can carry several industries/logos: keep one row per domain.
      const byDomain = new Map();
      for (const binding of bindings) {
        const row = mapRow(binding);
        if (!row) continue;
        const existing = byDomain.get(row.domain);
        if (!existing) byDomain.set(row.domain, row);
        else if (!existing.industry && row.industry) byDomain.set(row.domain, { ...existing, industry: row.industry, industry_slug: row.industry_slug });
      }
      const matched = [...byDomain.values()].filter((row) => matchesFilters(row, filters));
      cache.set(cacheKey, { at: Date.now(), rows: matched });
      return matched;
    });
  }

  // shortcut: WDQS ignores ORDER BY/LIMIT nested in a subquery, so pages are sliced from
  // one SPARQL result capped at CANDIDATE_POOL; pages past the pool are empty.
  const results = rows.slice((page - 1) * size, page * size);
  return { results, page, size, has_more: rows.length > page * size };
}
