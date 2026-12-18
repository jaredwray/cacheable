import type { CacheInstance } from "./types.js";

let count = 0;

/**
 * Put a cache behind an object that has the same properties for each library.
 *
 * The JavaScript engine optimizes a method call for the object types that the call saw before.
 * If all libraries use the same call, the first library gets a faster result than the last library.
 * To prevent this, the function compiles new call functions for each cache.
 * @param cache The cache from the adapter.
 * @returns The object that the scenarios call.
 */
export function isolate(cache: CacheInstance): CacheInstance {
	// A different comment in each source text prevents the reuse of compiled code.
	const source = `// @cacheable/benchmark cache ${count++}
return {
	get: (key) => cache.get(key),
	set: (key, value) => cache.set(key, value),
	setWithTtl: cache.setWithTtl ? (key, value, ttl) => cache.setWithTtl(key, value, ttl) : undefined,
	delete: cache.delete ? (key) => cache.delete(key) : undefined,
	has: cache.has ? (key) => cache.has(key) : undefined,
	clear: cache.clear ? () => cache.clear() : undefined,
	close: cache.close ? () => cache.close() : undefined,
};`;

	try {
		return new Function("cache", source)(cache) as CacheInstance;
	} catch {
		// The runtime does not permit code generation from strings. Use the cache directly.
		return cache;
	}
}
