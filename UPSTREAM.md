# UPSTREAM — reverse-engineering brief (historical): The Companies API (`the-companies-api`)

Generated 2026-12-14 from `~/projects/openoid/data/catalog.json` and
`data/harvest/details.jsonl`. Everything below was measured from this host; re-verify before trusting it.

## What the paid listing sells

Firmographic company data from The Companies API, including domain enrichment, company search, industries and email patterns.

- catalog: **6 endpoints**, `access: x402`, billed x402 on eip155:8453, eip155:143
- price range: 0.01 – 0.01 USD per call
- the marketplace documents it at `https://parse.bot/marketplace/thecompaniesapi-com-api` — a generated scraper page, not an API

## The origin

- base URLs: `https://www.thecompaniesapi.com`
- wall: none — robots allows *, data route unknown

| url | measured 2026-12-14 | note |
|---|---|---|
| `https://www.thecompaniesapi.com/` | 200 text/html 814807B | marketing site; the data route is under /api/v1/* but was not found |
| `https://www.thecompaniesapi.com/robots.txt` | 200 text/plain cloudflare | user-agent * with zero disallows |
| `https://www.thecompaniesapi.com/api/v1/companies/search?query=stripe` | 404 text/html | route guess missed |

## What the workspace already verified

- verdict: **keyless** — company_search, company_enrich_from_domain, count_companies, email_patterns, industry_search

- `keyless` OpenAlex Institutions — https://api.openalex.org/institutions?search={query} (200, 548221B) Academic institutions search. Keyless.
- `keyless` Wikidata SPARQL (company search) — https://query.wikidata.org/sparql?query=SELECT%20?item%20?label%20WHERE%20{?item%20wdt:P31%20wd:Q4830453%3B%20rdfs:label%20?label.%20FILTER(CONTAINS(LCASE(?label),%20%22{query}%22))}%20LIMIT%2010 (200, 1024B) SPARQL endpoint for company search. Keyless.
- `keyless` RDAP Domain Lookup — https://rdap.org/domain/{domain} (200, 2440B) Domain registration data (registrar, dates, nameservers). Follows redirect. Keyless.
- `keyless` crt.sh Certificate Transparency — https://crt.sh/?q={domain}&output=json (200, 499539B) SSL certificates for domain; reveals subdomains. Keyless.

## The specification you must reproduce

### `the-companies-api--~count_companies`
- **Count companies** — `GET /count_companies`
- price: $0.0100 (fixed), category `company-enrichment`, tags `lead-generation`
- Count total companies in the database, optionally filtered by a query. Free endpoint. Returns the total count without an API key.
- input spec (ODP, verbatim):
```json
{
 "queryParams": {
  "additionalProperties": false,
  "type": "object",
  "properties": {
   "api_key": {
    "description": "API key for authentication.",
    "type": "string"
   },
   "query": {
    "description": "Filter query as a JSON array string. Pass '[]' or omit for unfiltered count.",
    "type": "string"
   }
  }
 }
}
```
### `the-companies-api--~enrich_company_from_domain`
- **Enrich company from domain** — `GET /enrich_company_from_domain`
- price: $0.0100 (fixed), category `company-enrichment`, tags `lead-generation`
- Enrich a company profile using its domain name. Returns 300+ data points including company details, socials, finances, locations, and descriptions. Works without an API key for select free-tier domains (e.g. microsoft.com); other domains require a valid API key passed via the api_key parameter.
- input spec (ODP, verbatim):
```json
{
 "queryParams": {
  "additionalProperties": false,
  "type": "object",
  "properties": {
   "api_key": {
    "description": "API key for authentication. Required for domains not in the free tier.",
    "type": "string"
   },
   "domain": {
    "description": "Company domain (e.g. microsoft.com).",
    "type": "string"
   }
  },
  "required": [
   "domain"
  ]
 }
}
```
### `the-companies-api--~fetch_company_context`
- **Get company context** — `GET /fetch_company_context`
- price: $0.0100 (fixed), category `company-enrichment`, tags `lead-generation`
- Fetch AI-generated company context and insights including ideated content, sources, and full company data. Ideated content covers about, customers, features, pricing, technologies, and more. Works without an API key for select free-tier domains (e.g. microsoft.com); other domains require a valid API key.
- input spec (ODP, verbatim):
```json
{
 "queryParams": {
  "additionalProperties": false,
  "type": "object",
  "properties": {
   "api_key": {
    "description": "API key for authentication. Required for domains not in the free tier.",
    "type": "string"
   },
   "domain": {
    "description": "Company domain (e.g. microsoft.com).",
    "type": "string"
   }
  },
  "required": [
   "domain"
  ]
 }
}
```
### `the-companies-api--~find_company_email_patterns`
- **Find company email patterns** — `GET /find_company_email_patterns`
- price: $0.0100 (fixed), category `company-enrichment`, tags `lead-generation`
- Find email patterns for a company showing the most common email format structures (e.g. firstname.lastname@company.com). Patterns use bracket notation: [F]=first name, [L]=last name, [F1]=first initial, [L1]=last initial. Works without an API key for select free-tier domains (e.g. microsoft.com); other domains require a valid API key.
- input spec (ODP, verbatim):
```json
{
 "queryParams": {
  "additionalProperties": false,
  "type": "object",
  "properties": {
   "api_key": {
    "description": "API key for authentication. Required for domains not in the free tier.",
    "type": "string"
   },
   "domain": {
    "description": "Company domain (e.g. microsoft.com).",
    "type": "string"
   }
  },
  "required": [
   "domain"
  ]
 }
}
```
### `the-companies-api--~search_companies`
- **Search companies** — `GET /search_companies`
- price: $0.0100 (fixed), category `company-enrichment`, tags `lead-generation`
- Search for companies using keywords. Returns paginated results with simplified company data including name, domain, industry, and logo. Free endpoint that does not require an API key. Supports keyword search against company names/domains and structured filter queries.
- input spec (ODP, verbatim):
```json
{
 "queryParams": {
  "additionalProperties": false,
  "type": "object",
  "properties": {
   "search": {
    "description": "Search keyword to match against company names and domains.",
    "type": "string"
   },
   "size": {
    "description": "Number of results per page.",
    "type": "integer"
   },
   "api_key": {
    "description": "API key for authentication.",
    "type": "string"
   },
   "query": {
    "description": "Filter query as a JSON array string (e.g. '[{\"attribute\":\"industry\",\"operator\":\"=\",\"value\":\"software-development\"}]').",
    "type": "string"
   },
   "page": {
    "description": "Page number for pagination.",
    "type": "integer"
   }
  }
 }
}
```
### `the-companies-api--~search_industries`
- **Search industries** — `GET /search_industries`
- price: $0.0100 (fixed), category `company-enrichment`, tags `lead-generation`
- Search for industries in the database. Returns industry labels and their company counts, useful for discovering industry keys to use as filters in search_companies. Each result includes a slug value suitable for use in structured filter queries.
- input spec (ODP, verbatim):
```json
{
 "queryParams": {
  "additionalProperties": false,
  "type": "object",
  "properties": {
   "search": {
    "description": "Search keyword to filter industries.",
    "type": "string"
   },
   "size": {
    "description": "Requested results per page. The API may return a different perPage value.",
    "type": "integer"
   },
   "page": {
    "description": "Page number for pagination.",
    "type": "integer"
   }
  }
 }
}
```
