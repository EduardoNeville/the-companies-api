# the-companies-api (free stand-in)

Free, keyless replacement for the 6 paid `the-companies-api` endpoints in the
Openoid catalog. Served as native free handlers: no upstream credential, no
payment, typed JSON out. Endpoint list, runtime contract and hosting facts live in
[`BRIEF.md`](BRIEF.md); the paid-listing spec is in [`UPSTREAM.md`](UPSTREAM.md).

## What it replaces

The 6 paid endpoints (`count_companies`, `search_companies`, `search_industries`,
`enrich_company_from_domain`, `fetch_company_context`, `find_company_email_patterns`;
$0.01/call, x402). Count and email patterns read the origin's keyless routes; the
rest are assembled from Wikidata SPARQL, the company homepage, RDAP, Jina Reader,
Wikipedia and Cloudflare DoH MX records. `api_key` is still accepted in every input
schema so catalog rows keep matching, and is ignored.

## Run it

```sh
node server.mjs            # listens on 0.0.0.0:8787 by default (PORT and HOST override; container sets 8080)
node test/cache.mjs        # offline LRU / single-flight check
node test/ssrf.mjs         # offline SSRF guard check
node test/budget.mjs       # offline 18 s handler budget check
node test/contract.mjs     # offline HTTP contract check (spawns server.mjs on an ephemeral port)
node test/smoke.mjs        # live network, exits 0, prints "7 ok"
```

```sh
curl -s -X POST http://127.0.0.1:8787/v1/run \
  -H 'content-type: application/json' \
  -d '{"endpoint":"the-companies-api--~enrich_company_from_domain","input":{"domain":"stripe.com"}}'
```

Success is `{ "ok": true, "endpoint": "<id>", "data": { ... } }`. Failure is
`{ "ok": false, "error": { "code", "message" } }` with `400` for
`invalid_input`/`invalid_json`, `404` for `unknown_endpoint`/`not_found`, `413`
for `payload_too_large`, `429` for `rate_limited`, `502` for upstream failures. `GET /health` returns
`{ ok, service, endpoints }`; `GET /openapi.json` returns OpenAPI 3.0.3 with one
schema per endpoint and an `x-endpoints` array.

Handler output is cached in-process (10 min search, 1 h enrichment/context/
industries, 6 h email patterns), LRU-bounded and single-flight coalesced. Every
call works anonymously with a descriptive `OpenoidBot/0.1` User-Agent, a 2 MB
response cap and an SSRF guard that refuses private and link-local addresses.
Every handler enforces an 18 s total budget, comfortably under the gateway's 25 s
backend timeout.

## Missing versus the paid version

- **300+ datapoints per company.** Enrichment returns what the homepage and RDAP
  expose: name, description, logo, industry (from ld+json only), socials, emails
  found as `mailto:`, phone, detected technologies, domain registration.
- **Finances, revenue, employee counts.** Employees only when the company publishes
  `numberOfEmployees` in ld+json; revenue, funding and headcount are key-gated.
- **Monthly visitors.** The origin's traffic estimates are proprietary.
- **Social follower counts.** Public pages do not expose them without auth.
- **Verified email-pattern statistics for arbitrary domains.** Only the origin's
  free-tier domains (e.g. `microsoft.com`) return real usage percentages; other
  domains get `patterns: []` plus the real `mail_provider` and `mx` from DNS.
- **AI-generated ideated content** for customers, features and pricing. Context
  returns the site's own prose, headings and nav links to those pages.
- **Real total counts in search.** Wikidata supplies a candidate pool (100) per
  query, so `has_more` reflects that pool, not the origin's 15.5M companies.
- **Companies not tagged as a Wikidata business.** Search reads instances of
  `P31 = Q4830453` only; a few large firms tagged just as "public company" can be
  missing or outranked by their subsidiaries.
- **The origin's 15.5M-company industry counts.** Industry counts here are Wikidata
  `P452` company counts, typically far smaller.
