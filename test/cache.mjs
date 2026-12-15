// Offline check for lib/cache.mjs: LRU eviction order and single-flight coalescing.
import assert from 'node:assert/strict';
import { lruCache, singleFlight } from '../lib/cache.mjs';

// LRU: evicts the least recently used key, and a read refreshes recency.
const lru = lruCache(2);
lru.set('a', 1);
lru.set('b', 2);
assert.equal(lru.get('a'), 1); // 'b' is now the oldest
lru.set('c', 3);
assert.equal(lru.get('b'), undefined);
assert.equal(lru.get('a'), 1);
assert.equal(lru.get('c'), 3);

// Single-flight: concurrent callers for one key share a single run...
let calls = 0;
const coalesce = singleFlight();
const work = () => new Promise((resolve) => setTimeout(() => resolve(++calls), 10));
const [x, y] = await Promise.all([coalesce('k', work), coalesce('k', work)]);
assert.equal(calls, 1);
assert.equal(x, 1);
assert.equal(y, 1);

// ...and a rejected run is dropped so the next caller retries.
let attempts = 0;
const retry = singleFlight();
const boom = async () => {
  attempts++;
  if (attempts === 1) throw new Error('upstream down');
  return 'ok';
};
await assert.rejects(retry('k', boom), /upstream down/);
assert.equal(await retry('k', boom), 'ok');

console.log('cache ok');
