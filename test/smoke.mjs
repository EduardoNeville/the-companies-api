// Live smoke test: one call per handler, two for email patterns (origin + DNS
// fallback). Sequential on purpose: Wikidata and RDAP are shared, throttled hosts.
import { HANDLERS } from '../handler.mjs';

const COUNT = 'the-companies-api--~count_companies';
const ENRICH = 'the-companies-api--~enrich_company_from_domain';
const CONTEXT = 'the-companies-api--~fetch_company_context';
const EMAIL = 'the-companies-api--~find_company_email_patterns';
const SEARCH = 'the-companies-api--~search_companies';
const INDUSTRIES = 'the-companies-api--~search_industries';

const isStr = (v) => typeof v === 'string' && v.length > 0;
const isStrOrNull = (v) => v === null || typeof v === 'string';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

let passed = 0;

async function ok(name, fn) {
  const data = await fn();
  // The whole point of a handler is typed JSON; a scraped page leaking through is a bug.
  assert(!/<html/i.test(JSON.stringify(data)), `${name}: response contains raw HTML`);
  passed++;
  console.log(`${passed} ok - ${name}`);
}

await ok('count_companies returns a positive integer count', async () => {
  const data = await HANDLERS[COUNT]({
    query: '[{"attribute":"industryMain","operator":"and","sign":"equals","values":["software-development"]}]',
  });
  assert(Number.isInteger(data.count) && data.count > 0, `count must be an integer > 0, got ${JSON.stringify(data.count)}`);
});

await ok('search_companies returns typed rows', async () => {
  const data = await HANDLERS[SEARCH]({ search: 'stripe', size: 5 });
  assert(Array.isArray(data.results) && data.results.length >= 1, `results must be a non-empty array, got ${JSON.stringify(data.results)}`);
  for (const [i, row] of data.results.entries()) {
    assert(isStr(row.name), `results[${i}].name must be a string, got ${JSON.stringify(row.name)}`);
    assert(isStr(row.domain), `results[${i}].domain must be a string, got ${JSON.stringify(row.domain)}`);
    assert(isStrOrNull(row.industry), `results[${i}].industry must be a string or null, got ${JSON.stringify(row.industry)}`);
    assert(isStrOrNull(row.logo), `results[${i}].logo must be a string or null, got ${JSON.stringify(row.logo)}`);
  }
});

await ok('search_industries returns label, slug and count', async () => {
  const data = await HANDLERS[INDUSTRIES]({ search: 'software', size: 5 });
  assert(Array.isArray(data.results) && data.results.length >= 1, `results must be a non-empty array, got ${JSON.stringify(data.results)}`);
  for (const [i, row] of data.results.entries()) {
    assert(isStr(row.label), `results[${i}].label must be a string, got ${JSON.stringify(row.label)}`);
    assert(isStr(row.slug), `results[${i}].slug must be a string, got ${JSON.stringify(row.slug)}`);
    assert(row.count === null || Number.isInteger(row.count), `results[${i}].count must be an integer or null, got ${JSON.stringify(row.count)}`);
  }
});

await ok('enrich_company_from_domain returns name and sources', async () => {
  const data = await HANDLERS[ENRICH]({ domain: 'stripe.com' });
  assert(isStr(data.name), `name must be a string, got ${JSON.stringify(data.name)}`);
  assert(Array.isArray(data.sources) && data.sources.length >= 1, `sources must be a non-empty array, got ${JSON.stringify(data.sources)}`);
});

await ok('fetch_company_context returns name and about', async () => {
  const data = await HANDLERS[CONTEXT]({ domain: 'stripe.com' });
  assert(isStr(data.name), `name must be a string, got ${JSON.stringify(data.name)}`);
  assert(isStr(data.about), `about must be a string, got ${JSON.stringify(data.about)}`);
});

await ok('find_company_email_patterns returns origin patterns for microsoft.com', async () => {
  const data = await HANDLERS[EMAIL]({ domain: 'microsoft.com' });
  assert(Array.isArray(data.patterns) && data.patterns.length >= 1, `patterns must be a non-empty array, got ${JSON.stringify(data.patterns)}`);
  for (const [i, p] of data.patterns.entries()) {
    assert(isStr(p.pattern), `patterns[${i}].pattern must be a string, got ${JSON.stringify(p.pattern)}`);
    assert(typeof p.usage_percentage === 'number', `patterns[${i}].usage_percentage must be a number, got ${JSON.stringify(p.usage_percentage)}`);
  }
});

await ok('find_company_email_patterns falls back to DNS for stripe.com', async () => {
  const data = await HANDLERS[EMAIL]({ domain: 'stripe.com' });
  assert(Array.isArray(data.patterns), `patterns must be an array, got ${JSON.stringify(data.patterns)}`);
  assert(isStrOrNull(data.mail_provider), `mail_provider must be a string or null, got ${JSON.stringify(data.mail_provider)}`);
});

console.log(`${passed} ok`);
