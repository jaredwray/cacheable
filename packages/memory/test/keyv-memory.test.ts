import { Keyv } from "keyv";
import { describe, expect, test } from "vitest";
import { createKeyv, KeyvCacheableMemory } from "../src/keyv-memory.js";

describe("Keyv Cacheable Memory", () => {
	test("should initialize keyv cacheable memory", async () => {
		const keyvCacheableMemory = new KeyvCacheableMemory();
		expect(keyvCacheableMemory).toBeDefined();
		const keyv = new Keyv({ store: keyvCacheableMemory });
		expect(keyv).toBeDefined();
	});
	test("should set namespace for keyv cacheable memory", async () => {
		const namespace = "ns1";
		const keyvCacheableMemory = new KeyvCacheableMemory({ namespace });
		expect(keyvCacheableMemory.namespace).toBe(namespace);
		keyvCacheableMemory.namespace = "ns2";
		expect(keyvCacheableMemory.namespace).toBe("ns2");
	});
	test("should set options for keyv cacheable memory", async () => {
		const keyvCacheableMemory = new KeyvCacheableMemory({
			ttl: 1000,
			lruSize: 1000,
		});
		expect(keyvCacheableMemory).toBeDefined();
		const keyv = new Keyv({ store: keyvCacheableMemory });
		expect(keyv).toBeDefined();
	});
	test("should get undefined from keyv cacheable memory", async () => {
		const keyvCacheableMemory = new KeyvCacheableMemory();
		const keyv = new Keyv({ store: keyvCacheableMemory });
		const value = (await keyv.get("key")) as string | undefined;
		expect(value).toBe(undefined);
	});
	test("should set and get value from keyv cacheable memory", async () => {
		const keyvCacheableMemory = new KeyvCacheableMemory();
		const keyv = new Keyv({ store: keyvCacheableMemory });
		await keyv.set("key", "value");
		const value = await keyv.get<string>("key");
		expect(value).toBe("value");
	});
	test("should delete value from keyv cacheable memory", async () => {
		const keyvCacheableMemory = new KeyvCacheableMemory();
		const keyv = new Keyv({ store: keyvCacheableMemory });
		await keyv.set("key", "value");
		await keyv.delete("key");
		const value = await keyv.get<string>("key");
		expect(value).toBe(undefined);
	});
	test("should clear keyv cacheable memory", async () => {
		const keyvCacheableMemory = new KeyvCacheableMemory();
		const keyv = new Keyv({ store: keyvCacheableMemory });
		await keyv.set("key", "value");
		await keyv.clear();
		const value = await keyv.get<string>("key");
		expect(value).toBe(undefined);
	});
	test("should check if key exists in keyv cacheable memory", async () => {
		const keyvCacheableMemory = new KeyvCacheableMemory();
		const keyv = new Keyv({ store: keyvCacheableMemory });
		await keyv.set("key", "value");
		const exists = await keyv.has("key");
		expect(exists).toBe(true);
	});
	test("should get many values from keyv cacheable memory", async () => {
		const keyvCacheableMemory = new KeyvCacheableMemory();
		const keyv = new Keyv({ store: keyvCacheableMemory });
		await keyv.set("key", "value");
		const values = await keyv.get(["key"]);
		expect(values).toEqual(["value"]);
	});
	test("should delete many values from keyv cacheable memory", async () => {
		const keyvCacheableMemory = new KeyvCacheableMemory();
		const keyv = new Keyv({ store: keyvCacheableMemory });
		await keyv.set("key", "value");
		await keyv.delete(["key"]);
		const value = await keyv.get<string>("key");
		expect(value).toBe(undefined);
	});
	test("should set many values in keyv cacheable memory", async () => {
		const keyvCacheableMemory = new KeyvCacheableMemory();
		await keyvCacheableMemory.setMany([
			{ key: "key", value: "value" },
			{ key: "key1", value: "value1" },
		]);
		const value = await keyvCacheableMemory.get("key1");
		expect(value).toBe("value1");
	});
	test("should keep falsy values in has(), get(), and getMany()", async () => {
		const keyvCacheableMemory = new KeyvCacheableMemory();
		const falsyValues = [0, false, "", null, NaN, 0n];
		const keys = falsyValues.map((_, index) => `falsy${index}`);
		await keyvCacheableMemory.setMany(
			falsyValues.map((value, index) => ({ key: keys[index], value })),
		);
		for (const [index, value] of falsyValues.entries()) {
			expect(await keyvCacheableMemory.has?.(keys[index])).toBe(true);
			expect(await keyvCacheableMemory.get(keys[index])).toBe(value);
		}

		expect(await keyvCacheableMemory.getMany(keys)).toEqual(falsyValues);
	});
	test("should be able to get the store based on namespace", async () => {
		const cache = new KeyvCacheableMemory();
		await cache.set("key1", "default");
		expect(await cache.get("key1")).toBe("default");
		cache.namespace = "ns1";
		expect(await cache.get("key1")).toBe(undefined);
		expect(cache.store.get("key1")).toBe(undefined);
		await cache.set("key1", "ns1");
		expect(await cache.get("key1")).toBe("ns1");
		expect(cache.store.get("key1")).toBe("ns1");
		cache.namespace = undefined;
		expect(await cache.get("key1")).toBe("default");
		expect(cache.store.get("key1")).toBe("default");
	});

	test("should be able to createKeyv with cacheable memory store", async () => {
		const keyv = createKeyv({ ttl: 1000, lruSize: 1000 });
		expect(keyv).toBeDefined();
		expect(keyv.store).toBeInstanceOf(KeyvCacheableMemory);
		expect((keyv.store as KeyvCacheableMemory).opts.ttl).toBe(1000);
	});
});

