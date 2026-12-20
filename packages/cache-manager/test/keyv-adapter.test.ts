// biome-ignore-all lint/suspicious/noExplicitAny: test file
import { faker } from "@faker-js/faker";
import { redisStore as redisYetStore } from "cache-manager-redis-yet";
import { Keyv } from "keyv";
import { describe, expect, it, vi } from "vitest";
import {
	type CacheManagerStore,
	createCache,
	KeyvAdapter,
} from "../src/index.js";

// Database 1 keeps flushDb away from the shared Redis database.
function createRedisYetStore() {
	return redisYetStore({ url: "redis://localhost:6379/1" });
}

const mockCacheManagerStore: CacheManagerStore = {
	name: "MockCacheManagerStore",
	isCacheable: vi.fn((value: unknown) => value !== undefined),
	get: vi.fn(async (key: string) => `Value for ${key}`),
	mget: vi.fn(async (...keys: string[]) =>
		keys.map((key) => `Value for ${key}`),
	),
	set: vi.fn(
		async (key: string, value: any, ttl?: number) =>
			`Set ${key} to ${value} with TTL ${ttl}`,
	),
	mset: vi.fn(async () => undefined),
	del: vi.fn(async () => undefined),
	mdel: vi.fn(async () => undefined),
	ttl: vi.fn(async () => 0),
	keys: vi.fn(async () => ["key1", "key2", "key3"]),
	reset: vi.fn(async () => undefined),
	on: vi.fn((event: string) => {
		console.log(`Event ${event} registered.`);
	}),
	disconnect: vi.fn(async () => undefined),
};

describe("keyv-adapter", async () => {
	it("able to handle redis yet third party conversion", async () => {
		const store = await createRedisYetStore();
		const adapter = new KeyvAdapter(store);
		const keyv = new Keyv({ store: adapter });
		const cache = createCache({ stores: [keyv] });
		const key = faker.string.alpha(20);
		const value = faker.string.sample();
		await cache.set(key, value);
		const result = await cache.get(key);
		expect(result).toEqual(value);
	});

	it("returns undefined on get", async () => {
		const store = await createRedisYetStore();
		const adapter = new KeyvAdapter(store);
		const keyv = new Keyv({ store: adapter });
		const cache = createCache({ stores: [keyv] });
		const result = await cache.get("key");
		expect(result).toBeUndefined();
	});

	it("deletes a key", async () => {
		const store = await createRedisYetStore();
		const adapter = new KeyvAdapter(store);
		const keyv = new Keyv({ store: adapter });
		const cache = createCache({ stores: [keyv] });
		const key = faker.string.alpha(20);
		const value = faker.string.sample();
		await cache.set(key, value);
		const result = await cache.get(key);
		expect(result).toEqual(value);
		await cache.del(key);
		const result2 = await cache.get(key);
		expect(result2).toBeUndefined();
	});

	it("clears the cache", async () => {
		const store = await createRedisYetStore();
		const adapter = new KeyvAdapter(store);
		const keyv = new Keyv({ store: adapter });
		const cache = createCache({ stores: [keyv] });
		const key = faker.string.alpha(20);
		const value = faker.string.sample();
		await cache.set(key, value);
		const result = await cache.get(key);
		expect(result).toEqual(value);
		await cache.clear();
		const result2 = await cache.get(key);
		expect(result2).toBeUndefined();
	});

	it("returns false on has", async () => {
		const store = await createRedisYetStore();
		const adapter = new KeyvAdapter(store);
		const keyv = new Keyv({ store: adapter });
		const result = await keyv.has("key");
		expect(result).toEqual(false);
	});

	it("returns true on has", async () => {
		const store = await createRedisYetStore();
		const adapter = new KeyvAdapter(store);
		const keyv = new Keyv({ store: adapter });
		const key = faker.string.alpha(20);
		const value = faker.string.sample();
		await keyv.set(key, value);
		const result = await keyv.has(key);
		expect(result).toEqual(true);
	});

	it("gets many keys", async () => {
		const store = await createRedisYetStore();
		const adapter = new KeyvAdapter(store);
		const keyv = new Keyv({ store: adapter });
		const cache = createCache({ stores: [keyv] });
		const list = [
			{ key: faker.string.alpha(20), value: faker.string.sample() },
			{ key: faker.string.alpha(20), value: faker.string.sample() },
		];

		await cache.mset(list);
		const keyvResult = await keyv.get(list.map(({ key }) => key));
		expect(keyvResult).toEqual(list.map(({ value }) => value));
		const result = await cache.mget(list.map(({ key }) => key));
		expect(result).toEqual([list[0].value, list[1].value]);
	});

	it("should delete many keys", async () => {
		const store = await createRedisYetStore();
		const adapter = new KeyvAdapter(store);
		const keyv = new Keyv({ store: adapter });
		const list = [
			{ key: faker.string.alpha(20), value: faker.string.sample() },
			{ key: faker.string.alpha(20), value: faker.string.sample() },
		];

		await keyv.set(list[0].key, list[0].value);
		await keyv.set(list[1].key, list[1].value);
		await keyv.delete(list.map(({ key }) => key));
		const result = await keyv.get(list.map(({ key }) => key));
		expect(result).toEqual([undefined, undefined]);
	});

	it("should disconnect", async () => {
		// Store without disconnect
		const storeNoDisconnect = await createRedisYetStore();
		const adapterNoDisconnect = new KeyvAdapter(storeNoDisconnect);
		const keyvNoDisconnect = new Keyv({ store: adapterNoDisconnect });

		await keyvNoDisconnect.disconnect();

		// Store with disconnect
		const adapterWithDisconnect = new KeyvAdapter(mockCacheManagerStore);
		const keyvWithDisconnect = new Keyv({ store: adapterWithDisconnect });

		await keyvWithDisconnect.disconnect();
		expect(mockCacheManagerStore.disconnect).toBeCalled();
	});
});

