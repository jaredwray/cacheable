import { MemoryMessageProvider, Qified } from "qified";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
	Cacheable,
	CacheableEvents,
	CacheableHooks,
	CacheableMemory,
	type CacheableOptions,
	CacheableSync,
	CacheableSyncEvents,
	type CacheableTtl,
	type CacheableWarning,
	createKeyv,
	Keyv,
	KeyvCacheableMemory,
	type StoredDataRaw,
} from "../src/index.js";

const minute = 60_000;

const nextTask = async () =>
	new Promise<void>((resolve) => {
		setTimeout(resolve, 0);
	});

/** Makes a promise that the test resolves. */
const createGate = () => {
	let open!: () => void;
	const opened = new Promise<void>((resolve) => {
		open = resolve;
	});
	return { open, opened };
};

/** Gives the state of a key: `missing`, `no expiry`, or the time that the value has left. */
const readStore = async (store: Keyv, key = "key") => {
	const raw = (await store.getRaw(key)) as StoredDataRaw<unknown>;
	if (!raw) {
		return "missing";
	}

	return raw.expires ? raw.expires - Date.now() : "no expiry";
};

const readStores = async (cache: Cacheable, key = "key") => [
	await readStore(cache.primary, key),
	await readStore(cache.secondary as Keyv, key),
];

const createCache = (options?: CacheableOptions) =>
	new Cacheable({ secondary: new Keyv(), ...options });

const collectErrors = (cache: Cacheable) => {
	const errors: unknown[] = [];
	cache.on(CacheableEvents.ERROR, (error: unknown) => {
		errors.push(error);
	});
	return errors;
};

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
	vi.useRealTimers();
});

