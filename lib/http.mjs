// Vendored from ~/projects/openoid/src/tools.mjs (same guards, no npm deps) so
// this repo can be served without the openoid workspace on disk.
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';

const UA = 'OpenoidBot/0.1 (+https://openoid.eduardoneville.com)';
const MAX_BYTES = 2_000_000;
const MAX_REDIRECTS = 5;

export class ToolError extends Error {
  constructor(code, message, details) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

// ---------------------------------------------------------------- SSRF guard
function isPrivateIp(ip) {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;              // link-local + cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;     // CGNAT
    if (a === 192 && b === 0) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a >= 224) return true;                             // multicast + reserved
    return false;
  }
  const low = ip.toLowerCase();
  if (low === '::1' || low === '::') return true;
  const dotted = low.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return isPrivateIp(dotted[1]); // any IPv6 ending in a dotted quad
  const h = expandHextets(low);
  const first = parseInt(h[0], 16);
  if ((first & 0xff00) === 0xff00) return true;            // ff00::/8 multicast
  if ((first & 0xffc0) === 0xfe80) return true;            // fe80::/10 link-local
  if ((first & 0xffc0) === 0xfec0) return true;            // fec0::/10 site-local
  if ((first & 0xfe00) === 0xfc00) return true;            // fc00::/7 unique-local
  if (h.slice(0, 5).every((x) => x === '0') && h[5] === 'ffff') return isPrivateIp(v4FromHextets(h[6], h[7]));
  if (h.slice(0, 6).every((x) => x === '0')) return isPrivateIp(v4FromHextets(h[6], h[7])); // IPv4-compatible ::/96
  if (h.slice(0, 6).join(':') === '64:ff9b:0:0:0:0') return isPrivateIp(v4FromHextets(h[6], h[7]));
  if (h[0] === '2002') return isPrivateIp(v4FromHextets(h[1], h[2]));
  return false;
}

function expandHextets(ip) {
  const [head, tail] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const fill = ip.includes('::') ? 8 - left.length - right.length : 0;
  return [...left, ...Array(fill).fill('0'), ...right];
}

function v4FromHextets(hi, lo) {
  const h = parseInt(hi, 16);
  const l = parseInt(lo, 16);
  return `${h >> 8}.${h & 0xff}.${l >> 8}.${l & 0xff}`;
}

// Invariant: resolve the host once, reject private addresses, then connect to the
// pinned address; every redirect hop is resolved and pinned again by the same path.
async function resolvePinned(raw) {
  let u;
  try {
    u = new URL(String(raw));
  } catch {
    throw new ToolError('invalid_input', 'url must be an absolute http(s) URL');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new ToolError('invalid_input', 'only http and https are allowed');
  if (u.username || u.password) throw new ToolError('invalid_input', 'credentials in the URL are not allowed');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  // One retry: a transient resolver blip should not turn a valid smoke run red.
  const lookup = () => dns.lookup(host, { all: true });
  const addrs = isIP(host) ? [{ address: host }] : await lookup().catch(() => new Promise((r) => setTimeout(r, 250)).then(lookup)).catch(() => {
    throw new ToolError('dns_failure', `cannot resolve ${host}`);
  });
  if (!addrs.length) throw new ToolError('dns_failure', `cannot resolve ${host}`);
  for (const a of addrs) {
    if (isPrivateIp(a.address)) throw new ToolError('blocked_target', `refusing to fetch private address ${a.address}`);
  }
  return { url: u, host, address: addrs[0].address };
}

export async function assertPublicUrl(raw) {
  return (await resolvePinned(raw)).url;
}

function requestPinned({ url, host, address }, { accept, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const isHttps = url.protocol === 'https:';
    const family = isIP(address);
    const lookup = (hostname, options, cb) => {
      if (options?.all) cb(null, [{ address, family }]);
      else cb(null, address, family);
    };
    const options = {
      protocol: url.protocol,
      hostname: isIP(host) ? host : url.hostname,
      port: url.port || (isHttps ? 443 : 80),
      path: `${url.pathname}${url.search}`,
      method: 'GET',
      headers: { 'user-agent': UA, accept, host: url.host },
      lookup, // never re-resolves: the connection goes to the address validated above
      signal: AbortSignal.timeout(timeoutMs),
    };
    // SNI and certificate validation still match the original hostname, not the IP.
    if (isHttps && !isIP(host)) options.servername = host;
    const req = (isHttps ? https : http).request(options, (res) => {
      resolve({ statusCode: res.statusCode, headers: res.headers, body: res });
    });
    req.on('error', reject);
    req.end();
  });
}