describe("Keyv Cacheable Memory - Keyv 6 storage adapter", () => {
	const hour = 60 * 60 * 1000;

	test("set() uses the third argument as an absolute expiry time", async () => {
		const adapter = new KeyvCacheableMemory();
		const expires = Date.now() + hour;
		expect(await adapter.set("key", "value", expires)).toBe(true);
		expect(adapter.store.getRaw("key")?.expires).toBe(expires);
	});

	test("set() uses the default ttl of the store when Keyv gives no expiry time", async () => {
		const keyv = createKeyv({ ttl: "1h" });
		const before = Date.now();
		await keyv.set("key", "value");
		const expires = (keyv.store as KeyvCacheableMemory).store.getRaw("key")
			?.expires as number;
		expect(expires).toBeGreaterThanOrEqual(before + hour);
		expect(expires).toBeLessThanOrEqual(Date.now() + hour);
	});

	test("setMany() gives one result and one expiry time for each entry", async () => {
		const keyv = createKeyv();
		const before = Date.now();
		const results = await keyv.setMany([
			{ key: "ttl", value: "value", ttl: hour },
			{ key: "no-ttl", value: "value" },
		]);
		expect(results).toEqual([true, true]);
		const { store } = keyv.store as KeyvCacheableMemory;
		const expires = store.getRaw("ttl")?.expires as number;
		expect(expires).toBeGreaterThanOrEqual(before + hour);
		expect(expires).toBeLessThanOrEqual(Date.now() + hour);
		expect(store.getRaw("no-ttl")?.expires).toBeUndefined();
		expect(await keyv.get(["ttl", "no-ttl"])).toEqual(["value", "value"]);
	});

	test("delete() and deleteMany() give one result for each key", async () => {
		const keyv = createKeyv();
		await keyv.setMany([
			{ key: "key1", value: "value1" },
			{ key: "key2", value: "value2" },
			{ key: "key3", value: "value3" },
		]);
		expect(await keyv.delete("key1")).toBe(true);
		expect(await keyv.deleteMany(["key2", "key3"])).toEqual([true, true]);
		expect(await keyv.get(["key1", "key2", "key3"])).toEqual([
			undefined,
			undefined,
			undefined,
		]);
	});

	test("hasMany() gives one result for each key when Keyv does not check the expiry time", async () => {
		const keyv = new Keyv({
			store: new KeyvCacheableMemory(),
			checkExpired: false,
		});
		await keyv.set("key", "value");
		expect(await keyv.hasMany(["key", "missing"])).toEqual([true, false]);
	});

	test("createKeyv() stores a value without serialization", async () => {
		const keyv = createKeyv();
		const value = new Map([["a", 10n]]);
		await keyv.set("key", value);
		expect(await keyv.get("key")).toEqual(value);
	});

	test("sends the error event of each namespace store to the Keyv instance", async () => {
		const keyv = createKeyv({ namespace: "ns1" });
		const errors: Error[] = [];
		keyv.on("error", (error: Error) => {
			errors.push(error);
		});
		const adapter = keyv.store as KeyvCacheableMemory;
		// The LRU size limit is the only error that the memory store emits.
		adapter.store.lruSize = 2 ** 25;
		keyv.namespace = "ns2";
		adapter.store.lruSize = 2 ** 25;
		expect(errors.map((error) => error.message)).toEqual([
			"LRU size cannot be larger than 16777216 due to Map limitations.",
			"LRU size cannot be larger than 16777216 due to Map limitations.",
		]);
	});
});