describe("ttl on a write", () => {
	type Options = { ttl?: CacheableTtl };

	const forms: Record<
		string,
		(cache: Cacheable, options: Options) => Promise<unknown>
	> = {
		argument: async (cache, options) =>
			"ttl" in options
				? cache.set("key", "new", options.ttl)
				: cache.set("key", "new"),
		"SetOptions object": async (cache, options) =>
			cache.set("key", "new", options),
		"per-store object": async (cache, options) =>
			cache.set("key", "new", {
				ttl:
					"ttl" in options
						? { primary: options.ttl, secondary: options.ttl }
						: {},
			}),
		"setMany() item": async (cache, options) =>
			cache.setMany([{ key: "key", value: "new", ...options }]),
		"BEFORE_SET hook": async (cache, options) => {
			cache.onHook(CacheableHooks.BEFORE_SET, (item) => {
				Object.assign(item, options);
			});
			return cache.set("key", "new");
		},
		"BEFORE_SET_MANY hook": async (cache, options) => {
			cache.onHook(CacheableHooks.BEFORE_SET_MANY, (items) => {
				Object.assign(items[0], options);
			});
			return cache.setMany([{ key: "key", value: "new" }]);
		},
		"getOrSet()": async (cache, options) => {
			await cache.delete("key");
			expect(await cache.getOrSet("key", async () => "new", options)).toBe(
				"new",
			);
			return true;
		},
		"wrap()": async (cache, options) => {
			await cache.delete("key");
			const wrapped = cache.wrap(async () => "new", {
				createKey: () => "key",
				...options,
			});
			expect(await wrapped()).toBe("new");
			return true;
		},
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
		{ name: "a string", options: { ttl: "5s" }, expected: 5000 },
		{ name: "zero", options: { ttl: 0 }, expected: "missing" },
		{ name: "a zero string", options: { ttl: "0s" }, expected: "missing" },
		{ name: "a negative number", options: { ttl: -1 }, expected: "missing" },
		{
			name: "-Infinity",
			options: { ttl: Number.NEGATIVE_INFINITY },
			expected: "missing",
		},
		{
			name: "undefined",
			options: { ttl: undefined },
			expected: "no expiry",
		},
		{ name: "null", options: { ttl: null }, expected: "no expiry" },
		{
			name: "Infinity",
			options: { ttl: Number.POSITIVE_INFINITY },
			expected: "no expiry",
		},
	];

	const defaults: Record<string, () => CacheableOptions> = {
		"no default": () => ({}),
		"a default": () => ({ ttl: minute }),
		"a default of each store": () => ({
			primary: new Keyv({ ttl: minute }),
			secondary: new Keyv({ ttl: minute }),
		}),
	};

	const cases = Object.keys(forms).flatMap((form) =>
		rules.flatMap((rule) =>
			Object.keys(defaults).flatMap((defaultTtl) =>
				["a new key", "an existing key"].map((key) => ({
					...rule,
					form,
					defaultTtl,
					key,
				})),
			),
		),
	);

	test.each(cases)(
		"$form: $name, with $defaultTtl and $key",
		async ({
			form,
			options,
			expected,
			expectedWithDefault = expected,
			defaultTtl,
			key,
		}) => {
			const cache = createCache(defaults[defaultTtl]());
			const errors = collectErrors(cache);
			if (key === "an existing key") {
				await cache.primary.set("key", "old", 10 * minute);
				await cache.secondary?.set("key", "old", 10 * minute);
			}

			expect(await forms[form](cache, options)).toBe(true);
			const result =
				defaultTtl === "no default" ? expected : expectedWithDefault;
			expect(await readStores(cache)).toEqual([result, result]);
			expect(await cache.get("key")).toBe(
				result === "missing" ? undefined : "new",
			);
			expect(errors).toEqual([]);
		},
	);

	test.each([
		"argument",
		"SetOptions object",
		"per-store object",
		"setMany() item",
	])("%s: NaN fails and does not change the value", async (form) => {
		const cache = createCache();
		await cache.set("key", "old");
		await expect(forms[form](cache, { ttl: Number.NaN })).rejects.toThrow(
			TypeError,
		);
		expect(await cache.primary.get("key")).toBe("old");
		expect(await cache.secondary?.get("key")).toBe("old");
	});

	test.each(["BEFORE_SET hook", "BEFORE_SET_MANY hook"])(
		"%s: NaN emits an error and does not change the value",
		async (form) => {
			const cache = createCache();
			await cache.set("key", "old");
			const errors = collectErrors(cache);
			expect(await forms[form](cache, { ttl: Number.NaN })).toBe(false);
			expect(errors).toEqual([expect.any(TypeError)]);
			expect(await cache.primary.get("key")).toBe("old");
			expect(await cache.secondary?.get("key")).toBe("old");
		},
	);

	test.each(["getOrSet()", "wrap()"])(
		"%s: NaN emits an error and does not store the value",
		async (form) => {
			const cache = createCache();
			const errors = collectErrors(cache);
			await forms[form](cache, { ttl: Number.NaN });
			expect(errors).toEqual([expect.any(TypeError)]);
			expect(await readStores(cache)).toEqual(["missing", "missing"]);
		},
	);

	test("setMany() emits an error for a string that is not a time and writes no item", async () => {
		const cache = createCache();
		const errors = collectErrors(cache);
		expect(
			await cache.setMany([
				{ key: "key", value: "new" },
				{ key: "other", value: "new", ttl: "soon" },
			]),
		).toBe(false);
		expect(errors).toHaveLength(1);
		expect(await readStores(cache)).toEqual(["missing", "missing"]);
	});

	test.each([
		{ ttl: { primary: 0, secondary: 5000 }, expected: ["missing", 5000] },
		{ ttl: { primary: 5000, secondary: 0 }, expected: [5000, "missing"] },
		{ ttl: { primary: null }, expected: ["no expiry", minute] },
		{ ttl: { secondary: undefined }, expected: [minute, "no expiry"] },
	])("each store gets its own ttl: $ttl", async ({ ttl, expected }) => {
		const cache = createCache({ ttl: minute });
		await cache.set("one", "old");
		await cache.set("one", "new", { ttl });
		await cache.set("many", "old");
		await cache.setMany([{ key: "many", value: "new", ttl }]);
		expect(await readStores(cache, "one")).toEqual(expected);
		expect(await readStores(cache, "many")).toEqual(expected);
	});

	test("a per-store object of a hook keeps the ttl of the caller for an omitted field", async () => {
		const cache = createCache({ ttl: minute });
		cache.onHook(CacheableHooks.BEFORE_SET, (item) => {
			item.ttl = { primary: 1000 };
		});
		await cache.set("key", "value", null);
		expect(await readStores(cache)).toEqual([1000, "no expiry"]);
	});

	test("the last item for a key wins in setMany()", async () => {
		const cache = createCache({ stats: true });
		await cache.setMany([
			{ key: "stored", value: "first", ttl: 0 },
			{ key: "deleted", value: "first", ttl: 5000 },
			{ key: "stored", value: "last", ttl: 5000 },
			{ key: "deleted", value: "last", ttl: 0 },
		]);
		expect(await cache.get("stored")).toBe("last");
		expect(await readStores(cache, "stored")).toEqual([5000, 5000]);
		expect(await readStores(cache, "deleted")).toEqual(["missing", "missing"]);
		expect(cache.stats.count).toBe(1);
	});

	test("maxTtl limits an explicit no expiry and does not keep a zero ttl", async () => {
		const cache = createCache({ maxTtl: 5000 });
		await cache.set("key", "value", null);
		expect(await readStores(cache)).toEqual([5000, 5000]);
		await cache.set("key", "value", 0);
		expect(await readStores(cache)).toEqual(["missing", "missing"]);
	});

	test("a maxTtl string of zero gives no maximum", async () => {
		const cache = createCache({ maxTtl: "0s" });
		expect(cache.maxTtl).toBeUndefined();
	});

	test("a zero ttl updates the statistics as a deletion", async () => {
		const cache = createCache({ stats: true });
		await cache.set("key", "value");
		await cache.set("key", "value", 0);
		expect(cache.stats.count).toBe(0);
		expect(cache.stats.sets).toBe(1);
		expect(cache.stats.deletes).toBe(1);
	});

	test("getOrSet() and wrap() with no ttl use the default ttl at the time of the write", async () => {
		const cache = createCache({ ttl: 1000 });
		const wrapped = cache.wrap(async () => "value", {
			createKey: () => "wrap",
		});
		cache.ttl = minute;
		await wrapped();
		await cache.getOrSet("getOrSet", async () => {
			cache.ttl = 5000;
			return "value";
		});
		expect(await readStores(cache, "wrap")).toEqual([minute, minute]);
		expect(await readStores(cache, "getOrSet")).toEqual([5000, 5000]);
	});
});