async function readCapped(stream, maxBytes) {
  let bytes = 0;
  const chunks = [];
  for await (const chunk of stream) {
    bytes += chunk.length;
    if (bytes > maxBytes) {
      chunks.push(Buffer.from(chunk).subarray(0, Math.max(0, chunk.length - (bytes - maxBytes))));
      stream.destroy();
      return { buf: Buffer.concat(chunks), truncated: true };
    }
    chunks.push(Buffer.from(chunk));
  }
  return { buf: Buffer.concat(chunks), truncated: false };
}

// The gateway abandons a backend call at 25 s; handlers give up well before that.
// Tests shrink OPENOID_BUDGET_MS to exercise the cap offline.
export const BUDGET_MS = Number(process.env.OPENOID_BUDGET_MS) || 18_000;
export function budget(ms = BUDGET_MS) {
  const end = Date.now() + ms;
  const remaining = () => end - Date.now();
  return { remaining, timeout: (want) => Math.min(want, Math.max(1, remaining())) };
}

export async function fetchDoc(rawUrl, { maxBytes = MAX_BYTES, timeoutMs = 12_000, accept = 'text/html,*/*' } = {}) {
  const started = Date.now();
  const deadline = started + timeoutMs;
  let current = rawUrl;
  let url;
  let res;
  for (let hops = 0; ; hops++) {
    const pinned = await resolvePinned(current);
    url = pinned.url;
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new ToolError('fetch_failure', 'TimeoutError: request timed out');
    res = await requestPinned(pinned, { accept, timeoutMs: remaining }).catch((err) => {
      throw new ToolError('fetch_failure', `${err.name}: ${err.message}`);
    });
    const location = res.headers.location;
    if (!location || ![301, 302, 303, 307, 308].includes(res.statusCode)) break;
    res.body.destroy();
    if (hops >= MAX_REDIRECTS) throw new ToolError('fetch_failure', 'too many redirects');
    current = new URL(location, url).href;
  }
  const { buf, truncated } = await readCapped(res.body, maxBytes);
  const headers = Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : v]));
  const status = res.statusCode;

  // A non-2xx body is never data. Without this, an upstream 404/429/500 envelope
  // was parsed into a "successful" empty payload, and `run()` recorded it as ok.
  if (status >= 400) {
    const rawHead = buf.toString('utf8').replace(/\s+/g, ' ').trim().slice(0, 200);
    const looksHtml = /html/i.test(headers['content-type'] || '') || /^</.test(rawHead);
    const head = looksHtml ? '' : rawHead; // never quote an upstream HTML page in an error
    const code = status === 404 ? 'not_found'
      : status === 429 ? 'rate_limited'
      : status === 401 || status === 403 ? 'upstream_forbidden'
      : 'upstream_error';
    throw new ToolError(code, `upstream responded ${status}${head ? `: ${head}` : ''}`, { status, body: head });
  }

  return {
    finalUrl: url.href,
    status,
    contentType: headers['content-type'] || '',
    headers,
    text: buf.toString('utf8'),
    bytes: buf.length,
    truncated,
    elapsedMs: Date.now() - started,
  };
}

export async function jsonDoc(url, opts = {}) {
  const doc = await fetchDoc(url, { accept: 'application/json', ...opts });
  try {
    return JSON.parse(doc.text);
  } catch {
    throw new ToolError('upstream_invalid', 'upstream returned a non-JSON body');
  }
}

export const slug = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// ---------------------------------------------------------------- text utils
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '-', ndash: '-', hellip: '...', rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"', copy: '(c)', reg: '(r)', trade: '(tm)' };

function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeChar(parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}

function safeChar(code) {
  try { return String.fromCodePoint(code); } catch { return ''; }
}

export function htmlToText(html) {
  return decodeEntities(
    String(html)
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|section|article|li|tr|h[1-6]|header|footer|nav|blockquote|pre)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .split('\n')
    .map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}
