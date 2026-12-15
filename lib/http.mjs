// Vendored from ~/projects/openoid/src/tools.mjs (same guards, no npm deps) so
// this repo can be served without the openoid workspace on disk.
import dns from 'node:dns/promises';
import { isIP } from 'node:net';

const UA = 'OpenoidBot/0.1 (+https://openoid.eduardoneville.com)';
const MAX_BYTES = 2_000_000;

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
  if (low.startsWith('fe80') || low.startsWith('fc') || low.startsWith('fd')) return true;
  const mapped = low.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIp(mapped[1]);
  return false;
}

export async function assertPublicUrl(raw) {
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
    // shortcut: DNS-rebinding TOCTOU remains (resolve here, fetch by name again).
    // Upgrade to an IP-pinned dispatcher before exposing this instance off-tailnet.
    if (isPrivateIp(a.address)) throw new ToolError('blocked_target', `refusing to fetch private address ${a.address}`);
  }
  return u;
}

async function readCapped(res, maxBytes) {
  let bytes = 0;
  const chunks = [];
  if (res.body) {
    for await (const chunk of res.body) {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        chunks.push(Buffer.from(chunk).subarray(0, Math.max(0, chunk.length - (bytes - maxBytes))));
        return { buf: Buffer.concat(chunks), truncated: true };
      }
      chunks.push(Buffer.from(chunk));
    }
  }
  return { buf: Buffer.concat(chunks), truncated: false };
}

export async function fetchDoc(rawUrl, { maxBytes = MAX_BYTES, timeoutMs = 12_000, accept = 'text/html,*/*' } = {}) {
  const url = await assertPublicUrl(rawUrl);
  const started = Date.now();
  const res = await fetch(url, {
    redirect: 'follow',
    headers: { 'user-agent': UA, accept },
    signal: AbortSignal.timeout(timeoutMs),
  }).catch((err) => {
    throw new ToolError('fetch_failure', `${err.name}: ${err.message}`);
  });
  const { buf, truncated } = await readCapped(res, maxBytes);
  const headers = Object.fromEntries(res.headers);

  // A non-2xx body is never data. Without this, an upstream 404/429/500 envelope
  // was parsed into a "successful" empty payload, and `run()` recorded it as ok.
  if (res.status >= 400) {
    const head = buf.toString('utf8').replace(/\s+/g, ' ').trim().slice(0, 200);
    const code = res.status === 404 ? 'not_found'
      : res.status === 429 ? 'rate_limited'
      : res.status === 401 || res.status === 403 ? 'upstream_forbidden'
      : 'upstream_error';
    throw new ToolError(code, `upstream responded ${res.status}${head ? `: ${head}` : ''}`, { status: res.status, body: head });
  }

  return {
    finalUrl: res.url || url.href,
    status: res.status,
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
