import { HashAlgorithm } from "@cacheable/utils";
import { describe, expect, test } from "vitest";
import { CacheableMemory } from "../src/index.js";

describe("store hash setters", () => {
	test("storeHashAlgorithm clears old entries", () => {
		const cache = new CacheableMemory();
		for (const key of ["a", "b", "c", "d", "e", "f", "g", "h"])
			cache.set(key, key);
		cache.storeHashAlgorithm = HashAlgorithm.FNV1;
		expect(cache.get("a")).toBeUndefined();
		cache.set("a", "A");
		expect(cache.size).toBe(1);
		expect([...cache.keys]).toEqual(["a"]);
	});

	test("storeHashSize clears the LRU list", () => {
		const cache = new CacheableMemory({ lruSize: 2 });
		cache.set("a", 1);
		cache.set("b", 2);
		cache.storeHashSize = 4;
		cache.set("a", 10);
		cache.set("c", 3);
		expect([...cache.keys].sort()).toEqual(["a", "c"]);
	});

	test("storeHashAlgorithm resets stats when stats are enabled", () => {
		const cache = new CacheableMemory({ stats: true });
		cache.set("a", 1);
		cache.set("b", 2);
		expect(cache.stats.count).toBe(2);
		cache.storeHashAlgorithm = HashAlgorithm.FNV1;
		expect(cache.size).toBe(0);
		expect(cache.stats.count).toBe(0);
		expect(cache.stats.ksize).toBe(0);
		expect(cache.stats.vsize).toBe(0);
	});
});
