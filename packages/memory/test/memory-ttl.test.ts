import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
	CacheableMemory,
	CacheableMemoryHooks,
	type CacheableMemoryOptions,
	type CacheableMemoryWarning,
	createKeyv,
	KeyvCacheableMemory,
} from "../src/index.js";

const minute = 60_000;

/** Collects the `warn` events. A test adds it immediately after the constructor. */
const collectWarnings = (emitter: {
	// biome-ignore lint/suspicious/noExplicitAny: the emitters have different listener types
	on: (event: string, listener: (...arguments_: any[]) => void) => unknown;
}) => {
	const warnings: CacheableMemoryWarning[] = [];
	emitter.on("warn", (warning) => {
		warnings.push(warning);
	});
	return warnings;
};

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
	vi.useRealTimers();
});

describe("ttl on a write", () => {
	type Options = { ttl?: number | string | null };

	const forms = {
		argument: (cache: CacheableMemory, options: Options) => {
			if ("ttl" in options) {
				cache.set("key", "new", options.ttl);
			} else {
				cache.set("key", "new");
			}
		},
		"SetOptions object": (cache: CacheableMemory, options: Options) => {
			cache.set("key", "new", options);
		},
		"setMany() item": (cache: CacheableMemory, options: Options) => {
			cache.setMany([{ key: "key", value: "new", ...options }]);
		},
		"BEFORE_SET hook": (cache: CacheableMemory, options: Options) => {
			cache.onHook(CacheableMemoryHooks.BEFORE_SET, (item) => {
				Object.assign(item, options);
			});
			cache.set("key", "new");
		},
		"getOrSet()": (cache: CacheableMemory, options: Options) => {
			cache.delete("key");
			expect(cache.getOrSet("key", () => "new", options)).toBe("new");
		},
		"wrap()": (cache: CacheableMemory, options: Options) => {
			cache.delete("key");
			const wrapped = cache.wrap(() => "new", {
				...options,
				createKey: () => "key",
			});
			expect(wrapped()).toBe("new");
		},
	};

	const inputs: Array<{
		name: string;
		options: Options;
		result: "default" | "5 seconds" | "no expiry" | "deleted";
	}> = [
		{ name: "omitted", options: {}, result: "default" },
		{ name: "5000", options: { ttl: 5000 }, result: "5 seconds" },
		{ name: '"5s"', options: { ttl: "5s" }, result: "5 seconds" },
		{ name: "undefined", options: { ttl: undefined }, result: "no expiry" },
		{ name: "null", options: { ttl: null }, result: "no expiry" },
		{ name: "Infinity", options: { ttl: Infinity }, result: "no expiry" },
		{ name: "0", options: { ttl: 0 }, result: "deleted" },
		{ name: '"0s"', options: { ttl: "0s" }, result: "deleted" },
		{ name: "-1", options: { ttl: -1 }, result: "deleted" },
		{ name: "-Infinity", options: { ttl: -Infinity }, result: "deleted" },
	];

	describe.each(Object.keys(forms) as Array<keyof typeof forms>)(
		"with the %s",
		(form) => {
			describe.each([
				{ defaultTtl: undefined, existing: false },
				{ defaultTtl: undefined, existing: true },
				{ defaultTtl: minute, existing: false },
				{ defaultTtl: minute, existing: true },
			])(
				"default ttl $defaultTtl and existing key $existing",
				({ defaultTtl, existing }) => {
					test.each(inputs)("$name: $result", ({ options, result }) => {
						const cache = new CacheableMemory({ ttl: defaultTtl });
						if (existing) {
							cache.set("key", "old", 1000);
						}

						forms[form](cache, options);

						const now = Date.now();
						const item = cache.getRaw("key");
						if (result === "deleted") {
							expect(item).toBeUndefined();
							return;
						}

						const expires = {
							default: defaultTtl === undefined ? undefined : now + defaultTtl,
							"5 seconds": now + 5000,
							"no expiry": undefined,
						}[result];
						expect(item).toEqual({ key: "key", value: "new", expires });
					});
				},
			);
		},
	);

	test("NaN throws a TypeError and does not change the value", () => {
		const cache = new CacheableMemory({ ttl: minute });
		cache.set("key", "old", 1000);
		const old = { ...cache.getRaw("key") };

		expect(() => cache.set("key", "new", Number.NaN)).toThrow(TypeError);
		expect(() => cache.set("key", "new", { ttl: Number.NaN })).toThrow(
			TypeError,
		);
		// The entries before the NaN must not change also
		expect(() =>
			cache.setMany([
				{ key: "key", value: "new" },
				{ key: "other", value: "new", ttl: Number.NaN },
			]),
		).toThrow(TypeError);

		expect([...cache.items]).toEqual([old]);
	});

	test("NaN in getOrSet() and wrap() follows the rules for a failed write", () => {
		const cache = new CacheableMemory();
		const errors: unknown[] = [];
		cache.on("error", (error) => {
			errors.push(error);
		});

		expect(() =>
			cache.getOrSet("key", () => "new", {
				ttl: Number.NaN,
				throwErrors: "store",
			}),
		).toThrow(TypeError);
		expect(cache.wrap(() => "new", { ttl: Number.NaN })()).toBe("new");

		expect(errors).toEqual([expect.any(TypeError), expect.any(TypeError)]);
		expect(cache.size).toBe(0);
	});

	test("the last entry for a key wins in setMany()", () => {
		const cache = new CacheableMemory();
		cache.setMany([
			{ key: "written", value: "first", ttl: 0 },
			{ key: "written", value: "last", ttl: 5000 },
			{ key: "deleted", value: "first", ttl: 5000 },
			{ key: "deleted", value: "last", ttl: 0 },
		]);
		expect([...cache.items]).toEqual([
			{ key: "written", value: "last", expires: Date.now() + 5000 },
		]);
	});

	test("a deletion updates the statistics and the LRU list", () => {
		const cache = new CacheableMemory({ stats: true, lruSize: 2 });
		cache.set("a", "value");
		cache.set("b", "value");
		cache.set("a", "value", 0);
		cache.set("c", "value");
		expect([...cache.keys]).toEqual(["b", "c"]);
		expect(cache.stats).toMatchObject({ count: 2, sets: 3, deletes: 1 });
	});

	test("maxTtl limits an explicit no expiry and does not keep a zero ttl", () => {
		const cache = new CacheableMemory({ ttl: 1000, maxTtl: 5000 });
		cache.set("null", "value", null);
		cache.set("infinity", "value", Number.POSITIVE_INFINITY);
		cache.set("zero", "value", 0);
		expect([...cache.items]).toEqual([
			{ key: "null", value: "value", expires: Date.now() + 5000 },
			{ key: "infinity", value: "value", expires: Date.now() + 5000 },
		]);
	});

	test("expire stays an absolute time", () => {
		const cache = new CacheableMemory({ ttl: minute });
		const expire = Date.now() + 5000;
		cache.set("number", "value", { expire });
		cache.set("date", "value", { expire: new Date(expire) });
		cache.set("undefined ttl", "value", { expire, ttl: undefined });
		cache.set("ttl wins", "value", { expire, ttl: 1000 });
		cache.set("undefined expire", "value", { expire: undefined });
		cache.set("zero ttl", "value", { expire, ttl: 0 });
		expect([...cache.items].map(({ key, expires }) => [key, expires])).toEqual([
			["number", expire],
			["date", expire],
			["undefined ttl", expire],
			["ttl wins", Date.now() + 1000],
			["undefined expire", undefined],
		]);
	});

	test("the hook item has a ttl only when the caller gives one", () => {
		const cache = new CacheableMemory({ ttl: minute });
		const items: boolean[] = [];
		cache.onHook(CacheableMemoryHooks.BEFORE_SET, (item) => {
			items.push("ttl" in item);
		});
		cache.set("key", "value");
		cache.set("key", "value", undefined);
		cache.setMany([
			{ key: "key", value: "value" },
			{ key: "key", value: "value", ttl: undefined },
		]);
		expect(items).toEqual([false, true, false, true]);
	});

	test("wrap() with no ttl uses the default ttl at the time of the write", () => {
		const cache = new CacheableMemory({ ttl: 1000 });
		const wrapped = cache.wrap((key: string) => key, {
			createKey: (_function, [key]) => key,
		});
		cache.ttl = minute;
		wrapped("minute");
		cache.ttl = undefined;
		wrapped("none");
		expect(cache.getRaw("minute")?.expires).toBe(Date.now() + minute);
		expect(cache.getRaw("none")?.expires).toBeUndefined();
	});

	test("getOrSet() with no ttl uses a default ttl that the function sets", () => {
		const cache = new CacheableMemory();
		cache.getOrSet("key", () => {
			cache.ttl = minute;
			return "value";
		});
		expect(cache.getRaw("key")?.expires).toBe(Date.now() + minute);
	});

	test("wrap() with no ttl emits the error of the function on the cache", () => {
		const cache = new CacheableMemory({ ttl: minute });
		const errors: unknown[] = [];
		cache.on("error", (error) => {
			errors.push(error);
		});
		const error = new Error("failure");
		const wrapped = cache.wrap(() => {
			throw error;
		});
		expect(wrapped()).toBeUndefined();
		expect(errors).toEqual([error]);
	});
});