// A legacy cache-manager store that keeps its entries in a Map.
// It records the TTL of each write and each listener of each event.
function createLegacyStore() {
	const entries = new Map<string, unknown>();
	const ttls = new Map<string, number | undefined>();
	const listeners = new Map<string, Array<(...arguments_: any[]) => void>>();
	const store: CacheManagerStore = {
		name: "LegacyStore",
		get: async (key) => entries.get(key),
		mget: async (...keys) => keys.map((key) => entries.get(key)),
		async set(key, value, ttl) {
			entries.set(key, value);
			ttls.set(key, ttl);
		},
		mset: async () => undefined,
		async del(key) {
			entries.delete(key);
		},
		async mdel(...keys) {
			for (const key of keys) {
				entries.delete(key);
			}
		},
		ttl: async () => 0,
		keys: async () => [...entries.keys()],
		async reset() {
			entries.clear();
		},
		on(event, listener) {
			listeners.set(event, [...(listeners.get(event) ?? []), listener]);
		},
	};

	const emit = (event: string, ...arguments_: unknown[]) => {
		for (const listener of listeners.get(event) ?? []) {
			listener(...arguments_);
		}
	};

	return { store, entries, ttls, emit };
}

describe("keyv-adapter as a Keyv 6 storage adapter", () => {
	it("adds the namespace of Keyv to each key", async () => {
		const { store, entries } = createLegacyStore();
		const keyv = new Keyv({ store: new KeyvAdapter(store), namespace: "ns" });

		await keyv.set("a", "value a");
		await keyv.setMany([
			{ key: "b", value: "value b" },
			{ key: "c", value: "value c" },
		]);

		expect([...entries.keys()]).toEqual(["ns:a", "ns:b", "ns:c"]);
		await expect(keyv.get("a")).resolves.toEqual("value a");
		await expect(keyv.getMany(["b", "c", "d"])).resolves.toEqual([
			"value b",
			"value c",
			undefined,
		]);

		await keyv.delete("a");
		await expect(keyv.deleteMany(["b", "d"])).resolves.toEqual([true, true]);

		expect([...entries.keys()]).toEqual(["ns:c"]);
	});

	it("gives the time that remains to the legacy store as the ttl", async () => {
		const { store, ttls } = createLegacyStore();
		const keyv = new Keyv({ store: new KeyvAdapter(store) });

		await keyv.set("with ttl", "value", 60_000);
		await keyv.set("no ttl", "value");
		await expect(
			keyv.setMany([
				{ key: "many with ttl", value: "value", ttl: 30_000 },
				{ key: "many no ttl", value: "value" },
			]),
		).resolves.toEqual([true, true]);

		expect(ttls.get("with ttl")).toBeGreaterThan(59_000);
		expect(ttls.get("with ttl")).toBeLessThanOrEqual(60_000);
		expect(ttls.get("many with ttl")).toBeGreaterThan(29_000);
		expect(ttls.get("many with ttl")).toBeLessThanOrEqual(30_000);
		expect(ttls.has("no ttl")).toBe(true);
		expect(ttls.get("no ttl")).toBeUndefined();
		expect(ttls.has("many no ttl")).toBe(true);
		expect(ttls.get("many no ttl")).toBeUndefined();
	});

	it("deletes the key when set() gets an expiry time in the past", async () => {
		const { store, entries } = createLegacyStore();
		const adapter = new KeyvAdapter(store);
		await adapter.set("key", "value");

		await expect(adapter.set("key", "new value", Date.now() - 1)).resolves.toBe(
			true,
		);

		expect(entries.has("key")).toBe(false);
	});

	it("reads the legacy store in has() and hasMany() when Keyv does not check the expiry", async () => {
		const { store } = createLegacyStore();
		const keyv = new Keyv({
			store: new KeyvAdapter(store),
			namespace: "ns",
			checkExpired: false,
		});
		await keyv.set("key", "value");

		await expect(keyv.has("key")).resolves.toBe(true);
		await expect(keyv.has("no key")).resolves.toBe(false);
		await expect(keyv.hasMany(["key", "no key"])).resolves.toEqual([
			true,
			false,
		]);
	});

	it("gives the error event of the legacy store to Keyv", () => {
		const { store, emit } = createLegacyStore();
		const keyv = new Keyv({ store: new KeyvAdapter(store) });
		const errorListener = vi.fn();
		keyv.on("error", errorListener);
		const error = new Error("legacy store error");

		emit("error", error);

		expect(errorListener).toHaveBeenCalledWith(error);
	});

	it("stops the events of the legacy store after once() and off()", () => {
		const { store, emit } = createLegacyStore();
		const adapter = new KeyvAdapter(store);
		const onceListener = vi.fn();
		const removedListener = vi.fn();
		const keptListener = vi.fn();
		adapter.once("error", onceListener);
		adapter.on("error", removedListener);
		adapter.on("error", keptListener);
		adapter.off("error", removedListener);

		emit("error", new Error("first"));
		emit("error", new Error("second"));

		expect(onceListener).toHaveBeenCalledTimes(1);
		expect(removedListener).not.toHaveBeenCalled();
		expect(keptListener).toHaveBeenCalledTimes(2);
	});
});
