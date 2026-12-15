# the-companies-api (free stand-in)

Free, keyless replacement for the 6 paid `the-companies-api` endpoints in the
Openoid catalog. Served as native free handlers: no upstream credential, no
payment, typed JSON out. See `BRIEF.md` for the measured origin and `AGENTS.md`
for the contract.

## Endpoints

| catalog id | replaces | source(s) |
|---|---|---|
| `the-companies-api--~count_companies` | `GET /count_companies` | `https://api.thecompaniesapi.com/v1/companies/count` (keyless on the origin) |
| `the-companies-api--~search_companies` | `GET /search_companies` | Wikidata SPARQL `https://query.wikidata.org/sparql` (P31 = Q4830453) |
| `the-companies-api--~search_industries` | `GET /search_industries` | Wikidata SPARQL `https://query.wikidata.org/sparql` (P31 = Q268592, counts from P452) |
| `the-companies-api--~enrich_company_from_domain` | `GET /enrich_company_from_domain` | homepage `https://<domain>/` + RDAP `https://rdap.org/domain/<domain>` |
| `the-companies-api--~fetch_company_context` | `GET /fetch_company_context` | Jina Reader `https://r.jina.ai/https://<domain>/`, fallback to the page itself + Wikipedia summary `https://en.wikipedia.org/api/rest_v1/page/summary/<name>` |
| `the-companies-api--~find_company_email_patterns` | `GET /find_company_email_patterns` | origin `https://api.thecompaniesapi.com/v1/companies/<domain>/email-patterns` for its free-tier domains; otherwise Cloudflare DoH MX `https://cloudflare-dns.com/dns-query` |

`api_key` is still accepted in every input schema so catalog rows keep matching,
and is ignored. Count and email patterns are the only handlers that read the
origin itself, because those two routes answer anonymously; the rest are
assembled from sources that are public by design.

Handler output is cached in-process (10 min for search, 1 h for enrichment/context/
industries, 6 h for email patterns) to keep repeat calls off the shared, throttled
hosts. Each cache is bounded (LRU, 100 entries for search/enrich/context, 500 for
industries/email patterns) and concurrent calls for the same key share one
in-flight upstream fetch. `search_companies` accepts filters in either the catalog example shape
(`{"attribute":"industry","operator":"=","value":"software-development"}`) or the
origin's (`{"attribute":"industryMain","operator":"and","sign":"equals","values":["software-development"]}`).

## Missing versus the paid version

- **300+ datapoints per company.** Enrichment returns what the homepage and
  RDAP expose: name, description, logo, industry (from ld+json only), socials,
  emails found as `mailto:`, phone, detected technologies, domain registration.
- **Finances, revenue, employee counts.** Employees are returned only when the
  company publishes `numberOfEmployees` in ld+json; revenue, funding and
  headcount are key-gated behind the paid plan.
- **Monthly visitors.** The origin's traffic estimates are proprietary.
- **Social follower counts.** Public pages do not expose them without auth.
- **Verified email-pattern statistics for arbitrary domains.** Only the
  origin's free-tier domains (e.g. `microsoft.com`) return real usage
  percentages. Other domains get `patterns: []` plus the real `mail_provider`
  and `mx` records from DNS; inferring patterns from MX would be a guess.
- **AI-generated ideated content** for customers, features and pricing. Context
  returns the site's own prose, headings and nav links to those pages, not
  synthesized summaries.
- **Real total counts in search.** Wikidata supplies a candidate pool (100) per
  query, so `has_more` reflects that pool, not the origin's 15.5M companies.
- **Companies not tagged as a Wikidata business.** Search reads instances of
  `P31 = Q4830453` only; a few large firms tagged just as "public company" can
  be missing or outranked by their subsidiaries.
- **The origin's 15.5M-company industry counts.** Industry counts here are
  Wikidata P452 company counts, typically far smaller.

These are key-gated or simply not public; the README of the paid product does
not document a free route to them.

## Run

```sh
node server.mjs            # listens on 0.0.0.0:8787 (PORT and HOST override)
```

```sh
curl -s -X POST http://127.0.0.1:8787/v1/run \
  -H 'content-type: application/json' \
  -d '{"endpoint":"the-companies-api--~enrich_company_from_domain","input":{"domain":"stripe.com"}}'
```

Success is `{ "ok": true, "endpoint": "<id>", "data": { ... } }`. Failure is
`{ "ok": false, "error": { "code", "message" } }` with `400` for
`invalid_input`/`unknown_endpoint`, `404` for an unknown endpoint or route,
`429` for `rate_limited`, `502` for upstream failures.

`GET /health` returns `{ ok, service, endpoints }`; `GET /openapi.json` returns
the OpenAPI 3.0 document with one schema per endpoint and an `x-endpoints`
array.

Smoke test (live network, sequential, ~1-2 min):

```sh
node test/smoke.mjs        # exits 0, prints "7 ok"
node test/cache.mjs        # offline check of the LRU / single-flight helper
```

## Policy

Every call works anonymously. No API keys, no accounts, no payment, no CAPTCHA
solving, no stealth browsers, no proxy rotation, no forged sessions. Sources are
read as `robots.txt` allows for `*`, with at most two upstream requests per
handler call (homepage + RDAP, site + Wikipedia, pattern lookup + DNS), a
descriptive User-Agent (`OpenoidBot/0.1`), a 2 MB response cap, and an SSRF guard
that refuses private and link-local addresses.