describe("default ttl", () => {
	test("the first write reports a default that is not a time", () => {
		const cache = new CacheableMemory({ ttl: "incorrect" });
		expect(() => cache.set("key", "value")).toThrow("Unsupported time format");
	});

	const invalid = [0, "0", "0s", -1, -Infinity, Number.NaN];

	test.each(invalid)(
		"an assignment of %j keeps the default and emits one warn event",
		(ttl) => {
			const cache = new CacheableMemory({ ttl: minute });
			const warnings = collectWarnings(cache);
			cache.ttl = ttl;
			expect(cache.ttl).toBe(minute);
			expect(warnings).toEqual([{ message: expect.any(String), ttl }]);
		},
	);

	test.each(invalid)(
		"the constructor ignores %j and emits one warn event later",
		async (ttl) => {
			const cache = new CacheableMemory({ ttl });
			const warnings = collectWarnings(cache);
			expect(warnings).toEqual([]);
			await Promise.resolve();
			expect(cache.ttl).toBeUndefined();
			expect(warnings).toEqual([{ message: expect.any(String), ttl }]);
		},
	);

	test.each([undefined, null, Number.POSITIVE_INFINITY])(
		"%s clears the default with no warn event",
		async (ttl) => {
			const created = new CacheableMemory({ ttl });
			const cache = new CacheableMemory({ ttl: "1m" });
			const warnings = [collectWarnings(created), collectWarnings(cache)];
			cache.ttl = ttl;
			await Promise.resolve();
			expect([created.ttl, cache.ttl]).toEqual([undefined, undefined]);
			expect(warnings).toEqual([[], []]);
		},
	);
});

