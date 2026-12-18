import { describe, expect, test } from "vitest";
import { defineAdapter, mapAdapter } from "../src/adapter.js";
import { runSuite } from "../src/runner.js";
import { lruSuite } from "../src/suites/lru.js";
import {
	ReferenceLru,
	referenceLruAdapter,
} from "../src/suites/reference-lru.js";
import type { CacheAdapter } from "../src/types.js";
import { calls, fast, recordingLru } from "./helpers.js";

const MAX_SIZE = 20;

async function runScenario(name: string) {
	const adapter = recordingLru("recorded");
	const suite = lruSuite({ maxSize: MAX_SIZE, traceLength: 10 });
	const result = await runSuite(suite, [adapter.adapter], {
		...fast,
		minSamples: 12,
		scenarios: [name],
	});
	// Instance 0 is the cache of the adapter probe. Instance 1 is the cache of the scenario.
	// The caches after that are the caches of the checks.
	const ops = adapter.ops.filter((op) => op.instance === 1);
	return { ops, result, workload: suite.workload };
}

/** A cache that evicts the oldest write. A read has no effect on the eviction. */
const fifoAdapter: CacheAdapter = defineAdapter({
	name: "fifo",
	create: ({ maxSize = Number.POSITIVE_INFINITY }) => {
		const store = new Map<string, unknown>();
		return {
			get: (key) => store.get(key),
			set: (key, value) => {
				if (!store.has(key) && store.size >= maxSize) {
					store.delete(store.keys().next().value as string);
				}

				store.set(key, value);
			},
		};
	},
});

/**
 * A cache with two generations. It moves all items to the old generation when the
 * new generation is full, and it discards the old generation at that time.
 */
const twoGenerationAdapter: CacheAdapter = defineAdapter({
	name: "two generations",
	create: ({ maxSize = Number.POSITIVE_INFINITY }) => {
		let recent = new Map<string, unknown>();
		let old = new Map<string, unknown>();
		const write = (key: string, value: unknown) => {
			recent.set(key, value);
			if (recent.size >= maxSize) {
				old = recent;
				recent = new Map();
			}
		};

		return {
			get: (key) => {
				if (recent.has(key)) {
					return recent.get(key);
				}

				const value = old.get(key);
				if (value !== undefined) {
					old.delete(key);
					write(key, value);
				}

				return value;
			},
			set: (key, value) => {
				if (recent.has(key)) {
					recent.set(key, value);
				} else {
					write(key, value);
				}
			},
			has: (key) => recent.has(key) || old.has(key),
		};
	},
});

/** A cache that returns promises and `null` for a key that it does not have. */
const asyncNullAdapter: CacheAdapter = defineAdapter({
	name: "async lru",
	create: ({ maxSize }) => {
		const store = new ReferenceLru(maxSize);
		return {
			get: async (key) => store.get(key) ?? null,
			set: async (key, value) => store.set(key, value),
		};
	},
});

describe("lruSuite scenarios", () => {
	test("has the scenarios in the documented sequence and gives the size limit to the caches", () => {
		const suite = lruSuite();

		expect(suite.scenarios.map((scenario) => scenario.name)).toEqual([
			"set (under capacity)",
			"set (evicting)",
			"get (hit, full)",
			"mixed 80/20",
		]);
		expect(suite.maxSize).toBe(10_000);
		expect(suite.workload.size).toBe(100_000);
		expect(suite.parameters).toEqual({ zipfSkew: 0.99 });
	});

	test("set (under capacity) writes new keys and never fills the cache", async () => {
		const { ops } = await runScenario("set (under capacity)");
		const sets = calls(ops, "set");

		expect(sets.length).toBeGreaterThanOrEqual(120);
		expect(
			sets.filter((op) => op.present || (op.size ?? 0) >= MAX_SIZE),
		).toEqual([]);
	});

	test("set (evicting) writes only new keys to a full cache", async () => {
		const { ops } = await runScenario("set (evicting)");
		const measured = calls(ops, "set").slice(MAX_SIZE);

		expect(measured.length).toBeGreaterThanOrEqual(120);
		expect(measured.filter((op) => op.present || op.size !== MAX_SIZE)).toEqual(
			[],
		);
	});

	test("get (hit, full) reads only keys that are in a full cache", async () => {
		const { ops } = await runScenario("get (hit, full)");
		const gets = calls(ops, "get");

		expect(calls(ops, "set")).toHaveLength(MAX_SIZE);
		expect(gets.length).toBeGreaterThanOrEqual(120);
		expect(gets.filter((op) => !op.present)).toEqual([]);
		expect(new Set(gets.map((op) => op.key)).size).toBeGreaterThan(
			MAX_SIZE / 2,
		);
	});

	test("mixed 80/20 reads keys in and not in the cache, and its writes evict items", async () => {
		const { ops } = await runScenario("mixed 80/20");
		const gets = calls(ops, "get");
		const writes = calls(ops, "set").slice(MAX_SIZE);
		const writeShare = writes.length / (writes.length + gets.length);

		expect(gets.some((op) => op.present)).toBe(true);
		expect(gets.some((op) => !op.present)).toBe(true);
		expect(writes.some((op) => !op.present && op.size === MAX_SIZE)).toBe(true);
		expect(writeShare).toBeGreaterThan(0.1);
		expect(writeShare).toBeLessThan(0.3);
	});

	test.each([
		[{ maxSize: 1 }, '"maxSize" must be an integer of 2 or more'],
		[{ maxSize: 2.5 }, '"maxSize" must be an integer of 2 or more'],
		[{ keyspaceFactor: 2 }, '"keyspaceFactor" must be an integer of 3 or more'],
	])("rejects the options %j", (options, message) => {
		expect(() => lruSuite(options)).toThrow(message);
	});
});

