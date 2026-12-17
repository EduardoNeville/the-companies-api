// Offline HTTP contract check: spawns server.mjs on an ephemeral port. No live network.
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HANDLERS } from '../handler.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['server.mjs'], {
      cwd: ROOT,
      env: { ...process.env, PORT: '0', HOST: '127.0.0.1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`server did not listen within 5s\nstdout:\n${stdout}\nstderr:\n${stderr}`));
    }, 5000);
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      const match = stdout.match(/listening on http:\/\/[^:\s]+:(\d+)/);
      if (match && !settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ child, port: Number(match[1]), stderr: () => stderr });
      }
    });
    child.on('exit', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`server exited before listening (code=${code} signal=${signal})\nstderr:\n${stderr}`));
    });
  });
}

const { child, port, stderr } = await startServer();
const base = `http://127.0.0.1:${port}`;

async function request(pathname, { method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(`${base}${pathname}`, { method, headers, body });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`${method} ${pathname} returned non-JSON (${res.status}): ${text}`);
  }
  return { status: res.status, headers: res.headers, body: json };
}

// Early 413 rejection can close the socket while fetch is still writing; raw http is tolerant.
function postRaw(pathname, body) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      `${base}${pathname}`,
      { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

function assertError(body, code) {
  assert.equal(body.ok, false, 'failure envelope must have ok:false');
  assert.equal(typeof body.error?.code, 'string');
  assert.equal(typeof body.error?.message, 'string');
  assert.equal(body.error.code, code);
  assert.ok(body.error.message.length > 0, `error.message for ${code} must be non-empty`);
}

async function expectRunError(payload, status, code) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const res = await request('/v1/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  assert.equal(res.status, status, `POST /v1/run ${body.slice(0, 80)} -> ${res.status}`);
  assertError(res.body, code);
  return res.body;
}

try {
  // a. liveness probe
  const health = await request('/health');
  assert.equal(health.status, 200);
  assert.match(health.headers.get('content-type') ?? '', /^application\/json/);
  assert.deepEqual(health.body, { ok: true, service: 'the-companies-api', endpoints: 6 });

  // b. OpenAPI document matches the registry
  const spec = (await request('/openapi.json')).body;
  assert.equal(spec.openapi, '3.0.3');
  for (const route of ['/health', '/openapi.json', '/v1/run']) assert.ok(spec.paths?.[route], `paths must include ${route}`);
  assert.ok(Array.isArray(spec['x-endpoints']));
  const endpointIds = spec['x-endpoints'].map((e) => e.id);
  assert.equal(Object.keys(HANDLERS).length, 6);
  assert.deepEqual(endpointIds, Object.keys(HANDLERS));
  const schemas = spec.components?.schemas ?? {};
  assert.equal(Object.keys(schemas).length, 6);
  for (const endpoint of spec['x-endpoints']) {
    assert.equal(endpoint.input?.type, 'object', `${endpoint.id} input must be an object schema`);
    const schemaKey = endpoint.id.replace(/[^A-Za-z0-9]+/g, '_');
    assert.equal(schemas[schemaKey]?.type, 'object', `components.schemas.${schemaKey} must exist and be an object`);
  }
  assert.ok(typeof spec.info?.title === 'string' && spec.info.title.length > 0);

  // c. unknown endpoint
  await expectRunError({ endpoint: 'the-companies-api--~nope', input: {} }, 404, 'unknown_endpoint');

  // d. malformed JSON body
  await expectRunError('{', 400, 'invalid_json');

  // e. malformed envelope bodies
  await expectRunError('[]', 400, 'invalid_input');
  await expectRunError({ endpoint: 123 }, 400, 'invalid_input');
  await expectRunError({}, 400, 'invalid_input');

  // f. handler validation errors are typed and never leak HTML (no upstream call)
  const validationCases = [
    { endpoint: 'the-companies-api--~count_companies', input: { query: 'not-json' } },
    { endpoint: 'the-companies-api--~enrich_company_from_domain', input: {} },
  ];
  for (const payload of validationCases) {
    const { error } = await expectRunError(payload, 400, 'invalid_input');
    assert.ok(!/<html/i.test(error.message), `error.message must not contain HTML: ${error.message}`);
  }

  // g. body over 64 KB
  const big = await postRaw('/v1/run', 'x'.repeat(70 * 1024));
  assert.equal(big.status, 413);
  assertError(big.body, 'payload_too_large');

  // h. unknown route / method
  const getRun = await request('/v1/run');
  assert.equal(getRun.status, 404);
  assertError(getRun.body, 'not_found');
  const noRoute = await request('/nope', { method: 'POST' });
  assert.equal(noRoute.status, 404);
  assertError(noRoute.body, 'not_found');

  console.log('contract ok');
} catch (err) {
  err.message = `${err.message}\n--- server stderr ---\n${stderr()}`;
  throw err;
} finally {
  if (child.exitCode === null && child.signalCode === null) {
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await exited;
  }
}
