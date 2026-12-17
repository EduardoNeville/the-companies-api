# AGENTS — editing this hosted server

This repo is one of the 14 free stand-in servers behind the Openoid gateway
(`https://gateway.openoid.eduardoneville.com`). Hosting contract + endpoint
metadata: `BRIEF.md`. Upstream reverse-engineering notes: `UPSTREAM.md`.
Human quickstart: `README.md`.

## Commands

```sh
node --check handler.mjs
node --check server.mjs
node test/cache.mjs       # offline LRU/single-flight check, prints "cache ok"
node test/ssrf.mjs        # offline SSRF guard check, prints "ssrf ok"
node test/budget.mjs      # offline 18 s handler budget check, prints "budget ok"
node test/contract.mjs    # offline HTTP contract check, prints "contract ok"
node test/smoke.mjs       # live network, exits 0, prints "7 ok"
```

Contract check: start the server (`PORT=8080 node server.mjs`) and hit
`GET /health` (returns `{"ok":true,"service":"the-companies-api","endpoints":6}`),
`GET /openapi.json`, and one `POST /v1/run`
(`{"endpoint":"the-companies-api--~count_companies","input":{}}`).

## What never to change

- provider id `the-companies-api`, repo/row ids `the-companies-api--~<operation>`,
  and the endpoint id → handler mapping in `handler.mjs`; the gateway registry is
  generated from them.
- input field names in each endpoint's schema (`domain`, `search`, `page`, `size`,
  `query`, and the compatibility `api_key` field, which must stay ignored).
- the HTTP envelope: `{ok:true,endpoint,data}` / `{ok:false,error:{code,message}}`,
  routes `/health`, `/openapi.json`, `/v1/run`, and the status map
  (`invalid_input` 400, `unknown_endpoint`/`not_found` 404, `rate_limited` 429,
  upstream 502).
- the no-key / no-payment rule, robots.txt compliance, the descriptive
  `OpenoidBot/0.1` User-Agent, bounded caches and the SSRF guard that refuses
  private and link-local addresses.

## Rules

- Node 22+ built-ins only. Zero npm dependencies; do not add `node_modules`.
- One handler per file under `endpoints/`; keep the input schema next to the
  handler that enforces it.
- Every handler must fail with a typed `ToolError`; never leak upstream HTML.

## Where facts live

- `BRIEF.md` — hosting contract, runtime, upstream, verification, agent metadata.
- `UPSTREAM.md` — historical reverse-engineering brief and input specs.
- `README.md` — run instructions and measured gaps vs the paid listing.

## Done means

`node --check` on changed files passes, the offline suites (`node test/cache.mjs`,
`node test/ssrf.mjs`, `node test/budget.mjs`, `node test/contract.mjs`) and
`node test/smoke.mjs` exit 0, the `/health` + `/openapi.json` + one `/v1/run`
check passes (now also covered offline by `node test/contract.mjs`), and the
commit is clean on `master`.
