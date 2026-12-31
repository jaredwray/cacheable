import { setTimeout as sleep } from "node:timers/promises";
import { KeyvCacheableMemory } from "cacheable";
import { Keyv } from "keyv";
import { Keyv as KeyvV5 } from "keyv-v5";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type Cache,
	type CacheTtl,
	type CreateCacheOptions,
	createCache,
} from "../src/index.js";

const minute = 60_000;

/** Gives the state of a key: `missing`, `no expiry`, or the time that the value has left. */
const readStore = async (store: Keyv, key = "key") => {
	const raw = await store.getRaw(key);
	if (!raw || typeof raw === "string") {
		return "missing";
	}

	return raw.expires ? raw.expires - Date.now() : "no expiry";
};

const readStores = async (cache: Cache, key = "key") =>
	Promise.all(cache.stores.map(async (store) => readStore(store, key)));

const nextRefresh = async (cache: Cache) =>
	new Promise<{ key: string; value: unknown; error?: unknown }>((resolve) => {
		cache.on("refresh", resolve);
	});

const collectWarnings = (cache: Cache) => {
	const warnings: unknown[] = [];
	cache.on("warn", (warning) => {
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

type Options = { ttl?: CacheTtl };

const directForms: Record<
	string,
	(cache: Cache, options: Options) => Promise<unknown>
> = {
	"set()": async (cache, options) =>
		"ttl" in options
			? cache.set("key", "new", options.ttl)
			: cache.set("key", "new"),
	"mset()": async (cache, options) =>
		(await cache.mset([{ key: "key", value: "new", ...options }]))[0].value,
};

const wrapForms: typeof directForms = {
	"wrap() argument": async (cache, options) =>
		"ttl" in options
			? cache.wrap("key", () => "new", options.ttl)
			: cache.wrap("key", () => "new"),
	"wrap() options": async (cache, options) =>
		cache.wrap("key", () => "new", options),
	"wrap() callback": async (cache, options) =>
		"ttl" in options
			? cache.wrap(
					"key",
					() => "new",
					() => options.ttl,
				)
			: cache.wrap("key", () => "new"),
};

const rules: Array<{
	name: string;
	options: Options;
	expected: string | number;
	expectedWithDefault?: string | number;
}> = [
	{
		name: "an omitted ttl",
		options: {},
		expected: "no expiry",
		expectedWithDefault: minute,
	},
	{ name: "a number", options: { ttl: 5000 }, expected: 5000 },
	{ name: "zero", options: { ttl: 0 }, expected: "missing" },
	{ name: "a negative number", options: { ttl: -1 }, expected: "missing" },
	{
		name: "-Infinity",
		options: { ttl: Number.NEGATIVE_INFINITY },
		expected: "missing",
	},
	{ name: "undefined", options: { ttl: undefined }, expected: "no expiry" },
	{ name: "null", options: { ttl: null }, expected: "no expiry" },
	{
		name: "Infinity",
		options: { ttl: Number.POSITIVE_INFINITY },
		expected: "no expiry",
	},
];

const createKeyvV5 = (options?: { ttl: number }) =>
	new KeyvV5(options) as unknown as Keyv;

const defaults: Record<string, () => CreateCacheOptions> = {
	"no default": () => ({ stores: [new Keyv(), createKeyvV5()] }),
	"a default": () => ({ stores: [new Keyv(), createKeyvV5()], ttl: minute }),
	"a default of each store": () => ({
		stores: [new Keyv({ ttl: minute }), createKeyvV5({ ttl: minute })],
	}),
};

const createCases = (forms: typeof directForms) =>
	Object.keys(forms).flatMap((form) =>
		rules.flatMap((rule) =>
			Object.keys(defaults).map((defaultTtl) => ({
				...rule,
				form,
				defaultTtl,
				expected:
					defaultTtl === "no default"
						? rule.expected
						: (rule.expectedWithDefault ?? rule.expected),
			})),
		),
	);

// Each cache has a Keyv 6 store and a Keyv 5 store.
describe("ttl on a write", () => {
	describe.each(["a new key", "an existing key"])("%s", (key) => {
		it.each(createCases(directForms))(
			"$form: $name, with $defaultTtl",
			async ({ form, options, defaultTtl, expected }) => {
				const cache = createCache(defaults[defaultTtl]());
				if (key === "an existing key") {
					await cache.set("key", "old", 10 * minute);
				}

				expect(await directForms[form](cache, options)).toBe("new");
				expect(await readStores(cache)).toEqual([expected, expected]);
				expect(await cache.get("key")).toBe(
					expected === "missing" ? undefined : "new",
				);
			},
		);
	});

	it.each(createCases(wrapForms))(
		"$form: $name, with $defaultTtl",
		async ({ form, options, defaultTtl, expected }) => {
			const cache = createCache(defaults[defaultTtl]());
			expect(await wrapForms[form](cache, options)).toBe("new");
			expect(await readStores(cache)).toEqual([expected, expected]);
		},
	);

	it.each([...Object.keys(directForms), ...Object.keys(wrapForms)])(
		"%s: NaN rejects and does not write a value",
		async (form) => {
			const cache = createCache(defaults["a default"]());
			const write = { ...directForms, ...wrapForms }[form];
			await expect(write(cache, { ttl: Number.NaN })).rejects.toThrow(
				TypeError,
			);
			expect(await readStores(cache)).toEqual(["missing", "missing"]);
		},
	);

	it("NaN in one entry of mset() keeps the values of all keys", async () => {
		const cache = createCache();
		await cache.set("one", "old");
		await expect(
			cache.mset([
				{ key: "one", value: "new" },
				{ key: "two", value: "new", ttl: Number.NaN },
			]),
		).rejects.toThrow(TypeError);
		expect(await cache.mget(["one", "two"])).toEqual(["old", undefined]);
	});

	it("NaN in wrap() does not call the function", async () => {
		const cache = createCache();
		const load = vi.fn(() => "new");
		await expect(cache.wrap("key", load, Number.NaN)).rejects.toThrow(
			TypeError,
		);
		expect(load).not.toHaveBeenCalled();
	});

	it("NaN in set() rejects with nonBlocking and preventStaleWrapWrites", async () => {
		const cache = createCache({
			nonBlocking: true,
			preventStaleWrapWrites: true,
		});
		await expect(cache.set("key", "new", Number.NaN)).rejects.toThrow(
			TypeError,
		);
	});

	it("the last entry for a key wins in mset()", async () => {
		const cache = createCache({ stores: [new Keyv(), createKeyvV5()] });
		await cache.mset([
			{ key: "stored", value: "first", ttl: 0 },
			{ key: "deleted", value: "first", ttl: 5000 },
			{ key: "stored", value: "last", ttl: 5000 },
			{ key: "deleted", value: "last", ttl: 0 },
		]);
		expect(await cache.mget(["stored", "deleted"])).toEqual([
			"last",
			undefined,
		]);
		expect(await readStores(cache, "stored")).toEqual([5000, 5000]);
		expect(await readStores(cache, "deleted")).toEqual(["missing", "missing"]);
	});

	it("mset() gives the ttl of each entry, and a second mset() has the same result", async () => {
		const cache = createCache({ ttl: minute });
		const list = await cache.mset([
			{ key: "inherited", value: 1 },
			{ key: "no expiry", value: 2, ttl: null },
			{ key: "deleted", value: 3, ttl: 0 },
		]);
		expect(list).toStrictEqual([
			{ key: "inherited", value: 1, ttl: minute },
			{ key: "no expiry", value: 2, ttl: null },
			{ key: "deleted", value: 3, ttl: 0 },
		]);
		await cache.mset(list);
		expect(await readStores(cache, "inherited")).toEqual([minute]);
		expect(await readStores(cache, "no expiry")).toEqual(["no expiry"]);
		expect(await readStores(cache, "deleted")).toEqual(["missing"]);
	});

	it("a Keyv 5 storage adapter gets no ttl for a value with no expiry", async () => {
		// `Infinity` is not a correct time for an adapter such as `@keyv/redis` 5.
		const set = vi.fn(async () => true);
		const map = new Map();
		const store = new KeyvV5({
			store: { get: map.get, set, delete: map.delete, clear: map.clear },
			ttl: minute,
		});
		await createCache({ stores: [store as unknown as Keyv] }).set(
			"key",
			"value",
			null,
		);
		expect(set).toHaveBeenCalledWith("keyv:key", expect.any(String), undefined);
	});
});

describe("ttl in wrap()", () => {
	it.each([
		{ options: { ttl: 5000 }, expected: 5000 },
		{ options: {}, expected: minute },
		{ options: { ttl: null }, expected: undefined },
		{ options: { ttl: Number.NEGATIVE_INFINITY }, expected: 0 },
	])(
		"raw data of a new value has the correct expires for $options",
		async ({ options, expected }) => {
			for (const cache of [
				createCache({ ttl: minute }),
				createCache({ stores: [new Keyv({ ttl: minute })] }),
			]) {
				expect(
					await cache.wrap("key", () => "new", { ...options, raw: true }),
				).toEqual({
					value: "new",
					expires: expected === undefined ? undefined : Date.now() + expected,
				});
			}
		},
	);

	it.each([
		{ options: {}, expected: minute },
		{ options: { ttl: null }, expected: "no expiry" },
		{ options: { ttl: () => 5000 }, expected: 5000 },
		{ options: { ttl: 0 }, expected: "missing" },
	])(
		"a copy from a lower store gets the ttl of $options",
		async ({ options, expected }) => {
			const cache = createCache({
				stores: [new Keyv(), new Keyv()],
				ttl: minute,
			});
			await cache.stores[1].set("key", "lower");
			expect(await cache.wrap("key", () => "new", options)).toBe("lower");
			expect(await readStores(cache)).toEqual([expected, "no expiry"]);
		},
	);

	it.each([
		{ options: {}, expected: 3000 },
		{ options: { ttl: null }, expected: 3000 },
		{ options: { ttl: () => 5000 }, expected: 3000 },
		{ options: { ttl: 1000 }, expected: 1000 },
	])(
		"a copy with $options does not live longer than the value in the lower store",
		async ({ options, expected }) => {
			const cache = createCache({
				stores: [new Keyv(), createKeyvV5(), new Keyv()],
				ttl: minute,
			});
			await cache.stores[2].set("key", "lower", 3000);
			expect(await cache.wrap("key", () => "new", options)).toBe("lower");
			expect(await readStores(cache)).toEqual([expected, expected, 3000]);
		},
	);

	it.each([
		{ name: "no default", upper: () => new Keyv(), expected: 3000 },
		{
			name: "a longer default",
			upper: () => new Keyv({ ttl: 5000 }),
			expected: 3000,
		},
		{
			name: "a shorter default",
			upper: () => new Keyv({ ttl: 1000 }),
			expected: 1000,
		},
		{
			name: "a shorter default in the storage adapter",
			upper: () => new Keyv({ store: new KeyvCacheableMemory({ ttl: "1s" }) }),
			expected: 1000,
		},
		{
			name: "a default in the storage adapter that is not a time",
			upper: () =>
				new Keyv({ store: new KeyvCacheableMemory({ ttl: "not a time" }) }),
			expected: 3000,
		},
	])(
		"a copy with no ttl in an upper store with $name lives for $expected ms",
		async ({ upper, expected }) => {
			const cache = createCache({ stores: [upper(), new Keyv()] });
			await cache.stores[1].set("key", "lower", 3000);
			await cache.wrap("key", () => "new");
			vi.setSystemTime(Date.now() + expected - 1);
			expect(await cache.stores[0].get("key")).toBe("lower");
			vi.setSystemTime(Date.now() + 2);
			expect(await cache.stores[0].get("key")).toBeUndefined();
		},
	);

	it("a value with no time left does not get a copy", async () => {
		const cache = createCache({ stores: [new Keyv(), new Keyv()] });
		await cache.stores[1].set("key", "lower", 3000);
		vi.setSystemTime(Date.now() + 3000);
		expect(await cache.wrap("key", () => "new", 5000)).toBe("lower");
		expect(await readStore(cache.stores[0])).toBe("missing");
	});

	it.each([
		{ ttl: 0, expected: ["missing", "missing"] },
		{ ttl: null, expected: ["no expiry", 10 * minute] },
		{ ttl: 5000, expected: [5000, 10 * minute] },
	])("a refresh with a callback that gives $ttl", async ({ ttl, expected }) => {
		const cache = createCache({ stores: [new Keyv(), new Keyv()] });
		await cache.stores[0].set("key", "old", 1000);
		await cache.stores[1].set("key", "old", 10 * minute);
		const refreshed = nextRefresh(cache);
		expect(
			await cache.wrap(
				"key",
				() => "new",
				() => ttl,
				2000,
			),
		).toBe("old");
		expect(await refreshed).toEqual({ key: "key", value: "new" });
		expect(await readStores(cache)).toEqual(expected);
	});

	it("a refresh with a callback that gives NaN emits an error and keeps the value", async () => {
		const cache = createCache({ ttl: 1000, refreshThreshold: 2000 });
		await cache.set("key", "old");
		const refreshed = nextRefresh(cache);
		await cache.wrap("key", () => "new", { ttl: () => Number.NaN });
		expect((await refreshed).error).toBeInstanceOf(TypeError);
		expect(await cache.get("key")).toBe("old");
	});
});

describe("default ttl", () => {
	it.each([0, -1, Number.NEGATIVE_INFINITY, Number.NaN])(
		"%s emits one warning to a listener that the caller adds immediately",
		async (ttl) => {
			const cache = createCache({ ttl });
			const warnings = collectWarnings(cache);
			await cache.set("key", "value");
			await sleep(0);
			expect(warnings).toEqual([{ message: expect.any(String), ttl }]);
			expect(await readStores(cache)).toEqual(["no expiry"]);
		},
	);

	it.each([undefined, null, Number.POSITIVE_INFINITY])(
		"%s gives no default and no warning",
		async (ttl) => {
			const cache = createCache({ ttl });
			const warnings = collectWarnings(cache);
			await cache.set("key", "value");
			await sleep(0);
			expect(warnings).toEqual([]);
			expect(await readStores(cache)).toEqual(["no expiry"]);
		},
	);
});