describe("tags", () => {
	const writeForms: Record<
		string,
		(
			cache: Cacheable,
			options: { ttl?: CacheableTtl; tags?: string[] },
		) => Promise<boolean>
	> = {
		"set()": async (cache, options) => cache.set("key", "value", options),
		"setMany()": async (cache, options) =>
			cache.setMany([{ key: "key", value: "value", ...options }]),
	};

	test.each(Object.keys(writeForms))(
		"%s: an expired write removes the tags of the key",
		async (form) => {
			const cache = createCache({ tags: true });
			await writeForms[form](cache, { tags: ["tag"] });
			await writeForms[form](cache, { ttl: 0, tags: ["tag"] });
			await cache.tags.invalidateTag("tag");
			// A tag snapshot that stays would make this value stale.
			await cache.primary.set("key", "direct");
			expect(await cache.get("key")).toBe("direct");
		},
	);

	test.each(Object.keys(writeForms))(
		"%s: the tags of a value with no expiry do not get the default ttl of the store",
		async (form) => {
			const cache = createCache({
				secondary: new Keyv({ ttl: 1000 }),
				tags: true,
			});
			await writeForms[form](cache, { ttl: null, tags: ["tag"] });
			vi.advanceTimersByTime(minute);
			await cache.tags.invalidateTag("tag");
			expect(await cache.get("key")).toBeUndefined();
		},
	);
});

