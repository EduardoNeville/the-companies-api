# the-companies-api — hosted server brief

Brief v1, 2026-12-15. Hosted service `the-companies-api` on phalanx, registered at `https://gateway.openoid.eduardoneville.com` as provider `the-companies-api`. Keyless.

## Identity
- provider id: `the-companies-api`
- directory: `~/projects/openoid-servers/the-companies-api`
- display name: The Companies API
- replaces: the paid `the-companies-api` catalog listing (6 endpoints, $0.01/call, x402)
- category: `company-enrichment`

## Agent metadata
- keywords: company search, company enrichment, firmographic data, domain lookup, company profile, email patterns, company email format, industry list, business directory, company count, lead enrichment, domain registration, business lookup, companies
- aliases: companies api, firmographics, company data, domain enrichment, email finder
- not_for: no real revenue, headcount, funding or monthly-visitor data; search is a Wikidata business pool, not the origin's 15.5M-company index; email pattern usage percentages only for free-tier domains; no stock prices or people search; the `api_key` field is accepted and ignored

## Endpoints
6 endpoints, canonical ids `the_companies_api--<operation>` (for example `the_companies_api--search_companies`; the gateway slug replaces `-` with `_`). The raw repo ids (`the-companies-api--~<operation>`) are aliases accepted by the gateway; this server's own `/v1/run` takes the repo id. Table generated from `handler.mjs` (descriptions truncated to one line):

| canonical id | name | one-line |
|---|---|---|
| `the_companies_api--count_companies` | Count companies | Count total companies in the database, optionally filtered by a query |
| `the_companies_api--enrich_company_from_domain` | Enrich company from domain | Enrich a company profile using its domain name |
| `the_companies_api--fetch_company_context` | Get company context | Fetch AI-generated company context and insights including ideated content, sources, and full company data |
| `the_companies_api--find_company_email_patterns` | Find company email patterns | Find email patterns for a company showing the most common email format structures (e.g. firstname.lastname@company.com) |
| `the_companies_api--search_companies` | Search companies | Search for companies using keywords |
| `the_companies_api--search_industries` | Search industries | Search for industries in the database |

## Runtime contract
- `PORT` env (server defaults to 8787; the container sets 8080), `HOST` env (defaults to `0.0.0.0`)
- `GET /health` → `{"ok":true,"service":"the-companies-api","endpoints":6}` (note `service`, not `provider`)
- `GET /openapi.json` → OpenAPI 3.0.3 with per-endpoint schemas in `components.schemas` and an `x-endpoints` block
- `POST /v1/run` `{"endpoint":"<id>","input":{…}}` → `{"ok":true,"endpoint","data"}` or `{"ok":false,"error":{"code","message"}}`; body limit 64 KB
- no server-side schema pass: each handler validates its own input and throws `ToolError`; status map: 400 `invalid_input`/`invalid_json`, 404 `unknown_endpoint`/`not_found`, 413 `payload_too_large`, 429 `rate_limited`, 502 other upstream failures
- upstream timeouts: each handler enforces an 18 s total budget, safely under the gateway's 25 s backend timeout; per-fetch: Wikidata SPARQL attempts up to 12 s each within that budget, enrichment homepage 15 s, default fetch 12 s; response cap 2 MB (enrichment homepage 1.5 MB)
- bounded caches (LRU, single-flight coalesced): search 10 min / 100 entries; enrichment, context and industries 1 h / 100–500 entries; email patterns 6 h / 500 entries
- SSRF guard refuses private and link-local addresses

## Upstream
- `api.thecompaniesapi.com` — `/v1/companies/count` and `/v1/companies/<domain>/email-patterns` answer anonymously; the rest of the paid API is key-gated
- `query.wikidata.org/sparql` — company search (instances of `Q4830453`) and industry list (`Q268592`, counts from `P452`)
- `https://<domain>/` (LD+JSON, meta tags, links, mailto), `https://rdap.org/domain/<domain>`, `https://r.jina.ai/https://<domain>/` fallback, `https://en.wikipedia.org/api/rest_v1/page/summary/<name>`, `https://cloudflare-dns.com/dns-query` for MX
- User-Agent: `OpenoidBot/0.1 (+https://openoid.eduardoneville.com)`; max two upstream requests per handler call (some fallback paths make more)
- robots.txt: `thecompaniesapi.com` allows `*` with zero disallows; Wikidata/Cloudflare/Wikipedia are public API endpoints; no CAPTCHA, stealth browser, proxy rotation or forged sessions
- quirks: `search_companies` accepts the catalog filter shape or the origin's `{attribute,operator,sign,values[]}` shape; only the origin's free-tier domains return real usage percentages, others get `patterns: []` plus real DNS `mail_provider`/`mx`

## Secrets
None. The `api_key` input field is accepted for catalog compatibility and ignored.

## Hosting
- compose service `the-companies-api` in `~/projects/openoid-gateway/deploy/docker-compose.yml`, internal port 8080, healthcheck `/health`
- image `ghcr.io/eduardoneville/openoid-servers:${OPENOID_GW_TAG:-latest}` (one image for all 14 servers, `deploy/Dockerfile.servers`); limits 192 MB / 0.5 CPU; `restart: unless-stopped`
- gateway route `https://gateway.openoid.eduardoneville.com` provider `the-companies-api`; registry entry generated from `handler.mjs` by `node scripts/build-registry.mjs` in `~/projects/openoid-gateway`
- deploy: push `openoid-gateway` `main` (CI rebuilds both images and runs `docker compose up -d --wait`); recreate the backend after a submodule bump

## Verification
- `node test/smoke.mjs` → live origin, prints `7 ok` (~7 s); `node test/cache.mjs` → offline, prints `cache ok`; `node test/ssrf.mjs` → offline, prints `ssrf ok`; `node test/budget.mjs` → offline, prints `budget ok`; `node test/contract.mjs` → offline, prints `contract ok` and covers the `/health`, `/openapi.json` and `/v1/run` error contract of the checks below (live success stays covered by smoke)
- contract check (after `PORT=8080 node server.mjs`):
  - `curl -s localhost:8080/health` → `{"ok":true,"service":"the-companies-api","endpoints":6}`
  - `curl -s localhost:8080/openapi.json` → OpenAPI document naming all 6 ids
  - `curl -s -X POST localhost:8080/v1/run -H 'content-type: application/json' -d '{"endpoint":"the-companies-api--~count_companies","input":{}}'` → `{"ok":true,...}`
- all pass before the gateway registers it

## Pointers
`UPSTREAM.md` (reverse-engineering brief, input specs), `README.md` (run it, measured gaps vs paid), `AGENTS.md` (rules for editing this repo).
