// Industries come from the Wikidata class "industry" (Q268592); company counts use P452.
import { ToolError, budget, jsonDoc, slug } from '../lib/http.mjs';
import { lruCache, singleFlight } from '../lib/cache.mjs';

const SPARQL = 'https://query.wikidata.org/sparql';
const ATTEMPT_TIMEOUT_MS = 12_000;
const SIZE_DEFAULT = 10;
const SIZE_MAX = 50;

// 1h cache because WDQS is a shared, throttled endpoint and the taxonomy barely changes.
const CACHE_TTL_MS = 60 * 60 * 1000;
// 500 pages: each entry is a page of up to 50 label/slug/count rows (~3 KB).
const CACHE_MAX = 500;
const cache = lruCache(CACHE_MAX);
const inflight = singleFlight();

function sparqlUrl(query) {
  return `${SPARQL}?format=json&query=${encodeURIComponent(query)}`;
}

async function sparql(query, b) {
  const run = () => jsonDoc(sparqlUrl(query), { timeoutMs: b.timeout(ATTEMPT_TIMEOUT_MS) });
  try {
    return await run();
  } catch (err) {
    if (!['upstream_error', 'rate_limited', 'fetch_failure'].includes(err.code)) throw err;
    if (b.remaining() > 2500) await new Promise((r) => setTimeout(r, 2000));
    return run().catch((e) => {
      throw new ToolError('upstream_error', `Wikidata SPARQL unavailable: ${e.message}`);
    });
  }
}

// Counts share one aggregate query per page; if WDQS cannot answer, counts stay null
// rather than guessed.
async function countsFor(qids, b) {
  const values = qids.map((q) => `wd:${q}`).join(' ');
  const query = `SELECT ?ind (COUNT(DISTINCT ?c) AS ?count) WHERE { VALUES ?ind { ${values} } ?c wdt:P452 ?ind } GROUP BY ?ind`;
  try {
    const data = await sparql(query, b);
    const counts = new Map();
    for (const row of data.results?.bindings ?? []) {
      const qid = String(row.ind?.value ?? '').split('/').pop();
      if (qid) counts.set(qid, Number(row.count?.value));
    }
    return counts;
  } catch {
    return null;
  }
}

export default async function handler(input = {}) {
  const b = budget();
  const rawSearch = input.search ?? '';
  if (typeof rawSearch !== 'string') throw new ToolError('invalid_input', 'search must be a string');
  const search = rawSearch.trim().slice(0, 100);

  const size = Number.isFinite(Number(input.size)) ? Math.min(SIZE_MAX, Math.max(1, Math.trunc(Number(input.size)))) : SIZE_DEFAULT;
  const page = Number.isFinite(Number(input.page)) ? Math.max(1, Math.trunc(Number(input.page))) : 1;
  const offset = (page - 1) * size;

  const key = `${search.toLowerCase()}|${size}|${page}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;

  return inflight(key, async () => {
    // ?indLabel from the label service cannot be filtered reliably, so read rdfs:label
    // directly: same English labels, and FILTER keeps unknown languages out.
    const filter = search ? ` FILTER(CONTAINS(LCASE(?label), ${JSON.stringify(search.toLowerCase())}))` : '';
    const query = `SELECT ?ind ?label WHERE { ?ind wdt:P31 wd:Q268592 ; rdfs:label ?label . FILTER(LANG(?label) = "en")${filter} } ORDER BY ?label LIMIT ${size + 1} OFFSET ${offset}`;

    const data = await sparql(query, b);

    const rows = data.results?.bindings ?? [];
    const hasMore = rows.length > size;
    const pageRows = rows.slice(0, size).map((row) => ({
      qid: String(row.ind?.value ?? '').split('/').pop(),
      label: String(row.label?.value ?? ''),
    })).filter((r) => r.qid && r.label);

    const counts = pageRows.length ? await countsFor(pageRows.map((r) => r.qid), b) : new Map();
    const value = {
      results: pageRows.map((r) => ({ label: r.label, slug: slug(r.label), count: counts ? counts.get(r.qid) ?? 0 : null })),
      page,
      size,
      has_more: hasMore,
    };

    cache.set(key, { at: Date.now(), value });
    return value;
  });
}
