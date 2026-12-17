// HTTP front for the free handlers. Node built-ins only: no framework, no deps.
import http from 'node:http';
import { PROVIDER, ENDPOINTS, HANDLERS } from './handler.mjs';
import { ToolError } from './lib/http.mjs';

const rawPort = process.env.PORT?.trim() ?? '';
const envPort = Number(rawPort);
const PORT = rawPort !== '' && Number.isInteger(envPort) && envPort >= 0 ? envPort : 8787;
const HOST = process.env.HOST || '0.0.0.0';
const MAX_BODY = 64 * 1024;
// A ToolError's code is an upstream fact; the HTTP status is our mapping of it.
const STATUS_BY_CODE = { invalid_input: 400, unknown_endpoint: 404, not_found: 404, rate_limited: 429 };

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const send = (res, status, body) => {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload) });
  res.end(payload);
};

function fail(res, status, code, message) {
  send(res, status, { ok: false, error: { code, message } });
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_BODY) {
        settled = true;
        reject(new HttpError(413, 'payload_too_large', `request body must be at most ${MAX_BODY} bytes`));
        req.resume(); // drain the rest so the socket stays usable
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new HttpError(400, 'invalid_json', 'request body must be valid JSON'));
      }
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

const schemaName = (id) => id.replace(/[^A-Za-z0-9]+/g, '_');

function openapi() {
  const schemas = Object.fromEntries(ENDPOINTS.map((endpoint) => [schemaName(endpoint.id), endpoint.input]));
  return {
    openapi: '3.0.3',
    info: { title: PROVIDER.name, version: '1.0.0', description: PROVIDER.description },
    servers: [{ url: '/' }],
    paths: {
      '/health': {
        get: {
          summary: 'Liveness probe',
          responses: { 200: { description: 'Service is up', content: { 'application/json': { schema: { type: 'object', properties: { ok: { type: 'boolean' }, service: { type: 'string' }, endpoints: { type: 'integer' } } } } } } },
        },
      },
      '/openapi.json': {
        get: { summary: 'This document', responses: { 200: { description: 'OpenAPI 3.0 document' } } },
      },
      '/v1/run': {
        post: {
          summary: 'Run one endpoint',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['endpoint'],
                  properties: {
                    endpoint: { type: 'string', enum: ENDPOINTS.map((e) => e.id) },
                    input: { type: 'object', additionalProperties: true },
                  },
                },
              },
            },
          },
          responses: { 200: { description: '{ ok: true, endpoint, data }' }, 400: { description: 'invalid_input or unknown_endpoint' }, 404: { description: 'not_found' }, 429: { description: 'rate_limited' }, 502: { description: 'upstream failure' } },
        },
      },
    },
    components: { schemas },
    'x-endpoints': ENDPOINTS.map((e) => ({ id: e.id, name: e.name, description: e.description, input: e.input })),
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || HOST}`);

  if (req.method === 'GET' && url.pathname === '/health') {
    return send(res, 200, { ok: true, service: 'the-companies-api', endpoints: ENDPOINTS.length });
  }
  if (req.method === 'GET' && url.pathname === '/openapi.json') {
    return send(res, 200, openapi());
  }
  if (req.method === 'POST' && url.pathname === '/v1/run') {
    let body;
    try {
      body = await readJson(req);
    } catch (err) {
      if (err instanceof HttpError) return fail(res, err.status, err.code, err.message);
      return fail(res, 400, 'invalid_json', 'request body must be valid JSON');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return fail(res, 400, 'invalid_input', 'body must be an object { endpoint, input }');
    }
    const { endpoint, input = {} } = body;
    if (typeof endpoint !== 'string') {
      return fail(res, 400, 'invalid_input', 'endpoint must be a string');
    }
    const handler = HANDLERS[endpoint];
    if (!handler) {
      return fail(res, 404, 'unknown_endpoint', `unknown endpoint: ${endpoint}`);
    }
    try {
      const data = await handler(input);
      return send(res, 200, { ok: true, endpoint, data });
    } catch (err) {
      if (err instanceof ToolError) {
        return fail(res, STATUS_BY_CODE[err.code] ?? 502, err.code, err.message);
      }
      return fail(res, 502, 'upstream_error', err?.message || 'upstream failure');
    }
  }
  return fail(res, 404, 'not_found', `no route for ${req.method} ${url.pathname}`);
});

server.listen(PORT, HOST, () => {
  const { address, port } = server.address();
  const host = address.includes(':') ? `[${address}]` : address;
  console.log(`the-companies-api listening on http://${host}:${port}`);
});