describe("copies from the secondary store", () => {
	test.each([
		{ defaultTtl: minute, ttl: 5000, expected: 5000 },
		{ defaultTtl: 1000, ttl: 5000, expected: 1000 },
		{ defaultTtl: 1000, ttl: null, expected: 1000 },
		{ defaultTtl: undefined, ttl: null, expected: "no expiry" },
	])(
		"the default $defaultTtl and the secondary ttl $ttl give $expected",
		async ({ defaultTtl, ttl, expected }) => {
			const cache = createCache({ ttl: defaultTtl });
			await cache.set("key", "value", ttl);
			await cache.primary.clear();
			await cache.get("key");
			expect(await readStore(cache.primary)).toBe(expected);
			await cache.primary.clear();
			await cache.getMany(["key"]);
			expect(await readStore(cache.primary)).toBe(expected);
		},
	);

	const copyLimits: Array<{
		name: string;
		options: () => CacheableOptions;
		ttl: number | null;
		expected: number;
	}> = [
		{
			name: "a shorter default of the storage adapter",
			options: () => ({ primary: new KeyvCacheableMemory({ ttl: 1000 }) }),
			ttl: 5000,
			expected: 1000,
		},
		{
			name: "a shorter default string of createKeyv()",
			options: () => ({ primary: createKeyv({ ttl: "1s" }) }),
			ttl: 5000,
			expected: 1000,
		},
		{
			name: "a shorter default of a CacheableMemory store",
			options: () => ({
				primary: new Keyv({ store: new CacheableMemory({ ttl: 1000 }) }),
			}),
			ttl: 5000,
			expected: 1000,
		},
		{
			name: "a longer default of the storage adapter",
			options: () => ({ primary: new KeyvCacheableMemory({ ttl: 5000 }) }),
			ttl: 1000,
			expected: 1000,
		},
		{
			name: "the default of the storage adapter for a value with no expiry",
			options: () => ({ primary: new KeyvCacheableMemory({ ttl: 1000 }) }),
			ttl: null,
			expected: 1000,
		},
		{
			name: "the default of the cache before the default of the storage adapter",
			options: () => ({
				primary: new KeyvCacheableMemory({ ttl: 1000 }),
				ttl: 3000,
			}),
			ttl: 5000,
			expected: 3000,
		},
		{
			name: "maxTtl",
			options: () => ({ maxTtl: 1000 }),
			ttl: 5000,
			expected: 1000,
		},
		{
			name: "maxTtl for a value with no expiry",
			options: () => ({ maxTtl: 1000 }),
			ttl: null,
			expected: 1000,
		},
		{
			name: "a default of the storage adapter that is shorter than maxTtl",
			options: () => ({
				primary: new KeyvCacheableMemory({ ttl: 1000 }),
				maxTtl: 3000,
			}),
			ttl: null,
			expected: 1000,
		},
	];

	const copyReads: Record<string, (cache: Cacheable) => Promise<unknown>> = {
		"get()": async (cache) => cache.get("key"),
		"getMany()": async (cache) => cache.getMany(["key"]),
	};

	test.each(
		copyLimits.flatMap((limit) =>
			Object.keys(copyReads).flatMap((read) =>
				[false, true].map((nonBlocking) => ({ ...limit, read, nonBlocking })),
			),
		),
	)(
		"$name limits the copy of $read (nonBlocking: $nonBlocking)",
		async ({ options, ttl, expected, read, nonBlocking }) => {
			const cache = createCache({ ...options(), nonBlocking });
			// A different instance can write a value with a longer ttl to a shared secondary store.
			await cache.secondary?.set("key", "value", ttl ?? undefined);
			await copyReads[read](cache);
			await nextTask();
			vi.setSystemTime(Date.now() + expected - 1);
			expect(await cache.primary.get("key")).toBe("value");
			vi.setSystemTime(Date.now() + 2);
			expect(await cache.primary.get("key")).toBeUndefined();
		},
	);

	test("maxTtl limits the ttl that a hook sets for a copy", async () => {
		const cache = createCache({ maxTtl: 1000 });
		cache.onHook(CacheableHooks.BEFORE_SECONDARY_SETS_PRIMARY, (item) => {
			item.ttl = 5000;
		});
		await cache.secondary?.set("key", "value");
		await cache.get("key");
		expect(await readStore(cache.primary)).toBe(1000);
	});

	test.each([
		{ ttl: 0, expected: "missing" },
		{ ttl: null, expected: "no expiry" },
	])(
		"a hook that sets the ttl to $ttl gives $expected",
		async ({ ttl, expected }) => {
			const cache = createCache({ primary: new Keyv({ ttl: minute }) });
			cache.onHook(CacheableHooks.BEFORE_SECONDARY_SETS_PRIMARY, (item) => {
				item.ttl = ttl;
			});
			await cache.secondary?.set("key", "value");
			expect(await cache.get("key")).toBe("value");
			expect(await readStore(cache.primary)).toBe(expected);
		},
	);

	/** Makes a store that holds each write and each deletion until the test opens the gate. */
	const createSlowStore = () => {
		const store = new Keyv();
		const state: { gate?: Promise<void> } = {};
		for (const name of ["set", "setMany", "delete", "deleteMany"] as const) {
			const original = store[name].bind(store) as (
				...arguments_: unknown[]
			) => Promise<unknown>;
			Object.assign(store, {
				[name]: async (...arguments_: unknown[]) => {
					await state.gate;
					return original(...arguments_);
				},
			});
		}

		return { store, state };
	};

	const removals: Record<string, (cache: Cacheable) => Promise<unknown>> = {
		"set() with a zero ttl": async (cache) => cache.set("key", "new", 0),
		"setMany() with a zero ttl": async (cache) =>
			cache.setMany([{ key: "key", value: "new", ttl: 0 }]),
		"set() with a zero primary ttl": async (cache) =>
			cache.set("key", "new", { ttl: { primary: 0, secondary: 5000 } }),
		"setMany() with a zero primary ttl": async (cache) =>
			cache.setMany([
				{ key: "key", value: "new", ttl: { primary: 0, secondary: 5000 } },
			]),
		"delete()": async (cache) => cache.delete("key"),
		"deleteMany()": async (cache) => cache.deleteMany(["key"]),
	};

	const reads: Record<string, (cache: Cacheable) => Promise<unknown>> = {
		"get()": async (cache) => cache.get("key"),
		"getMany()": async (cache) => (await cache.getMany(["key"]))[0],
	};

	const raceCases = Object.keys(removals).flatMap((removal) =>
		Object.keys(reads).flatMap((read) =>
			[false, true].map((nonBlocking) => ({ removal, read, nonBlocking })),
		),
	);

	test.each(raceCases)(
		"$read does not bring back the old value during $removal (nonBlocking: $nonBlocking)",
		async ({ removal, read, nonBlocking }) => {
			const { store: secondary, state } = createSlowStore();
			const cache = createCache({ secondary, nonBlocking });
			await cache.set("key", "old");
			await nextTask();
			const gate = createGate();
			state.gate = gate.opened;
			const removed = removals[removal](cache);
			await nextTask();
			// The primary store has no value now, and the secondary store has the old value.
			expect(await reads[read](cache)).toBe("old");
			gate.open();
			await removed;
			await nextTask();
			expect(await cache.primary.get("key")).toBeUndefined();

			// Later reads copy the secondary value again.
			await secondary.set("key", "later");
			await reads[read](cache);
			await nextTask();
			expect(await cache.primary.get("key")).toBe("later");
		},
	);

	test("an error of the secondary store does not stop later copies", async () => {
		const secondary = new Keyv();
		const cache = createCache({ secondary });
		const errors = collectErrors(cache);
		const getRaw = vi
			.spyOn(secondary, "getRaw")
			.mockRejectedValueOnce(new Error("read failed"));
		expect(await cache.get("key")).toBeUndefined();
		expect(errors).toEqual([new Error("read failed")]);
		getRaw.mockRestore();
		await secondary.set("key", "value");
		await cache.get("key");
		expect(await cache.primary.get("key")).toBe("value");
	});
});