describe("lruSuite checks", () => {
	const check = async (adapter: CacheAdapter) => {
		const result = await runSuite(
			lruSuite({ maxSize: MAX_SIZE, traceLength: 4000 }),
			[adapter],
			{ ...fast, scenarios: ["get (hit, full)"] },
		);
		return result.checks?.rows[0];
	};

	test("an exact LRU cache holds the limit, keeps a key that was read, and has the exact hit rate", async () => {
		const row = await check(referenceLruAdapter);

		expect(row?.error).toBeUndefined();
		expect(row?.values).toEqual({
			"items held": MAX_SIZE,
			"get promotes": "yes",
			"hit rate": expect.stringMatching(/^\d+\.\d%$/),
			"vs exact LRU": "0.0 pts",
		});
		// The Zipf workload makes the hit rate much larger than the cache share of the keys (10%).
		expect(
			Number.parseFloat(row?.values["hit rate"] as string),
		).toBeGreaterThan(30);
	});

	test("a cache that evicts in write sequence does not keep a key that was read", async () => {
		const row = await check(fifoAdapter);

		expect(row?.values["items held"]).toBe(MAX_SIZE);
		expect(row?.values["get promotes"]).toBe("no");
		expect(row?.values["vs exact LRU"]).toMatch(/^-\d+\.\d pts$/);
	});

	test("a cache with two generations holds more than the limit and is approximate", async () => {
		const row = await check(twoGenerationAdapter);

		expect(row?.values["items held"]).toBe(MAX_SIZE * 1.5);
		expect(row?.values["get promotes"]).toBe("approximate");
		expect(row?.values["vs exact LRU"]).toMatch(/^\+\d+\.\d pts$/);
	});

	test("a cache without a limit shows no eviction", async () => {
		const row = await check(mapAdapter);

		expect(row?.values["items held"]).toBe(MAX_SIZE * 2.5);
		expect(row?.values["get promotes"]).toBe("no eviction");
		expect(row?.values["vs exact LRU"]).toMatch(/^\+\d+\.\d pts$/);
	});

	test("a cache that ignores reads and evicts late is not LRU", async () => {
		// The cache evicts the oldest writes in groups, when it holds two times the limit.
		const lateFifo = defineAdapter({
			name: "late fifo",
			create: ({ maxSize = Number.POSITIVE_INFINITY }) => {
				const store = new Map<string, unknown>();
				return {
					get: (key) => store.get(key),
					set: (key, value) => {
						store.set(key, value);
						if (store.size >= maxSize * 1.5) {
							for (const oldest of [...store.keys()].slice(0, maxSize / 2)) {
								store.delete(oldest);
							}
						}
					},
				};
			},
		});
		const row = await check(lateFifo);

		expect(row?.values["get promotes"]).toBe("no");
	});

	test("the checks work with an asynchronous cache that returns null for a miss", async () => {
		const row = await check(asyncNullAdapter);

		expect(row?.values).toMatchObject({
			"items held": MAX_SIZE,
			"get promotes": "yes",
			"vs exact LRU": "0.0 pts",
		});
	});
});

describe("ReferenceLru", () => {
	test("evicts the least recently used key, and a read or an overwrite makes a key recent", () => {
		const cache = new ReferenceLru(3);
		cache.set("a", 1);
		cache.set("b", 2);
		cache.set("c", 3);
		expect(cache.get("a")).toBe(1);
		cache.set("b", 20);
		cache.set("d", 4);

		expect(cache.has("c")).toBe(false);
		expect(cache.size).toBe(3);

		cache.set("e", 5);
		expect(cache.has("a")).toBe(false);
		expect(cache.get("b")).toBe(20);
		expect(cache.get("missing")).toBeUndefined();
	});

	test("delete() removes the newest, the oldest, and a middle key, and the sequence stays correct", () => {
		const cache = new ReferenceLru(4);
		for (const key of ["a", "b", "c", "d"]) {
			cache.set(key, key);
		}

		expect(cache.delete("d")).toBe(true);
		expect(cache.delete("a")).toBe(true);
		expect(cache.delete("a")).toBe(false);
		cache.set("e", "e");
		cache.set("f", "f");
		expect(cache.delete("c")).toBe(true);
		cache.set("g", "g");
		cache.set("h", "h");

		// The cache held b, e, f, g. The write of h evicted b, the oldest key.
		expect(["b", "e", "f", "g", "h"].map((key) => cache.has(key))).toEqual([
			false,
			true,
			true,
			true,
			true,
		]);
	});

	test("clear() removes all keys, and the cache accepts new keys", () => {
		const cache = new ReferenceLru(2);
		cache.set("a", 1);
		cache.set("b", 2);
		cache.clear();

		expect(cache.size).toBe(0);
		cache.set("c", 3);
		cache.set("d", 4);
		cache.set("e", 5);
		expect([cache.has("c"), cache.has("d"), cache.has("e")]).toEqual([
			false,
			true,
			true,
		]);
	});

	test("has no limit by default", () => {
		const cache = new ReferenceLru();
		for (let i = 0; i < 1000; i++) {
			cache.set(`key${i}`, i);
		}

		expect(cache.size).toBe(1000);
	});
});
