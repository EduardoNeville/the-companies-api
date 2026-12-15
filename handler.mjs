// Native free handlers for the 6 paid the-companies-api endpoints. Each handler
// is one file under endpoints/; this module only wires them to catalog rows.
import countCompanies from './endpoints/count-companies.mjs';
import enrichCompany from './endpoints/enrich-company.mjs';
import companyContext from './endpoints/company-context.mjs';
import findEmailPatterns from './endpoints/email-patterns.mjs';
import searchCompanies from './endpoints/search-companies.mjs';
import searchIndustries from './endpoints/search-industries.mjs';

export const PROVIDER = {
  id: 'the-companies-api',
  name: 'The Companies API',
  description: 'Firmographic company data: domain enrichment, company search, industries and email patterns. Free stand-in assembled from keyless public sources.',
  url: 'https://www.thecompaniesapi.com',
  docs_url: 'https://www.thecompaniesapi.com/api',
};

// The paid API ignores this server; it is kept in the schema so the catalog's
// parameter names still match. The description says so instead of pretending.
const API_KEY = {
  type: 'string',
  description: 'Accepted for compatibility and ignored; this server never uses an API key.',
};

export const ENDPOINTS = [
  {
    id: 'the-companies-api--~count_companies',
    provider: 'the-companies-api',
    name: 'Count companies',
    description: 'Count total companies in the database, optionally filtered by a query. Free endpoint. Returns the total count without an API key.',
    price_micros: 0,
    category: 'company-enrichment',
    tags: ['free', 'no-markup', 'lead-generation'],
    handler: 'the-companies-api--~count_companies',
    input: {
      type: 'object',
      additionalProperties: false,
      properties: {
        api_key: API_KEY,
        query: {
          type: 'string',
          description: "Filter query as a JSON array string. Pass '[]' or omit for unfiltered count.",
        },
      },
    },
  },
  {
    id: 'the-companies-api--~enrich_company_from_domain',
    provider: 'the-companies-api',
    name: 'Enrich company from domain',
    description: 'Enrich a company profile using its domain name. Returns 300+ data points including company details, socials, finances, locations, and descriptions. Works without an API key for select free-tier domains (e.g. microsoft.com); other domains require a valid API key passed via the api_key parameter.',
    price_micros: 0,
    category: 'company-enrichment',
    tags: ['free', 'no-markup', 'lead-generation'],
    handler: 'the-companies-api--~enrich_company_from_domain',
    input: {
      type: 'object',
      additionalProperties: false,
      required: ['domain'],
      properties: {
        api_key: API_KEY,
        domain: { type: 'string', description: 'Company domain (e.g. microsoft.com).' },
      },
    },
  },
  {
    id: 'the-companies-api--~fetch_company_context',
    provider: 'the-companies-api',
    name: 'Get company context',
    description: 'Fetch AI-generated company context and insights including ideated content, sources, and full company data. Ideated content covers about, customers, features, pricing, technologies, and more. Works without an API key for select free-tier domains (e.g. microsoft.com); other domains require a valid API key.',
    price_micros: 0,
    category: 'company-enrichment',
    tags: ['free', 'no-markup', 'lead-generation'],
    handler: 'the-companies-api--~fetch_company_context',
    input: {
      type: 'object',
      additionalProperties: false,
      required: ['domain'],
      properties: {
        api_key: API_KEY,
        domain: { type: 'string', description: 'Company domain (e.g. microsoft.com).' },
      },
    },
  },
  {
    id: 'the-companies-api--~find_company_email_patterns',
    provider: 'the-companies-api',
    name: 'Find company email patterns',
    description: 'Find email patterns for a company showing the most common email format structures (e.g. firstname.lastname@company.com). Patterns use bracket notation: [F]=first name, [L]=last name, [F1]=first initial, [L1]=last initial. Works without an API key for select free-tier domains (e.g. microsoft.com); other domains require a valid API key.',
    price_micros: 0,
    category: 'company-enrichment',
    tags: ['free', 'no-markup', 'lead-generation'],
    handler: 'the-companies-api--~find_company_email_patterns',
    input: {
      type: 'object',
      additionalProperties: false,
      required: ['domain'],
      properties: {
        api_key: API_KEY,
        domain: { type: 'string', description: 'Company domain (e.g. microsoft.com).' },
      },
    },
  },
  {
    id: 'the-companies-api--~search_companies',
    provider: 'the-companies-api',
    name: 'Search companies',
    description: 'Search for companies using keywords. Returns paginated results with simplified company data including name, domain, industry, and logo. Free endpoint that does not require an API key. Supports keyword search against company names/domains and structured filter queries.',
    price_micros: 0,
    category: 'company-enrichment',
    tags: ['free', 'no-markup', 'lead-generation'],
    handler: 'the-companies-api--~search_companies',
    input: {
      type: 'object',
      additionalProperties: false,
      properties: {
        search: { type: 'string', description: 'Search keyword to match against company names and domains.' },
        size: { type: 'integer', description: 'Number of results per page.' },
        api_key: API_KEY,
        query: {
          type: 'string',
          description: 'Filter query as a JSON array string (e.g. \'[{"attribute":"industry","operator":"=","value":"software-development"}]\').',
        },
        page: { type: 'integer', description: 'Page number for pagination.' },
      },
    },
  },
  {
    id: 'the-companies-api--~search_industries',
    provider: 'the-companies-api',
    name: 'Search industries',
    description: 'Search for industries in the database. Returns industry labels and their company counts, useful for discovering industry keys to use as filters in search_companies. Each result includes a slug value suitable for use in structured filter queries.',
    price_micros: 0,
    category: 'company-enrichment',
    tags: ['free', 'no-markup', 'lead-generation'],
    handler: 'the-companies-api--~search_industries',
    input: {
      type: 'object',
      additionalProperties: false,
      properties: {
        search: { type: 'string', description: 'Search keyword to filter industries.' },
        size: { type: 'integer', description: 'Requested results per page. The API may return a different perPage value.' },
        page: { type: 'integer', description: 'Page number for pagination.' },
      },
    },
  },
];

export const HANDLERS = {
  'the-companies-api--~count_companies': countCompanies,
  'the-companies-api--~enrich_company_from_domain': enrichCompany,
  'the-companies-api--~fetch_company_context': companyContext,
  'the-companies-api--~find_company_email_patterns': findEmailPatterns,
  'the-companies-api--~search_companies': searchCompanies,
  'the-companies-api--~search_industries': searchIndustries,
};