describe("sync", () => {
	const createPair = async (primary: Keyv) => {
		const sync = () =>
			new CacheableSync({
				qified: new Qified({ messageProviders: [provider] }),
			});
		const provider = new MemoryMessageProvider();
		const sender = createCache({ sync: sync() });
		const receiver = new Cacheable({ primary, sync: sync() });
		await nextTask();
		return { sender, receiver };
	};

	const writes: Record<
		string,
		(cache: Cacheable, ttl: CacheableTtl) => Promise<boolean>
	> = {
		"set()": async (cache, ttl) => cache.set("key", "new", ttl),
		"setMany()": async (cache, ttl) =>
			cache.setMany([{ key: "key", value: "new", ttl }]),
		"set() with a per-store object": async (cache, ttl) =>
			cache.set("key", "new", { ttl: { primary: ttl, secondary: minute } }),
	};

	test.each(Object.keys(writes))(
		"%s: the other instance gets a deletion and a value with no expiry",
		async (form) => {
			const { sender, receiver } = await createPair(new Keyv({ ttl: minute }));
			await writes[form](sender, null);
			await nextTask();
			expect(await readStore(receiver.primary)).toBe("no expiry");
			await writes[form](sender, 0);
			await nextTask();
			expect(await readStore(receiver.primary)).toBe("missing");
		},
	);

	test("a zero ttl deletes a key that only the other instance has", async () => {
		const { sender, receiver } = await createPair(createKeyv());
		await receiver.primary.set("one", "old");
		await receiver.primary.set("many", "old");
		expect(await sender.set("one", "new", 0)).toBe(true);
		expect(await sender.setMany([{ key: "many", value: "new", ttl: 0 }])).toBe(
			true,
		);
		await nextTask();
		expect(await receiver.primary.get("one")).toBeUndefined();
		expect(await receiver.primary.get("many")).toBeUndefined();
	});

	test("a set event with a zero ttl deletes the key", async () => {
		const { sender, receiver } = await createPair(createKeyv());
		await receiver.primary.set("key", "old");
		await sender.sync?.publish(CacheableSyncEvents.SET, {
			cacheId: "other",
			key: "key",
			value: "new",
			ttl: 0,
		});
		await nextTask();
		expect(await receiver.primary.get("key")).toBeUndefined();
	});
});

