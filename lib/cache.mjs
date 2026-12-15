// Bounded in-process cache + request coalescing for the per-key fetch handlers.

// Map insertion order is recency order: `get` re-inserts the hit, `set` evicts the
// oldest key once the map is over `max` entries.
export function lruCache(max) {
  const map = new Map();
  return {
    get(key) {
      if (!map.has(key)) return undefined;
      const value = map.get(key);
      map.delete(key);
      map.set(key, value);
      return value;
    },
    set(key, value) {
      map.delete(key);
      map.set(key, value);
      if (map.size > max) map.delete(map.keys().next().value);
    },
  };
}

// Concurrent callers for the same key share one in-flight promise. The entry is
// dropped as soon as it settles, so a failed fetch is retried by the next caller.
export function singleFlight() {
  const inflight = new Map();
  return (key, run) => {
    const pending = inflight.get(key);
    if (pending) return pending;
    const promise = Promise.resolve().then(run);
    inflight.set(key, promise);
    const clear = () => {
      if (inflight.get(key) === promise) inflight.delete(key);
    };
    promise.then(clear, clear);
    return promise;
  };
}
