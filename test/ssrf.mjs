// Offline check for the SSRF guard in lib/http.mjs: stubbed dns.lookup, no network.
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import https from 'node:https';
import { assertPublicUrl, fetchDoc } from '../lib/http.mjs';

const realLookup = dns.lookup;
const realHttpsRequest = https.request;

function fakeResponse(statusCode, headers, text) {
  return {
    statusCode,
    headers,
    destroy() {},
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(text);
    },
  };
}

try {
  // A public address is allowed.
  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  const allowed = await assertPublicUrl('https://public.test/page');
  assert.equal(allowed.hostname, 'public.test');

  // Private / loopback / link-local / metadata addresses are rejected.
  for (const address of ['10.0.0.5', '172.16.1.1', '192.168.1.1', '127.0.0.1', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', '::ffff:10.0.0.5', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '::c0a8:101', '::ffff:a00:5', '64:ff9b::7f00:1', '64:ff9b::a00:5', '2002:7f00:1::', 'ff02::1', 'fec0::1', 'febf::1', 'fc00::1', 'fd12::1']) {
    dns.lookup = async () => [{ address, family: address.includes('.') ? 4 : 6 }];
    await assert.rejects(
      assertPublicUrl('https://private.test/'),
      (err) => err.code === 'blocked_target',
      `expected ${address} to be blocked`,
    );
  }

  // A literal private IP is blocked without touching DNS.
  dns.lookup = async () => { throw new Error('lookup must not run for IP literals'); };
  await assert.rejects(assertPublicUrl('http://127.0.0.1/'), (err) => err.code === 'blocked_target');
  await assert.rejects(assertPublicUrl('http://[::1]/'), (err) => err.code === 'blocked_target');
  await assert.rejects(assertPublicUrl('http://[::ffff:127.0.0.1]/'), (err) => err.code === 'blocked_target');
  await assert.rejects(assertPublicUrl('http://[::ffff:a9fe:a9fe]/'), (err) => err.code === 'blocked_target');
  await assert.rejects(assertPublicUrl('http://[::c0a8:101]/'), (err) => err.code === 'blocked_target');
  await assert.rejects(assertPublicUrl('http://[64:ff9b::a00:5]/'), (err) => err.code === 'blocked_target');

  // A public IPv6 literal is allowed without touching DNS.
  const pub = await assertPublicUrl('http://[2606:4700:4700::1111]/');
  assert.equal(pub.hostname, '[2606:4700:4700::1111]');

  // Rebinding: a resolver that returns a public address first and a private one
  // afterwards must be consulted exactly once, and the connection must be pinned
  // to the address that was validated, not to a second resolution.
  let lookups = 0;
  dns.lookup = async () => {
    lookups++;
    return lookups === 1 ? [{ address: '93.184.216.34', family: 4 }] : [{ address: '127.0.0.1', family: 4 }];
  };
  let captured;
  https.request = (options, cb) => {
    captured = options;
    const req = {
      on() { return req; },
      end() {
        queueMicrotask(() => cb(fakeResponse(200, { 'content-type': 'text/plain' }, 'pinned body')));
      },
    };
    return req;
  };
  const doc = await fetchDoc('https://rebind.test/hello?x=1', { timeoutMs: 1000 });
  assert.equal(doc.text, 'pinned body');
  assert.equal(doc.status, 200);
  assert.equal(lookups, 1, 'dns.lookup must be called once');
  assert.equal(captured.servername, 'rebind.test', 'TLS SNI must keep the original hostname');
  assert.equal(captured.headers.host, 'rebind.test', 'Host header must keep the original hostname');
  assert.equal(captured.path, '/hello?x=1');
  const pinned = await new Promise((resolve, reject) => {
    captured.lookup('rebind.test', { all: true }, (err, addrs) => (err ? reject(err) : resolve(addrs)));
  });
  assert.equal(pinned[0].address, '93.184.216.34', 'the pinned lookup must return the validated address');
  assert.equal(lookups, 1, 'the pinned lookup must not re-resolve');

  // A redirect to a private target is re-validated and rejected.
  const asked = [];
  dns.lookup = async (host) => {
    asked.push(host);
    return host === 'redirect.test'
      ? [{ address: '93.184.216.34', family: 4 }]
      : [{ address: '10.0.0.9', family: 4 }];
  };
  https.request = (options, cb) => {
    const req = {
      on() { return req; },
      end() {
        queueMicrotask(() => cb(fakeResponse(302, { location: 'https://internal.test/secret' }, '')));
      },
    };
    return req;
  };
  await assert.rejects(fetchDoc('https://redirect.test/', { timeoutMs: 1000 }), (err) => err.code === 'blocked_target');
  assert.deepEqual(asked, ['redirect.test', 'internal.test']);

  // Non-2xx bodies still map to the documented error codes.
  dns.lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  https.request = (options, cb) => {
    const req = {
      on() { return req; },
      end() {
        queueMicrotask(() => cb(fakeResponse(404, { 'content-type': 'text/plain' }, 'nope')));
      },
    };
    return req;
  };
  await assert.rejects(fetchDoc('https://missing.test/', { timeoutMs: 1000 }), (err) => err.code === 'not_found');

  // An upstream HTML error page must never be quoted in the ToolError.
  const stubFetch = (statusCode, headers, text) => {
    https.request = (options, cb) => {
      const req = {
        on() { return req; },
        end() {
          queueMicrotask(() => cb(fakeResponse(statusCode, headers, text)));
        },
      };
      return req;
    };
  };
  stubFetch(500, { 'content-type': 'text/html' }, '<html><body>secret upstream <b>page</b></body></html>');
  await assert.rejects(fetchDoc('https://err.test/', { timeoutMs: 1000 }), (err) => {
    const details = JSON.stringify(err.details ?? {});
    assert.equal(err.code, 'upstream_error');
    assert.ok(!err.message.includes('<') && !details.includes('<'), 'no markup in the error');
    assert.ok(!err.message.includes('secret upstream') && !details.includes('secret upstream'));
    assert.ok(!/<html/i.test(err.message) && !/<html/i.test(details));
    return true;
  });

  // Plain-text upstream diagnostics are still preserved.
  stubFetch(502, { 'content-type': 'text/plain' }, 'bad gateway');
  await assert.rejects(
    fetchDoc('https://gateway.test/', { timeoutMs: 1000 }),
    (err) => err.message.includes('bad gateway'),
  );

  // Markup without an HTML content-type is dropped too.
  stubFetch(500, { 'content-type': 'text/plain' }, '<html>oops</html>');
  await assert.rejects(
    fetchDoc('https://sneaky.test/', { timeoutMs: 1000 }),
    (err) => !err.message.includes('<') && !JSON.stringify(err.details ?? {}).includes('<'),
  );
} finally {
  dns.lookup = realLookup;
  https.request = realHttpsRequest;
}

console.log('ssrf ok');