describe("default ttl", () => {
	const collectWarnings = (cache: Cacheable) => {
		const warnings: CacheableWarning[] = [];
		cache.on(CacheableEvents.WARN, (warning: CacheableWarning) => {
			warnings.push(warning);
		});
		return warnings;
	};

	const invalid = [0, "0s", -1, Number.NEGATIVE_INFINITY, Number.NaN];

	test.each(invalid)(
		"%s keeps the previous default and emits one warning",
		async (ttl) => {
			const cache = createCache({ ttl: minute });
			const warnings = collectWarnings(cache);
			cache.ttl = ttl;
			expect(cache.ttl).toBe(minute);
			expect(warnings).toEqual([{ message: expect.any(String), ttl }]);
			await cache.set("key", "value");
			expect(await readStores(cache)).toEqual([minute, minute]);
		},
	);

	test.each(invalid)(
		"%s in the constructor warns a listener that the caller adds immediately",
		async (ttl) => {
			const cache = createCache({ ttl });
			const warnings = collectWarnings(cache);
			await nextTask();
			expect(cache.ttl).toBeUndefined();
			expect(warnings).toEqual([{ message: expect.any(String), ttl }]);
		},
	);

	test.each([undefined, null, Number.POSITIVE_INFINITY])(
		"%s clears the default with no warning",
		async (ttl) => {
			const cache = createCache({ ttl: minute });
			const warnings = collectWarnings(cache);
			cache.ttl = ttl;
			expect(cache.ttl).toBeUndefined();
			expect(warnings).toEqual([]);
			await cache.set("key", "value");
			expect(await readStores(cache)).toEqual(["no expiry", "no expiry"]);
		},
	);

	test("a write reports a default that is not a time", async () => {
		const cache = createCache({ ttl: minute });
		const errors = collectErrors(cache);
		cache.ttl = "soon";
		expect(await cache.set("key", "value")).toBe(false);
		expect(errors).toHaveLength(1);
		expect(await readStores(cache)).toEqual(["missing", "missing"]);
	});
});
