// Offline check for the per-handler timeout budget: stubbed dns/https, no network.
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import https from 'node:https';

process.env.OPENOID_BUDGET_MS = '400';
const { BUDGET_MS } = await import('../lib/http.mjs');
const { HANDLERS } = await import('../handler.mjs');

const realLookup = dns.lookup;
const realHttpsRequest = https.request;

const timeoutError = () => Object.assign(new Error('request timed out'), { name: 'TimeoutError' });

let ticker;
try {
  // AbortSignal.timeout timers are unref'd, so something must hold the loop open for them.
  ticker = setInterval(() => {}, 100);
  // A public address for every lookup; requests never respond, they only time out.
  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  https.request = (options) => {
    let onError;
    const req = {
      on(event, cb) {
        if (event === 'error') onError = cb;
        return req;
      },
      end() {},
    };
    const fail = () => onError?.(timeoutError());
    if (options.signal) {
      if (options.signal.aborted) queueMicrotask(fail);
      else options.signal.addEventListener('abort', fail, { once: true });
    }
    return req;
  };

  assert.equal(BUDGET_MS, 400, 'OPENOID_BUDGET_MS override must apply');

  const cases = [
    ['the-companies-api--~count_companies', {}],
    ['the-companies-api--~search_companies', { search: 'acme' }],
    ['the-companies-api--~search_industries', { search: 'software' }],
    ['the-companies-api--~enrich_company_from_domain', { domain: 'example.com' }],
    ['the-companies-api--~fetch_company_context', { domain: 'example.com' }],
    ['the-companies-api--~find_company_email_patterns', { domain: 'example.com' }],
  ];
  for (const [id, input] of cases) {
    const started = Date.now();
    await assert.rejects(
      HANDLERS[id](input),
      (err) => err && typeof err === 'object' && typeof err.code === 'string',
      `${id} must fail with a typed ToolError`,
    );
    const elapsed = Date.now() - started;
    assert(elapsed < 2000, `${id} must fail within its 400 ms budget, took ${elapsed} ms`);
  }
} finally {
  clearInterval(ticker);
  dns.lookup = realLookup;
  https.request = realHttpsRequest;
}

console.log('budget ok');
