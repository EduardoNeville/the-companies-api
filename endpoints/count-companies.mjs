import { budget, jsonDoc, ToolError } from '../lib/http.mjs';

// Verified keyless: api.thecompaniesapi.com answers this route anonymously.
const COUNT_URL = 'https://api.thecompaniesapi.com/v1/companies/count';

// Measured from the upstream `query.0.attribute` validation error.
const ATTRIBUTES = [
  'id', 'city.code', 'codeNaics', 'codeSic', 'continent.code', 'country.code', 'county.code',
  'domain', 'industries', 'industryMain', 'monthlyVisitors', 'revenue', 'socialNetworks',
  'socialNetworks.linkedinIdAlpha', 'state.code', 'stockExchanges', 'technologies',
  'technologyCategories', 'totalEmployees',
];
const OPERATORS = ['and', 'or'];
const SIGNS = ['equals', 'exactEquals', 'notEquals'];
// The catalog example uses { operator: '=', value }; the origin needs { operator, sign, values }.
const OPERATOR_ALIASES = { and: 'and', or: 'or', '=': 'equals', '!=': 'notEquals', equals: 'equals', exactEquals: 'exactEquals', notEquals: 'notEquals' };
const MAX_QUERY_CHARS = 2000;

// Upstream wants { attribute, operator, sign, values[] }; BRIEF documents the input only
// as "a JSON array string", so it is parsed and narrowed here.
function parseFilters(raw) {
  if (raw == null || String(raw).trim() === '') return [];
  const text = String(raw).trim();
  if (text.length > MAX_QUERY_CHARS) throw new ToolError('invalid_input', `query must be at most ${MAX_QUERY_CHARS} characters`);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ToolError('invalid_input', "query must be a JSON array string, e.g. '[]'");
  }
  if (!Array.isArray(parsed)) throw new ToolError('invalid_input', "query must be a JSON array string, e.g. '[]'");

  return parsed.map((item, i) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new ToolError('invalid_input', `query[${i}] must be an object { attribute, operator, sign, values }`);
    }
    if (!ATTRIBUTES.includes(item.attribute)) {
      throw new ToolError('invalid_input', `query[${i}].attribute "${item.attribute}" is not supported; allowed: ${ATTRIBUTES.join(', ')}`);
    }
    const mapped = item.operator == null ? null : OPERATOR_ALIASES[item.operator];
    if (item.operator != null && !mapped) {
      throw new ToolError('invalid_input', `query[${i}].operator "${item.operator}" is not supported; allowed: ${OPERATORS.join(', ')}, =, !=`);
    }
    const sign = item.sign ?? (mapped === 'and' || mapped === 'or' ? undefined : mapped);
    if (!SIGNS.includes(sign)) {
      throw new ToolError('invalid_input', `query[${i}].sign "${sign}" is not supported; allowed: ${SIGNS.join(', ')}`);
    }
    const values = Array.isArray(item.values) ? item.values : item.value != null ? [item.value] : null;
    if (!Array.isArray(values) || values.length === 0 || !values.every((v) => typeof v === 'string')) {
      throw new ToolError('invalid_input', `query[${i}].values must be a non-empty array of strings`);
    }
    return { attribute: item.attribute, operator: mapped === 'or' ? 'or' : 'and', sign, values };
  });
}

export default async function handler(input = {}) {
  const b = budget();
  const filters = parseFilters(input.query);
  const url = `${COUNT_URL}?query=${encodeURIComponent(JSON.stringify(filters))}`;
  const data = await jsonDoc(url, { timeoutMs: b.timeout(15_000) });
  if (!Number.isInteger(data?.count)) throw new ToolError('upstream_invalid', 'upstream did not return an integer count');
  return { count: data.count };
}