describe("ttl of the Keyv adapter", () => {
	test("set() and setMany() use the default ttl of the store with no expires", async () => {
		const adapter = new KeyvCacheableMemory({ ttl: minute });
		const expires = Date.now() + 5000;
		await adapter.set("set", "value", undefined);
		await adapter.setMany([
			{ key: "setMany", value: "value", expires: undefined },
			{ key: "expires", value: "value", expires },
		]);
		expect([...adapter.store.items]).toEqual([
			{ key: "set", value: "value", expires: Date.now() + minute },
			{ key: "setMany", value: "value", expires: Date.now() + minute },
			{ key: "expires", value: "value", expires },
		]);
	});

	test.each<{ options: CacheableMemoryOptions; count: number }>([
		{ options: { ttl: 0 }, count: 1 },
		{ options: { ttl: null }, count: 0 },
		{ options: {}, count: 0 },
	])(
		"an adapter with namespaces and $options emits $count warn events",
		async ({ options, count }) => {
			const adapter = new KeyvCacheableMemory({ ...options, namespace: "ns1" });
			const warnings = collectWarnings(adapter);
			adapter.getStore("ns2");
			await Promise.resolve();
			expect(warnings).toHaveLength(count);
		},
	);

	test("an adapter with no options emits no warn event for a namespace", async () => {
		const adapter = new KeyvCacheableMemory();
		const warnings = collectWarnings(adapter);
		adapter.getStore("ns1");
		await Promise.resolve();
		expect(warnings).toEqual([]);
	});

	test.each([0, -1])(
		"createKeyv() with a ttl of %j emits one warn event on the Keyv instance",
		async (ttl) => {
			const keyv = createKeyv({ ttl });
			const warnings = collectWarnings(keyv);
			await Promise.resolve();
			expect(warnings).toEqual([{ message: expect.any(String), ttl }]);
			expect(keyv.ttl).toBeUndefined();
		},
	);
});
