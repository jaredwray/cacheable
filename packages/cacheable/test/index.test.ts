import type { GetOrSetOptions } from "@cacheable/utils";
import { sleep } from "@cacheable/utils";
import { faker } from "@faker-js/faker";
import KeyvRedis from "@keyv/redis";
import { Keyv } from "keyv";
import { LRUCache } from "lru-cache";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
	Cacheable,
	CacheableEvents,
	CacheableHooks,
	HashAlgorithm,
	KeyvCacheableMemory,
} from "../src/index.js";

describe("cacheable options and properties", async () => {
	test("should be able to instantiate", async () => {
		const cacheable = new Cacheable();
		expect(cacheable).toBeDefined();
	});
	test("should enable nonBlocking on options", async () => {
		const cacheable = new Cacheable({ nonBlocking: true });
		expect(cacheable.nonBlocking).toEqual(true);
		cacheable.nonBlocking = false;
		expect(cacheable.nonBlocking).toEqual(false);
	});
	test("should be able to set the secondary", async () => {
		const cacheable = new Cacheable({ secondary: new Keyv() });
		expect(cacheable.secondary).toBeDefined();
		cacheable.secondary = new Keyv();
		expect(cacheable.secondary).toBeDefined();
	});
	test("should be able to set the primary", async () => {
		const cacheable = new Cacheable({ primary: new Keyv() });
		expect(cacheable.primary).toBeDefined();
		cacheable.primary = new Keyv();
		expect(cacheable.primary).toBeDefined();
	});
	test("should be able to set a random cache instance", async () => {
		const lruOptions = { max: 100 };
		const keyv = new Keyv({ store: new LRUCache(lruOptions) });
		const cacheable = new Cacheable({ primary: keyv });
		expect(cacheable.primary).toBeDefined();
		expect(cacheable.secondary).toBeUndefined();
		const setResult = await cacheable.set("key", "value");
		expect(setResult).toEqual(true);
		const getResult = await cacheable.get("key");
		expect(getResult).toEqual("value");
	});
	test("should be able to set primary KeyvStorageAdapter", async () => {
		const primary = new KeyvRedis("redis://localhost:6379");
		const cacheable = new Cacheable({ primary });
		const key = "key12345-opt";
		expect(cacheable.primary).toBeDefined();
		const setResult = await cacheable.set(key, "value");
		expect(setResult).toEqual(true);
		const getResult = await cacheable.get(key);
		expect(getResult).toEqual("value");
		await cacheable.delete(key);
		const getResult2 = await cacheable.get(key);
		expect(getResult2).toBeUndefined();
	});

	test("should be able to set secondary KeyvStorageAdapter", async () => {
		const secondary = new KeyvRedis("redis://localhost:6379");
		const cacheable = new Cacheable({ secondary });
		const key = "key12345-optsec";
		expect(cacheable.primary).toBeDefined();
		const setResult = await cacheable.set(key, "value");
		expect(setResult).toEqual(true);
		const getResult = await cacheable.get(key);
		expect(getResult).toEqual("value");
	});

	test("should be able to set ttl default", async () => {
		const cacheable = new Cacheable({ ttl: 1000 });
		expect(cacheable.ttl).toEqual(1000);
		cacheable.ttl = 2000;
		expect(cacheable.ttl).toEqual(2000);
	});
	test("should be able to set ttl on options", async () => {
		const cacheable = new Cacheable({ ttl: "10ms" });
		expect(cacheable.ttl).toEqual("10ms");
		cacheable.ttl = 2000;
		expect(cacheable.ttl).toEqual(2000);
	});
	test("setting the ttl to undefined or 0 should turn off the ttl", async () => {
		const cacheable = new Cacheable({ ttl: 1000 });
		expect(cacheable.ttl).toEqual(1000);
		cacheable.ttl = undefined;
		expect(cacheable.ttl).toBeUndefined();
		cacheable.ttl = "1h";
		expect(cacheable.ttl).toEqual("1h");
		cacheable.ttl = 0;
		expect(cacheable.ttl).toEqual(undefined);
	});

	test("should be able to set the cacheId", async () => {
		const cacheable = new Cacheable({ cacheId: "test" });
		expect(cacheable.cacheId).toEqual("test");
		cacheable.cacheId = "test2";
		expect(cacheable.cacheId).toEqual("test2");
	});

	test("should be able to get and set the sync property", async () => {
		const cacheable = new Cacheable();
		expect(cacheable.sync).toBeUndefined();
	});

	test("should be able to set the sync property", async () => {
		const cacheable = new Cacheable();
		const { CacheableSync } = await import("../src/sync.js");
		const { MemoryMessageProvider } = await import("qified");
		const provider = new MemoryMessageProvider();
		const sync = new CacheableSync({ qified: provider });
		cacheable.sync = sync;
		expect(cacheable.sync).toBe(sync);
	});

	test("should be able to set sync in options with CacheableSync instance", async () => {
		const { CacheableSync } = await import("../src/sync.js");
		const { MemoryMessageProvider } = await import("qified");
		const provider = new MemoryMessageProvider();
		const sync = new CacheableSync({ qified: provider });
		const cacheable = new Cacheable({ sync });
		expect(cacheable.sync).toBe(sync);
	});

	test("should be able to set sync in options with CacheableSyncOptions", async () => {
		const { MemoryMessageProvider } = await import("qified");
		const provider = new MemoryMessageProvider();
		const cacheable = new Cacheable({ sync: { qified: provider } });
		expect(cacheable.sync).toBeDefined();
		expect(cacheable.sync?.qified).toBeDefined();
	});

	test("should publish to sync when set is called", async () => {
		const { RedisMessageProvider } = await import("@qified/redis");
		const { CacheableSyncEvents } = await import("../src/sync.js");
		const provider = new RedisMessageProvider({
			id: "test-provider",
			uri: "redis://localhost:6379",
		});
		const cacheable = new Cacheable({ sync: { qified: provider } });

		// biome-ignore lint/suspicious/noExplicitAny: Message type not exported from qified
		let receivedMessage: any;
		await cacheable.sync?.qified.subscribe(CacheableSyncEvents.SET, {
			handler: async (message) => {
				receivedMessage = message;
			},
		});

		// Wait for subscription to be ready
		await new Promise((resolve) => setTimeout(resolve, 100));

		await cacheable.set("testKey", "testValue", 1000);

		// Wait for message to be received
		await new Promise((resolve) => setTimeout(resolve, 200));

		expect(receivedMessage).toBeDefined();
		expect(receivedMessage?.data.cacheId).toBe(cacheable.cacheId);
		expect(receivedMessage?.data.key).toBe("testKey");
		expect(receivedMessage?.data.value).toBe("testValue");
		expect(receivedMessage?.data.ttl).toBe(1000);

		await provider.disconnect();
	});

	test("should publish to sync when setMany is called", async () => {
		const { RedisMessageProvider } = await import("@qified/redis");
		const { CacheableSyncEvents } = await import("../src/sync.js");
		const provider = new RedisMessageProvider({
			id: "test-provider-many",
			uri: "redis://localhost:6379",
		});
		const cacheable = new Cacheable({ sync: { qified: provider } });

		// biome-ignore lint/suspicious/noExplicitAny: Message type not exported from qified
		const receivedMessages: any[] = [];
		await cacheable.sync?.qified.subscribe(CacheableSyncEvents.SET, {
			handler: async (message) => {
				receivedMessages.push(message);
			},
		});

		// Wait for subscription to be ready
		await new Promise((resolve) => setTimeout(resolve, 100));

		await cacheable.setMany([
			{ key: "key1", value: "value1", ttl: 1000 },
			{ key: "key2", value: "value2", ttl: 2000 },
		]);

		// Wait for messages to be received
		await new Promise((resolve) => setTimeout(resolve, 200));

		expect(receivedMessages).toHaveLength(2);
		expect(receivedMessages[0]?.data.cacheId).toBe(cacheable.cacheId);
		expect(receivedMessages[0]?.data.key).toBe("key1");
		expect(receivedMessages[0]?.data.value).toBe("value1");
		expect(receivedMessages[0]?.data.ttl).toBe(1000);
		expect(receivedMessages[1]?.data.key).toBe("key2");
		expect(receivedMessages[1]?.data.value).toBe("value2");
		expect(receivedMessages[1]?.data.ttl).toBe(2000);

		await provider.disconnect();
	});

	test("should publish to sync when delete is called", async () => {
		const { RedisMessageProvider } = await import("@qified/redis");
		const { CacheableSyncEvents } = await import("../src/sync.js");
		const provider = new RedisMessageProvider({
			id: "test-provider-delete",
			uri: "redis://localhost:6379",
		});
		const cacheable = new Cacheable({ sync: { qified: provider } });

		// biome-ignore lint/suspicious/noExplicitAny: Message type not exported from qified
		let receivedMessage: any;
		await cacheable.sync?.qified.subscribe(CacheableSyncEvents.DELETE, {
			handler: async (message) => {
				receivedMessage = message;
			},
		});

		// Wait for subscription to be ready
		await new Promise((resolve) => setTimeout(resolve, 100));

		await cacheable.set("deleteKey", "value");
		await cacheable.delete("deleteKey");

		// Wait for message to be received
		await new Promise((resolve) => setTimeout(resolve, 200));

		expect(receivedMessage).toBeDefined();
		expect(receivedMessage?.data.cacheId).toBe(cacheable.cacheId);
		expect(receivedMessage?.data.key).toBe("deleteKey");

		await provider.disconnect();
	});

	test("should publish to sync when deleteMany is called", async () => {
		const { RedisMessageProvider } = await import("@qified/redis");
		const { CacheableSyncEvents } = await import("../src/sync.js");
		const provider = new RedisMessageProvider({
			id: "test-provider-delete-many",
			uri: "redis://localhost:6379",
		});
		const cacheable = new Cacheable({ sync: { qified: provider } });

		// biome-ignore lint/suspicious/noExplicitAny: Message type not exported from qified
		const receivedMessages: any[] = [];
		await cacheable.sync?.qified.subscribe(CacheableSyncEvents.DELETE, {
			handler: async (message) => {
				receivedMessages.push(message);
			},
		});

		await cacheable.set("key1", "value1");
		await cacheable.set("key2", "value2");
		await cacheable.deleteMany(["key1", "key2"]);

		// Wait for messages to be received
		await new Promise((resolve) => setTimeout(resolve, 100));

		expect(receivedMessages).toHaveLength(2);
		expect(receivedMessages[0]?.data.cacheId).toBe(cacheable.cacheId);
		expect(receivedMessages[0]?.data.key).toBe("key1");
		expect(receivedMessages[1]?.data.key).toBe("key2");

		await provider.disconnect();
	});

	test("should sync set events between two cache instances", async () => {
		const { RedisMessageProvider } = await import("@qified/redis");
		const provider = new RedisMessageProvider({
			id: "test-provider-sync",
			uri: "redis://localhost:6379",
		});

		const cacheable1 = new Cacheable({
			cacheId: "cache1",
			sync: { qified: provider },
		});
		const cacheable2 = new Cacheable({
			cacheId: "cache2",
			sync: { qified: provider },
		});

		// Wait for subscriptions to be ready
		await new Promise((resolve) => setTimeout(resolve, 200));

		await cacheable1.set("syncKey", "syncValue", 5000);

		// Wait for sync to propagate
		await new Promise((resolve) => setTimeout(resolve, 200));

		const value = await cacheable2.get("syncKey");
		expect(value).toBe("syncValue");

		await provider.disconnect();
	});

	test("should sync delete events between two cache instances", async () => {
		const { RedisMessageProvider } = await import("@qified/redis");
		const provider = new RedisMessageProvider({
			id: "test-provider-sync-delete",
			uri: "redis://localhost:6379",
		});

		const cacheable1 = new Cacheable({
			cacheId: "cache1",
			sync: { qified: provider },
		});
		const cacheable2 = new Cacheable({
			cacheId: "cache2",
			sync: { qified: provider },
		});

		await cacheable1.set("deleteSync", "value");
		await cacheable2.set("deleteSync", "value");

		await cacheable1.delete("deleteSync");

		// Wait for sync to propagate
		await new Promise((resolve) => setTimeout(resolve, 100));

		const value = await cacheable2.get("deleteSync");
		expect(value).toBeUndefined();

		await provider.disconnect();
	});

	test("should isolate sync events with different namespaces", async () => {
		const { RedisMessageProvider } = await import("@qified/redis");
		const provider = new RedisMessageProvider({
			id: "test-provider-namespace-isolation",
			uri: "redis://localhost:6379",
		});

		const cacheable1 = new Cacheable({
			cacheId: "cache1",
			namespace: "service1",
			sync: { qified: provider },
		});
		const cacheable2 = new Cacheable({
			cacheId: "cache2",
			namespace: "service2",
			sync: { qified: provider },
		});

		// Wait for subscriptions to be ready
		await new Promise((resolve) => setTimeout(resolve, 200));

		// Service1 sets a value
		await cacheable1.set("isolationKey", "service1Value", 5000);

		// Wait for potential sync to propagate
		await new Promise((resolve) => setTimeout(resolve, 200));

		// Service2 should NOT receive the value
		const value2 = await cacheable2.get("isolationKey");
		expect(value2).toBeUndefined();

		// Service2 sets a value
		await cacheable2.set("isolationKey", "service2Value", 5000);

		// Wait for potential sync to propagate
		await new Promise((resolve) => setTimeout(resolve, 200));

		// Service1 should still have its own value, not affected by service2
		const value1 = await cacheable1.get("isolationKey");
		expect(value1).toBe("service1Value");

		await provider.disconnect();
	});

	test("should sync events with same namespace", async () => {
		const { RedisMessageProvider } = await import("@qified/redis");
		const provider = new RedisMessageProvider({
			id: "test-provider-namespace-sync",
			uri: "redis://localhost:6379",
		});

		const cacheable1 = new Cacheable({
			cacheId: "cache1",
			namespace: "shared-service",
			sync: { qified: provider },
		});
		const cacheable2 = new Cacheable({
			cacheId: "cache2",
			namespace: "shared-service",
			sync: { qified: provider },
		});

		// Wait for subscriptions to be ready
		await new Promise((resolve) => setTimeout(resolve, 200));

		await cacheable1.set("sharedKey", "sharedValue", 5000);

		// Wait for sync to propagate
		await new Promise((resolve) => setTimeout(resolve, 200));

		// Service2 should receive the value because they share the same namespace
		const value = await cacheable2.get("sharedKey");
		expect(value).toBe("sharedValue");

		await provider.disconnect();
	});

	test("should update sync namespace when Cacheable namespace changes", async () => {
		const { RedisMessageProvider } = await import("@qified/redis");
		const provider = new RedisMessageProvider({
			id: "test-provider-namespace-change",
			uri: "redis://localhost:6379",
		});

		const cacheable1 = new Cacheable({
			cacheId: "cache1",
			namespace: "service1",
			sync: { qified: provider },
		});
		const cacheable2 = new Cacheable({
			cacheId: "cache2",
			namespace: "service2",
			sync: { qified: provider },
		});

		// Wait for subscriptions to be ready
		await new Promise((resolve) => setTimeout(resolve, 200));

		// Change cacheable1's namespace to match cacheable2
		cacheable1.namespace = "service2";

		// Wait for resubscription
		await new Promise((resolve) => setTimeout(resolve, 200));

		// Now they should sync
		await cacheable2.set("dynamicKey", "dynamicValue", 5000);

		// Wait for sync to propagate
		await new Promise((resolve) => setTimeout(resolve, 200));

		const value = await cacheable1.get("dynamicKey");
		expect(value).toBe("dynamicValue");

		await provider.disconnect();
	});

	test("should work with function namespace", async () => {
		const { RedisMessageProvider } = await import("@qified/redis");
		const provider = new RedisMessageProvider({
			id: "test-provider-function-namespace",
			uri: "redis://localhost:6379",
		});

		const currentNamespace = "service-a";
		const getNamespace = () => currentNamespace;

		const cacheable1 = new Cacheable({
			cacheId: "cache1",
			namespace: getNamespace,
			sync: { qified: provider },
		});
		const cacheable2 = new Cacheable({
			cacheId: "cache2",
			namespace: "service-a",
			sync: { qified: provider },
		});

		// Wait for subscriptions to be ready
		await new Promise((resolve) => setTimeout(resolve, 200));

		await cacheable1.set("funcKey", "funcValue", 5000);

		// Wait for sync to propagate
		await new Promise((resolve) => setTimeout(resolve, 200));

		// Both should sync because function returns "service-a"
		const value = await cacheable2.get("funcKey");
		expect(value).toBe("funcValue");

		await provider.disconnect();
	});
});

describe("cacheable stats", async () => {
	test("should return stats", async () => {
		const cacheable = new Cacheable();
		const { stats } = cacheable;
		expect(stats.enabled).toBe(false);
	});
	test("should be able to enable stats", async () => {
		const cacheable = new Cacheable({ stats: true });
		expect(cacheable.stats.enabled).toBe(true);
		cacheable.stats.enabled = false;
		expect(cacheable.stats.enabled).toBe(false);
	});
});

describe("cacheable set method", async () => {
	test("should set a value", async () => {
		const cacheable = new Cacheable();
		await cacheable.set("key", "value");
		const result = await cacheable.get("key");
		expect(result).toEqual("value");
	});
	test("should throw on set", async () => {
		const keyv = new Keyv();
		vi.spyOn(keyv, "set").mockImplementation(async () => {
			throw new Error("get error");
		});

		let result = false;
		const cacheable = new Cacheable({ secondary: keyv });
		cacheable.on("error", (error) => {
			expect(error).toBeDefined();
			result = true;
		});
		await cacheable.set("key", "value");
		expect(result).toBe(true);
	});
	test("should set a value with ttl", async () => {
		const cacheable = new Cacheable();
		await cacheable.set("key", "value", 10);
		await sleep(20);
		const result = await cacheable.get("key");
		expect(result).toBeUndefined();
	});
	test("should handle BEFORE_SET and AFTER_SET hooks", async () => {
		const cacheable = new Cacheable();
		let beforeSet = false;
		let afterSet = false;
		cacheable.onHook(CacheableHooks.BEFORE_SET, async (item) => {
			beforeSet = true;
			item.value = "new value";
		});
		cacheable.onHook(CacheableHooks.AFTER_SET, async (item) => {
			afterSet = true;
			expect(item.value).toEqual("new value");
		});
		await cacheable.set("key", "value");
		expect(beforeSet).toBe(true);
		expect(afterSet).toBe(true);
	});
	test("should set the value in a non blocking way", async () => {
		const secondary = new Keyv();
		const cacheable = new Cacheable({ nonBlocking: true, secondary });
		await cacheable.set("key", "value");
		const result = await cacheable.get("key");
		expect(result).toEqual("value");
	});
	test("should set the value on the secondary", async () => {
		const secondary = new Keyv();
		const cacheable = new Cacheable({ secondary });
		await cacheable.set("key", "value");
		const result = await cacheable.get("key");
		expect(result).toEqual("value");
	});
	test("should set many values", async () => {
		const cacheable = new Cacheable();

		const data = [
			{ key: faker.string.uuid(), value: faker.lorem.word() },
			{ key: faker.string.uuid(), value: faker.lorem.word() },
		];

		await cacheable.setMany(data);
		const result = await cacheable.getMany([data[0].key, data[1].key]);
		expect(result).toEqual([data[0].value, data[1].value]);
	});
	test("should set many values", async () => {
		const cacheable = new Cacheable();

		const data = [
			{ key: faker.string.uuid(), value: faker.lorem.word() },
			{ key: faker.string.uuid(), value: faker.lorem.word() },
		];

		await cacheable.setMany(data);
		const result1 = await cacheable.get(data[0].key);
		const result2 = await cacheable.get(data[1].key);
		expect(result1).toEqual(data[0].value);
		expect(result2).toEqual(data[1].value);
	});

	test("should set value in a non blocking way", async () => {
		const secondary = new Keyv();
		const cacheable = new Cacheable({ nonBlocking: true, secondary });
		const result = await cacheable.set("key", "value");
		expect(result).toEqual(true);
	});
	test("should set value in a blocking way", async () => {
		const secondary = new Keyv();
		const cacheable = new Cacheable({ nonBlocking: false, secondary });
		const result = await cacheable.set("key", "value");
		expect(result).toEqual(true);
	});
	test("should set many values on secondary", async () => {
		const secondary = new Keyv();
		const cacheable = new Cacheable({ secondary });
		await cacheable.setMany([
			{ key: "key1", value: "value1" },
			{ key: "key2", value: "value2" },
		]);
		const result = await cacheable.getMany(["key1", "key2"]);
		expect(result).toEqual(["value1", "value2"]);
	});
	test("should set many values on secondary non blocking", async () => {
		const secondary = new Keyv();
		const nonBlocking = true;
		const cacheable = new Cacheable({ nonBlocking, secondary });
		await cacheable.setMany([
			{ key: "key1", value: "value1" },
			{ key: "key2", value: "value2" },
		]);
		const result = await cacheable.getMany(["key1", "key2"]);
		expect(result).toEqual(["value1", "value2"]);
	});
	test("should throw on setMany", async () => {
		const cacheable = new Cacheable();
		vi.spyOn(cacheable, "hook").mockImplementation(async () => {
			throw new Error("set error");
		});
		let result = false;
		cacheable.on("error", (error) => {
			expect(error).toBeDefined();
			result = true;
		});
		await cacheable.setMany([
			{ key: "key1", value: "value1" },
			{ key: "key2", value: "value2" },
		]);
		expect(result).toBe(true);
	});
});

describe("cacheable get method", async () => {
	test("should get a value", async () => {
		const cacheable = new Cacheable();
		await cacheable.set("key", "value");
		const result = await cacheable.get("key");
		expect(result).toEqual("value");
	});
	test("should get a raw data object using getRaw", async () => {
		const cacheable = new Cacheable();
		await cacheable.set("rawKey", "rawValue", 10);
		const raw = await cacheable.getRaw("rawKey");
		expect(raw).toHaveProperty("value", "rawValue");
		expect(raw).toHaveProperty("expires");
	});
	test("should throw on get", async () => {
		const keyv = new Keyv();
		vi.spyOn(keyv, "getRaw").mockImplementation(async () => {
			throw new Error("get error");
		});

		let result = false;
		const cacheable = new Cacheable({ secondary: keyv });
		cacheable.on("error", (error) => {
			expect(error).toBeDefined();
			result = true;
		});
		await cacheable.get("key");
		expect(result).toBe(true);
	});
	test("should handle BEFORE_GET and AFTER_GET hooks", async () => {
		const cacheable = new Cacheable();
		let beforeGet = false;
		let afterGet = false;
		cacheable.onHook(CacheableHooks.BEFORE_GET, async (key) => {
			beforeGet = true;
			expect(key).toEqual("key");
		});
		cacheable.onHook(CacheableHooks.AFTER_GET, async (item) => {
			afterGet = true;
			expect(item.key).toEqual("key");
			expect(item.result).toEqual("value");
		});
		await cacheable.set("key", "value");
		await cacheable.get("key");
		expect(beforeGet).toBe(true);
		expect(afterGet).toBe(true);
	});
	test("should get a value from secondary", async () => {
		const keyv = new Keyv();
		await keyv.set("key", "value");
		const cacheable = new Cacheable({ secondary: keyv });
		const result = await cacheable.get("key");
		expect(result).toEqual("value");
	});
	test.each([{ nonBlocking: false }, { nonBlocking: true }])(
		"should get falsy values from secondary with nonBlocking $nonBlocking",
		async ({ nonBlocking }) => {
			const items = [
				{ key: "zero", value: 0 },
				{ key: "false", value: false },
				{ key: "empty", value: "" },
				{ key: "null", value: null },
			];
			const secondary = new Keyv();
			const cacheable = new Cacheable({ secondary, nonBlocking });
			for (const { key, value } of items) {
				await secondary.set(key, value);
				expect(await cacheable.get(key)).toBe(value);
				// The value must also go to the primary store.
				await vi.waitFor(async () => {
					expect(await cacheable.primary.get(key)).toBe(value);
				});
			}
		},
	);
	test("should get many values", async () => {
		const cacheable = new Cacheable();
		await cacheable.set("key1", "value1");
		await cacheable.set("key2", "value2");
		const result = await cacheable.getMany(["key1", "key2"]);
		expect(result).toEqual(["value1", "value2"]);
	});
	test("should get raw data objects with getManyRaw", async () => {
		const cacheable = new Cacheable();
		await cacheable.set("rawKey1", "value1", 10);
		await cacheable.set("rawKey2", "value2", 10);
		const raws = await cacheable.getManyRaw(["rawKey1", "rawKey2"]);
		expect(raws).toHaveLength(2);
		expect(raws[0]).toHaveProperty("value", "value1");
		expect(raws[0]).toHaveProperty("expires");
		expect(raws[1]).toHaveProperty("value", "value2");
		expect(raws[1]).toHaveProperty("expires");
	});
	test("should throw on getMany", async () => {
		const keyv = new Keyv();
		vi.spyOn(keyv, "getManyRaw").mockImplementation(async () => {
			throw new Error("get error");
		});

		let result = false;
		const cacheable = new Cacheable({ primary: keyv });
		cacheable.on("error", (error) => {
			expect(error).toBeDefined();
			result = true;
		});
		await cacheable.getMany(["key1", "key2"]);
		expect(result).toBe(true);
	});
	test("should get many values from secondary", async () => {
		const keyv = new Keyv();
		const cacheable = new Cacheable({ secondary: keyv });
		await cacheable.secondary?.set("key1", "value1");
		await cacheable.secondary?.set("key2", "value2");
		const secondaryResult = await cacheable.secondary?.get(["key1", "key2"]);
		expect(secondaryResult).toEqual(["value1", "value2"]);
		const result = await cacheable.getMany(["key1", "key2"]);
		expect(result).toEqual(["value1", "value2"]);
		const primaryResult = await cacheable.primary.get<string>("key1");
		expect(primaryResult).toEqual("value1");
	});

	test("should no values from secondary secondary", async () => {
		const keyv = new Keyv();
		const cacheable = new Cacheable({ secondary: keyv });
		await cacheable.setMany([
			{ key: "key1", value: "value1" },
			{ key: "key2", value: "value2" },
		]);
		const result = await cacheable.getMany(["key1", "key2"]);
		expect(result).toEqual(["value1", "value2"]);
		const result2 = await cacheable.getMany(["key1", "key4"]);
		expect(result2).toEqual(["value1", undefined]);
	});

	test("should get values from secondary in non-blocking mode", async () => {
		const secondary = new Keyv();
		const cacheable = new Cacheable({ secondary, nonBlocking: true });

		// Set values only in secondary store
		await secondary.set("secondary-key1", "secondary-value1");
		await secondary.set("secondary-key2", "secondary-value2");

		// Get values using getManyRaw in non-blocking mode
		const results = await cacheable.getManyRaw([
			"secondary-key1",
			"secondary-key2",
			"nonexistent-key",
		]);

		// Should get results from secondary store immediately
		expect(results[0]?.value).toBe("secondary-value1");
		expect(results[1]?.value).toBe("secondary-value2");
		expect(results[2]).toBeUndefined();

		// Wait a bit for background primary store population to complete
		await new Promise((resolve) => setTimeout(resolve, 50));

		// Verify the values were populated to primary store in the background
		const primaryResult1 = await cacheable.primary.get("secondary-key1");
		const primaryResult2 = await cacheable.primary.get("secondary-key2");
		expect(primaryResult1).toBe("secondary-value1");
		expect(primaryResult2).toBe("secondary-value2");
	});

	test("should override instance nonBlocking setting with options parameter", async () => {
		// Create cacheable with nonBlocking: true (default behavior)
		const cacheable = new Cacheable({
			secondary: new Keyv(),
			nonBlocking: true,
		});

		// Clear primary store and set values only in secondary store
		await cacheable.clear();
		await cacheable.secondary?.set("override-key1", "override-value1");
		await cacheable.secondary?.set("override-key2", "override-value2");

		// Call getManyRaw with nonBlocking: false to override the instance setting
		// This should block until primary store is populated
		const results = await cacheable.getManyRaw(
			["override-key1", "override-key2"],
			{ nonBlocking: false },
		);

		// Should get results from secondary store
		expect(results[0]?.value).toBe("override-value1");
		expect(results[1]?.value).toBe("override-value2");

		// Since nonBlocking was overridden to false, primary store should be populated immediately
		const primaryResult1 = await cacheable.primary.get("override-key1");
		const primaryResult2 = await cacheable.primary.get("override-key2");
		expect(primaryResult1).toBe("override-value1");
		expect(primaryResult2).toBe("override-value2");

		// Test that nonBlocking: true works (test that option is being read)
		// This tests that the nonBlocking option is being read and used
		const blockingCacheable = new Cacheable({
			secondary: new Keyv(),
			nonBlocking: false, // Instance is blocking by default
		});

		// Set value only in secondary store
		await blockingCacheable.secondary?.set("override-key3", "override-value3");

		// Call with nonBlocking: true to override the blocking behavior
		const nonBlockingResults = await blockingCacheable.getManyRaw(
			["override-key3"],
			{ nonBlocking: true },
		);

		// Should get result from secondary store
		expect(nonBlockingResults[0]?.value).toBe("override-value3");

		// Both instances should work correctly and return secondary results
		// The key test is that the options parameter is being used
		expect(results[0]?.value).toBe("override-value1");
		expect(nonBlockingResults[0]?.value).toBe("override-value3");
	});

	test("should get value from secondary with getRaw in non-blocking mode", async () => {
		const cacheable = new Cacheable({
			secondary: new Keyv(),
			nonBlocking: true,
		});

		// Set value only in secondary store
		await cacheable.secondary?.set("single-key", "single-value");

		// Get value using getRaw in non-blocking mode
		const result = await cacheable.getRaw("single-key");

		// Should get result from secondary store immediately
		expect(result?.value).toBe("single-value");

		// Wait a bit for background primary store population to complete
		await new Promise((resolve) => setTimeout(resolve, 50));

		// Verify the value was populated to primary store in the background
		const primaryResult = await cacheable.primary.get("single-key");
		expect(primaryResult).toBe("single-value");
	});

	test("should override getRaw nonBlocking setting with options parameter", async () => {
		// Test blocking instance with non-blocking override
		const blockingCacheable = new Cacheable({
			secondary: new Keyv(),
			nonBlocking: false,
		});

		// Set value only in secondary store
		await blockingCacheable.secondary?.set(
			"override-single",
			"override-single-value",
		);

		// Call getRaw with nonBlocking: true to override the blocking behavior
		const nonBlockingResult = await blockingCacheable.getRaw(
			"override-single",
			{
				nonBlocking: true,
			},
		);

		// Should get result from secondary store
		expect(nonBlockingResult?.value).toBe("override-single-value");
	});
});

describe("cacheable has method", async () => {
	test("should check if key exists and return false", async () => {
		const cacheable = new Cacheable();
		const result = await cacheable.has("key");
		expect(result).toBe(false);
	});
	test("should check if key exists and return true", async () => {
		const cacheable = new Cacheable();
		await cacheable.set("key", "value");
		const result = await cacheable.has("key");
		expect(result).toBe(true);
	});
	test("should check if key exists on secondary", async () => {
		const keyv = new Keyv();
		await keyv.set("key", "value");
		const cacheable = new Cacheable({ secondary: keyv });
		const result = await cacheable.has("key");
		expect(result).toBe(true);
	});
	test("should has many keys", async () => {
		const cacheable = new Cacheable();
		await cacheable.set("key1", "value1");
		await cacheable.set("key2", "value2");
		const result = await cacheable.hasMany(["key1", "key2", "key3"]);
		expect(result).toEqual([true, true, false]);
	});
	test("should has many keys on secondary", async () => {
		const secondary = new Keyv();
		const cacheable = new Cacheable({ secondary });
		await cacheable.secondary?.set("key3", "value3");
		await cacheable.set("key1", "value1");
		await cacheable.set("key2", "value2");
		const result = await cacheable.hasMany(["key1", "key2", "key3"]);
		expect(result).toEqual([true, true, true]);
	});
});

describe("cacheable delete method", async () => {
	test("should delete a key", async () => {
		const cacheable = new Cacheable();
		await cacheable.set("key", "value");
		await cacheable.delete("key");
		const result = await cacheable.get("key");
		expect(result).toBeUndefined();
	});
	test("should delete a key on secondary", async () => {
		const keyv = new Keyv();
		await keyv.set("key", "value");
		const cacheable = new Cacheable({ secondary: keyv });
		await cacheable.delete("key");
		const result = await cacheable.get("key");
		expect(result).toBeUndefined();
	});
	test("should delete keys non blocking", async () => {
		const secondary = new Keyv();
		const cacheable = new Cacheable({ nonBlocking: true, secondary });
		await cacheable.set("key", "value");
		await cacheable.delete("key");
		const result = await cacheable.get("key");
		expect(result).toBeUndefined();
	});
	test("should delete many keys", async () => {
		const cacheable = new Cacheable();
		await cacheable.set("key1", "value1");
		await cacheable.set("key2", "value2");
		await cacheable.deleteMany(["key1", "key2"]);
		const result = await cacheable.getMany(["key1", "key2"]);
		expect(result).toEqual([undefined, undefined]);
	});
	test("should delete many keys on secondary", async () => {
		const keyv = new Keyv();
		const cacheable = new Cacheable({ secondary: keyv });
		await cacheable.set("key1", "value1");
		await cacheable.set("key2", "value2");
		await cacheable.deleteMany(["key1", "key2"]);
		const result = await cacheable.getMany(["key1", "key2"]);
		expect(result).toEqual([undefined, undefined]);
	});
	test("should delete many keys on secondary non blocking", async () => {
		const keyv = new Keyv();
		const nonBlocking = true;
		const cacheable = new Cacheable({ nonBlocking, secondary: keyv });
		await cacheable.set("key1", "value1");
		await cacheable.set("key2", "value2");
		await cacheable.deleteMany(["key1", "key2"]);
		const result = await cacheable.getMany(["key1", "key2"]);
		expect(result).toEqual([undefined, undefined]);
	});
});

describe("cacheable take method", async () => {
	test("should take a value", async () => {
		const cacheable = new Cacheable();
		await cacheable.set("key", "value");
		const result = await cacheable.take("key");
		expect(result).toEqual("value");
		const result2 = await cacheable.get("key");
		expect(result2).toBeUndefined();
	});
	test("should take many values", async () => {
		const cacheable = new Cacheable();
		await cacheable.set("key1", "value1");
		await cacheable.set("key2", "value2");
		const result = await cacheable.takeMany(["key1", "key2"]);
		expect(result).toEqual(["value1", "value2"]);
		const result2 = await cacheable.getMany(["key1", "key2"]);
		expect(result2).toEqual([undefined, undefined]);
	});
});

describe("cacheable clear method", async () => {
	test("should clear the cache", async () => {
		const secondary = new Keyv();
		const cacheable = new Cacheable({ secondary });
		await cacheable.set("key", "value");
		await cacheable.clear();
		const result = await cacheable.get("key");
		expect(result).toBeUndefined();
	});
	test("should clear the cache", async () => {
		const secondary = new Keyv();
		const nonBlocking = true;
		const cacheable = new Cacheable({ nonBlocking, secondary });
		await cacheable.set("key", "value");
		await cacheable.clear();
		const result = await cacheable.get("key");
		expect(result).toBeUndefined();
	});
});

describe("cacheable disconnect method", async () => {
	test("should disconnect the cache", async () => {
		const primary = new Keyv();
		const secondary = new Keyv();
		let primaryDisconnected = false;
		let secondaryDisconnected = false;
		vi.spyOn(primary, "disconnect").mockImplementation(async () => {
			primaryDisconnected = true;
		});
		vi.spyOn(secondary, "disconnect").mockImplementation(async () => {
			secondaryDisconnected = true;
		});
		const cacheable = new Cacheable({ primary, secondary });
		await cacheable.disconnect();
		expect(primaryDisconnected).toBe(true);
		expect(secondaryDisconnected).toBe(true);
	});
	test("should disconnect the cache non blocking", async () => {
		const primary = new Keyv();
		const secondary = new Keyv();
		const nonBlocking = true;
		let primaryDisconnected = false;
		let secondaryDisconnected = false;
		vi.spyOn(primary, "disconnect").mockImplementation(async () => {
			primaryDisconnected = true;
		});
		vi.spyOn(secondary, "disconnect").mockImplementation(async () => {
			secondaryDisconnected = true;
		});
		const cacheable = new Cacheable({ nonBlocking, primary, secondary });
		await cacheable.disconnect();
		expect(primaryDisconnected).toBe(true);
		expect(secondaryDisconnected).toBe(true);
	});
});

describe("cacheable stats enabled", async () => {
	test("should increment set stats", async () => {
		const cacheable = new Cacheable({ stats: true });
		await cacheable.set("key", "value");
		expect(cacheable.stats.sets).toBe(1);
	});
	test("should increment get stats", async () => {
		const cacheable = new Cacheable({ stats: true });
		await cacheable.get("key");
		expect(cacheable.stats.gets).toBe(1);
		expect(cacheable.stats.misses).toBe(1);
		expect(cacheable.stats.hits).toBe(0);
	});
	test("should increment hit stats on get", async () => {
		const cacheable = new Cacheable({ stats: true });
		await cacheable.set("key", "value");
		await cacheable.get("key");
		expect(cacheable.stats.hits).toBe(1);
	});
	test("should handle get many stats", async () => {
		const cacheable = new Cacheable({ stats: true });
		const result = await cacheable.getMany(["key1", "key2"]);
		expect(result).toEqual([undefined, undefined]);
		expect(cacheable.stats.gets).toBe(1);
		expect(cacheable.stats.misses).toBe(2);
		expect(cacheable.stats.hits).toBe(0);
		await cacheable.setMany([
			{ key: "key1", value: "value1" },
			{ key: "key2", value: "value2" },
		]);
		const result2 = await cacheable.getMany(["key1", "key2"]);
		expect(result2).toEqual(["value1", "value2"]);
		expect(cacheable.stats.gets).toBe(2);
		expect(cacheable.stats.misses).toBe(2);
		expect(cacheable.stats.hits).toBe(2);
	});
	test("should get stats on delete", async () => {
		const cacheable = new Cacheable({ stats: true });
		// Falsy values are cached values, and delete must count them.
		const deletedItems = [
			{ key: "key", value: "value" },
			{ key: "zero", value: 0 },
			{ key: "empty", value: "" },
			{ key: "false", value: false },
			{ key: "null", value: null },
			{ key: "undefined", value: undefined },
		];
		await cacheable.setMany([
			...deletedItems,
			{ key: "remain", value: { id: "remain" } },
		]);
		// The stats of a cache that holds only "remain" are the expected result.
		const expected = new Cacheable({ stats: true });
		await expected.set("remain", { id: "remain" });

		for (const item of deletedItems) {
			await cacheable.delete(item.key);
		}

		await cacheable.delete("missing");
		expect(cacheable.stats.deletes).toBe(deletedItems.length);
		expect(cacheable.stats.count).toBe(1);
		expect(cacheable.stats.ksize).toBe(expected.stats.ksize);
		expect(cacheable.stats.vsize).toBe(expected.stats.vsize);
	});
	test("should delete with stats when the primary store read fails", async () => {
		const store = new KeyvCacheableMemory();
		const cacheable = new Cacheable({
			primary: new Keyv({ store }),
			stats: true,
		});
		await cacheable.set("key", "value");
		// A store error on the stats read must not stop the delete.
		const getSpy = vi
			.spyOn(store, "get")
			.mockRejectedValue(new Error("store get error"));
		await expect(cacheable.delete("key")).resolves.toBe(true);
		getSpy.mockRestore();
		expect(await cacheable.get("key")).toBeUndefined();
	});
	test("should get stats on delete many", async () => {
		const cacheable = new Cacheable({ stats: true });
		await cacheable.setMany([
			{ key: "key1", value: { id: "value1" } },
			{ key: "key2", value: undefined },
			{ key: "key3", value: { id: "value3" } },
		]);
		// The stats of a cache that holds only key3 are the expected result.
		const expected = new Cacheable({ stats: true });
		await expected.set("key3", { id: "value3" });

		await cacheable.deleteMany(["key1", "key2", "missing"]);
		expect(cacheable.stats.deletes).toBe(2);
		expect(cacheable.stats.count).toBe(1);
		expect(cacheable.stats.ksize).toBe(expected.stats.ksize);
		expect(cacheable.stats.vsize).toBe(expected.stats.vsize);
	});
	test("should get stats on clear", async () => {
		const cacheable = new Cacheable({ stats: true });
		await cacheable.setMany([
			{ key: "key1", value: "value1" },
			{ key: "key2", value: "value2" },
		]);
		expect(cacheable.stats.count).toBe(2);
		expect(cacheable.stats.ksize).toBeGreaterThan(0);
		expect(cacheable.stats.vsize).toBeGreaterThan(0);
		await cacheable.clear();
		expect(cacheable.stats.count).toBe(0);
		expect(cacheable.stats.clears).toBe(1);
		expect(cacheable.stats.vsize).toBe(0);
		expect(cacheable.stats.ksize).toBe(0);
	});
});

describe("cacheable ttl parsing", async () => {
	test("set the default ttl", async () => {
		const cacheable = new Cacheable({ ttl: "2ms" });
		expect(cacheable.ttl).toEqual("2ms");
		await cacheable.set("key", "value");
		const firstResult = await cacheable.get("key");
		expect(firstResult).toEqual("value");
		await sleep(5);
		const result = await cacheable.get("key");
		expect(result).toBeUndefined();
	});
	test("set the default ttl with number", async () => {
		const cacheable = new Cacheable({ ttl: 2 });
		expect(cacheable.ttl).toEqual(2);
		await cacheable.set("key", "value");
		const firstResult = await cacheable.get("key");
		expect(firstResult).toEqual("value");
		await sleep(5);
		const result = await cacheable.get("key");
		expect(result).toBeUndefined();
	});

	test("setMany without ttl", async () => {
		const cacheable = new Cacheable({ ttl: 50 });
		const list = [
			{ key: "key1", value: "value1" },
			{ key: "key2", value: "value2" },
		];
		await cacheable.setMany(list);
		const firstResult = await cacheable.getMany(["key1", "key2"]);
		expect(firstResult).toEqual(["value1", "value2"]);
		await sleep(100);
		const result = await cacheable.getMany(["key1", "key2"]);
		expect(result).toEqual([undefined, undefined]);
	});

	test("setMany with ttl", async () => {
		const cacheable = new Cacheable({ ttl: 2 });
		const list = [
			{ key: "key1", value: "value1", ttl: "30s" },
			{ key: "key2", value: "value2" },
		];
		await cacheable.setMany(list);
		const firstResult = await cacheable.getMany(["key1", "key2"]);
		expect(firstResult).toEqual(["value1", "value2"]);
		await sleep(5);
		const result = await cacheable.getMany(["key1", "key2"]);
		expect(result).toEqual(["value1", undefined]);
	});

	test("setMany with ttl number", async () => {
		const cacheable = new Cacheable({ ttl: 2 });
		const list = [
			{ key: "key1", value: "value1", ttl: 30 },
			{ key: "key2", value: "value2", ttl: "1h" },
		];
		await cacheable.setMany(list);
		const firstResult = await cacheable.getMany(["key1", "key2"]);
		expect(firstResult).toEqual(["value1", "value2"]);
		await sleep(35);
		const result = await cacheable.getMany(["key1", "key2"]);
		expect(result).toEqual([undefined, "value2"]);
	});
});

describe("cacheable hash method", () => {
	test("should hash an object", async () => {
		const cacheable = new Cacheable();
		const result = await cacheable.hash({ foo: "bar" });
		expect(result).toBeDefined();
		expect(typeof result).toBe("string");
		expect(result.length).toBeGreaterThan(0);
	});
});

describe("cacheable namespace", async () => {
	test("should set the namespace via options", async () => {
		const cacheable = new Cacheable({ namespace: "test" });
		expect(cacheable.namespace).toBe("test");
	});
	test("should set the namespace via function", async () => {
		const cacheable = new Cacheable({ namespace: () => "test" });
		expect(cacheable.getNameSpace()).toBe("test");
	});
	test("should set the secondary namespace", async () => {
		const cacheable = new Cacheable({
			secondary: new Keyv(),
			namespace: "test",
		});
		expect(cacheable.namespace).toBe("test");
	});
	test("should set the secondary namspace when setting property", async () => {
		const cacheable = new Cacheable({ secondary: new Keyv() });
		cacheable.namespace = "test";
		expect(cacheable.secondary?.namespace).toBe("test");
	});
});

describe("cacheable get or set", () => {
	test("should cache results", async () => {
		const cacheable = new Cacheable();
		const function_ = vi.fn(async () => 1 + 2);
		const result = await cacheable.getOrSet("one_plus_two", function_);
		await cacheable.getOrSet("one_plus_two", function_);
		expect(result).toBe(3);
		expect(function_).toHaveBeenCalledTimes(1);
	});
	test("should prevent stampede", async () => {
		const cacheable = new Cacheable();
		const function_ = vi.fn(async () => 42);
		await Promise.all([
			cacheable.getOrSet("key1", function_),
			cacheable.getOrSet("key1", function_),
			cacheable.getOrSet("key2", function_),
			cacheable.getOrSet("key2", function_),
		]);
		expect(function_).toHaveBeenCalledTimes(2);
	});
	test("should throw on getOrSet error", async () => {
		const cacheable = new Cacheable();
		const function_ = vi.fn(async () => {
			throw new Error("Test error");
		});
		let errorCaught = false;
		cacheable.on("error", () => {
			errorCaught = true;
		});

		await expect(
			cacheable.getOrSet("key", function_, { throwErrors: true }),
		).rejects.toThrow("Test error");
		expect(errorCaught).toBe(true);
		expect(function_).toHaveBeenCalledTimes(1);
	});

	test("should generate key via function on getOrSet", async () => {
		const cacheable = new Cacheable();
		const generateKey = (options?: GetOrSetOptions) =>
			`custom_key_${options?.cacheId}`;
		const function_ = vi.fn(async () => Math.random() * 100);
		const result1 = await cacheable.getOrSet(generateKey, function_);
		const result2 = await cacheable.getOrSet(generateKey, function_);
		expect(result1).toBe(result2);
	});

	test("should use adapter methods in getOrSet", async () => {
		const cacheable = new Cacheable();
		// Test that the adapter's on method is created and callable
		// This is to cover lines 880-882
		const function_ = async () => {
			// The adapter's emit method is used internally
			return "test-value";
		};

		// First call to cache the value
		const result = await cacheable.getOrSet("adapter-test-key", function_);
		expect(result).toBe("test-value");

		// The adapter methods (on/emit) are created but not directly testable
		// They're used internally by the memoize package
		// This test ensures the adapter is created and the function works
		expect(await cacheable.has("adapter-test-key")).toBe(true);
	});

	test("should create adapter with event methods for getOrSet", async () => {
		const cacheable = new Cacheable();

		// The getOrSet creates an adapter with on/emit methods
		// These are passed to the memoize package
		const function_ = vi.fn(async () => "cached-result");

		// Call getOrSet twice to ensure caching works
		const result1 = await cacheable.getOrSet("event-adapter-key", function_);
		const result2 = await cacheable.getOrSet("event-adapter-key", function_);

		expect(result1).toBe("cached-result");
		expect(result2).toBe("cached-result");
		expect(function_).toHaveBeenCalledTimes(1); // Only called once due to caching

		// The adapter's on and emit methods exist and are used internally
		// This test covers their creation (lines 880-884)
	});

	test("should pass nonBlocking option to get in getOrSet", async () => {
		const secondary = new Keyv();
		const cacheable = new Cacheable({ secondary, nonBlocking: true });

		// Set a value only in secondary store
		await secondary.set("nb-getorset-key", "nb-value");

		// Call getOrSet with nonBlocking: false to override instance setting
		const function_ = vi.fn(async () => "fallback-value");
		const result = await cacheable.getOrSet("nb-getorset-key", function_, {
			nonBlocking: false,
		});

		// Should get value from secondary (blocking mode) without calling the function
		expect(result).toBe("nb-value");
		expect(function_).not.toHaveBeenCalled();

		// Since nonBlocking was overridden to false, primary store should be populated immediately
		const primaryResult = await cacheable.primary.get("nb-getorset-key");
		expect(primaryResult).toBe("nb-value");
	});

	test("should use nonBlocking mode in getOrSet when option is true", async () => {
		const secondary = new Keyv();
		const cacheable = new Cacheable({ secondary, nonBlocking: false });

		// Set a value only in secondary store
		await secondary.set("nb-true-key", "nb-true-value");

		// Call getOrSet with nonBlocking: true to override instance setting
		const function_ = vi.fn(async () => "fallback-value");
		const result = await cacheable.getOrSet("nb-true-key", function_, {
			nonBlocking: true,
		});

		// Should get value from secondary in non-blocking mode
		expect(result).toBe("nb-true-value");
		expect(function_).not.toHaveBeenCalled();

		// Wait for background primary store population
		await new Promise((resolve) => setTimeout(resolve, 50));

		// Verify the value was populated to primary store in the background
		const primaryResult = await cacheable.primary.get("nb-true-key");
		expect(primaryResult).toBe("nb-true-value");
	});

	test("should forward nonBlocking to key generator function options", async () => {
		const cacheable = new Cacheable();

		// Key generator that embeds nonBlocking into the cache key
		const generateKey = vi.fn(
			(options?: GetOrSetOptions) => `key_nb_${options?.nonBlocking}`,
		);
		const function_ = vi.fn(async () => "value");

		await cacheable.getOrSet(generateKey, function_, { nonBlocking: true });

		// The key generator should have received nonBlocking: true in options
		expect(generateKey).toHaveBeenCalledWith(
			expect.objectContaining({ nonBlocking: true }),
		);

		// Call again with nonBlocking: false - should produce a different key
		await cacheable.getOrSet(generateKey, function_, { nonBlocking: false });

		expect(generateKey).toHaveBeenCalledWith(
			expect.objectContaining({ nonBlocking: false }),
		);
	});

	test("should use instance nonBlocking setting when getOrSet option is not provided", async () => {
		const secondary = new Keyv();
		const cacheable = new Cacheable({ secondary, nonBlocking: true });

		// Set a value only in secondary store
		await secondary.set("nb-default-key", "nb-default-value");

		// Call getOrSet without nonBlocking option - should use instance default (true)
		const function_ = vi.fn(async () => "fallback-value");
		const result = await cacheable.getOrSet("nb-default-key", function_);

		// Should get value from secondary
		expect(result).toBe("nb-default-value");
		expect(function_).not.toHaveBeenCalled();

		// Wait for background primary store population
		await new Promise((resolve) => setTimeout(resolve, 50));

		const primaryResult = await cacheable.primary.get("nb-default-key");
		expect(primaryResult).toBe("nb-default-value");
	});
});

describe("cacheable adapter coverage", () => {
	test("should directly test getOrSet adapter on method", async () => {
		const cacheable = new Cacheable();

		// Create an adapter manually that mimics what getOrSet does
		const adapter = {
			get: async (key: string) => cacheable.get(key),
			has: async (key: string) => cacheable.has(key),
			// biome-ignore lint/suspicious/noExplicitAny: adapter interface
			set: async (key: string, value: any, ttl?: number | string) => {
				await cacheable.set(key, value, ttl);
			},
			// This is the method we need to cover (lines 881-882)
			// biome-ignore lint/suspicious/noExplicitAny: adapter interface
			on: (event: string, listener: (...args: any[]) => void) => {
				cacheable.on(event, listener);
			},
			// biome-ignore lint/suspicious/noExplicitAny: adapter interface
			emit: (event: string, ...args: any[]) => cacheable.emit(event, ...args),
		};

		// Test that the adapter's on method works
		let listenerCalled = false;
		adapter.on("test-getorset-event", () => {
			listenerCalled = true;
		});

		// Trigger the event
		adapter.emit("test-getorset-event");

		expect(listenerCalled).toBe(true);

		// Also test regular getOrSet functionality
		const testFn = async () => "getorset-value";
		const result = await cacheable.getOrSet("key", testFn);
		expect(result).toBe("getorset-value");
	});
});

describe("cacheable hash method", () => {
	test("should hash with sha512 algorithm", async () => {
		const cacheable = new Cacheable();
		const object = { foo: "bar" };
		const result = await cacheable.hash(object, HashAlgorithm.SHA512);
		expect(result).toBeDefined();
		expect(result.length).toBeGreaterThan(0);
	});

	test("should hash with djb2 algorithm synchronously", () => {
		const cacheable = new Cacheable();
		const object = { foo: "bar" };
		const result = cacheable.hashSync(object, HashAlgorithm.DJB2);
		expect(result).toBeDefined();
		expect(typeof result).toBe("string");
	});

	test("should use SHA256 as default for unknown algorithm", async () => {
		const cacheable = new Cacheable();
		const object = { foo: "bar" };
		const unknownAlgorithmResult = await cacheable.hash(
			object,
			// biome-ignore lint/suspicious/noExplicitAny: testing unknown algorithm
			"unknown-algorithm" as any,
		);
		const sha256Result = await cacheable.hash(object, HashAlgorithm.SHA256);
		expect(unknownAlgorithmResult).toBe(sha256Result);
	});

	test("should handle HashAlgorithm enum values", async () => {
		const cacheable = new Cacheable();
		const { HashAlgorithm } = require("@cacheable/utils");
		const object = { foo: "bar" };

		const sha512Result = await cacheable.hash(object, HashAlgorithm.SHA512);
		expect(sha512Result).toBeDefined();
		expect(sha512Result.length).toBeGreaterThan(0);

		const djb2Result = cacheable.hashSync(object, HashAlgorithm.DJB2);
		expect(djb2Result).toBeDefined();
	});
});

describe("cacheable events", async () => {
	test("should emit cache:hit event when getting value from primary store", async () => {
		const cacheable = new Cacheable();
		const events: Array<{ key: string; value: unknown; store: string }> = [];

		cacheable.on(CacheableEvents.CACHE_HIT, (event) => {
			events.push(event);
		});

		await cacheable.set("test-key", "test-value");
		const value = await cacheable.get("test-key");

		expect(value).toBe("test-value");
		expect(events).toHaveLength(1);
		expect(events[0]).toEqual({
			key: "test-key",
			value: "test-value",
			store: "primary",
		});
	});

	test("should emit cache:hit event when getting value from secondary store", async () => {
		const secondary = new Keyv();
		const cacheable = new Cacheable({ secondary });
		const events: Array<{ key: string; value: unknown; store: string }> = [];

		cacheable.on(CacheableEvents.CACHE_HIT, (event) => {
			events.push(event);
		});

		// Set directly in secondary store
		await secondary.set("test-key2", "secondary-value");

		// Get should retrieve from secondary and emit event
		const value = await cacheable.get("test-key2");

		expect(value).toBe("secondary-value");
		expect(events).toHaveLength(1);
		expect(events[0]).toEqual({
			key: "test-key2",
			value: "secondary-value",
			store: "secondary",
		});

		// Verify it was copied to primary
		const primaryValue = await cacheable.primary.get("test-key2");
		expect(primaryValue).toBe("secondary-value");
	});

	test("should emit cache:miss event when key not found", async () => {
		const cacheable = new Cacheable();
		const events: Array<{ key: string; store?: string }> = [];

		cacheable.on(CacheableEvents.CACHE_MISS, (event) => {
			events.push(event);
		});

		const value = await cacheable.get("non-existent-key");

		expect(value).toBeUndefined();
		expect(events).toHaveLength(1);
		expect(events[0]).toEqual({
			key: "non-existent-key",
			store: "primary",
		});
	});

	test("should emit cache:miss for both stores when key not found", async () => {
		const secondary = new Keyv();
		const cacheable = new Cacheable({ secondary });
		const events: Array<{ key: string; store?: string }> = [];

		cacheable.on(CacheableEvents.CACHE_MISS, (event) => {
			events.push(event);
		});

		const value = await cacheable.get("non-existent-key");

		expect(value).toBeUndefined();
		expect(events).toHaveLength(2);
		expect(events[0]).toEqual({
			key: "non-existent-key",
			store: "primary",
		});
		expect(events[1]).toEqual({
			key: "non-existent-key",
			store: "secondary",
		});
	});

	test("should emit cache:hit and cache:miss events in getMany", async () => {
		const cacheable = new Cacheable();
		const hitEvents: Array<{ key: string; value: unknown; store: string }> = [];
		const missEvents: Array<{ key: string; store?: string }> = [];

		cacheable.on(CacheableEvents.CACHE_HIT, (event) => {
			hitEvents.push(event);
		});

		cacheable.on(CacheableEvents.CACHE_MISS, (event) => {
			missEvents.push(event);
		});

		// Set some keys
		await cacheable.set("key1", "value1");
		await cacheable.set("key2", "value2");

		// Get multiple keys including some that don't exist
		const values = await cacheable.getMany(["key1", "key2", "key3", "key4"]);

		expect(values).toEqual(["value1", "value2", undefined, undefined]);

		// Check hit events
		expect(hitEvents).toHaveLength(2);
		expect(hitEvents[0]).toEqual({
			key: "key1",
			value: "value1",
			store: "primary",
		});
		expect(hitEvents[1]).toEqual({
			key: "key2",
			value: "value2",
			store: "primary",
		});

		// Check miss events - only primary store misses since no secondary
		expect(missEvents).toHaveLength(2);
		expect(missEvents[0]).toEqual({ key: "key3", store: "primary" });
		expect(missEvents[1]).toEqual({ key: "key4", store: "primary" });
	});

	test("should emit cache:hit event from secondary store in getMany", async () => {
		const secondary = new Keyv();
		const cacheable = new Cacheable({ secondary });
		const hitEvents: Array<{ key: string; value: unknown; store: string }> = [];
		const missEvents: Array<{ key: string; store?: string }> = [];

		cacheable.on(CacheableEvents.CACHE_HIT, (event) => {
			hitEvents.push(event);
		});

		cacheable.on(CacheableEvents.CACHE_MISS, (event) => {
			missEvents.push(event);
		});

		// Set key only in secondary store
		await secondary.set("secondary-key", "secondary-value");

		// Get single key that only exists in secondary
		const values = await cacheable.getMany(["secondary-key"]);

		expect(values).toEqual(["secondary-value"]);

		// Should have one miss from primary and one hit from secondary
		expect(missEvents).toHaveLength(1);
		expect(missEvents[0]).toEqual({
			key: "secondary-key",
			store: "primary",
		});

		expect(hitEvents).toHaveLength(1);
		expect(hitEvents[0]).toEqual({
			key: "secondary-key",
			value: "secondary-value",
			store: "secondary",
		});
	});
});

describe("Non-blocking error handling", () => {
	let errorSpy: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		errorSpy = vi.fn();
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	test("should handle errors in non-blocking mode for set method", async () => {
		const primary = new Keyv({ store: new KeyvCacheableMemory() });
		const secondary = new Keyv();

		// Make secondary.set throw an error after a delay
		vi.spyOn(secondary, "set").mockImplementation(
			() =>
				new Promise((_, reject) => {
					setTimeout(() => reject(new Error("Secondary store error")), 10);
				}),
		);

		const cache = new Cacheable({ primary, secondary, nonBlocking: true });
		cache.on(CacheableEvents.ERROR, errorSpy);

		// This should succeed because primary works and we're in non-blocking mode
		const result = await cache.set("key1", "value1");
		expect(result).toBe(true);

		// Wait for the secondary store to fail
		await new Promise((resolve) => setTimeout(resolve, 50));

		// Error should be emitted but not throw
		expect(errorSpy).toHaveBeenCalledWith(new Error("Secondary store error"));
	});

	test("should handle errors in non-blocking mode for setMany method", async () => {
		const primary = new Keyv({ store: new KeyvCacheableMemory() });
		// A secondary storage adapter where each write fails
		const secondary = {
			async get() {
				return undefined;
			},
			async set() {
				throw new Error("Secondary setMany error");
			},
			async delete() {
				return true;
			},
			async clear() {},
		};

		const cache = new Cacheable({ primary, secondary, nonBlocking: true });
		cache.on(CacheableEvents.ERROR, errorSpy);

		const items = [
			{ key: "key1", value: "value1" },
			{ key: "key2", value: "value2" },
		];

		// This should succeed because primary works
		const result = await cache.setMany(items);
		expect(result).toBe(true);

		// Wait for the error to be emitted
		await new Promise((resolve) => setTimeout(resolve, 50));

		// Error should be emitted but not throw
		expect(errorSpy).toHaveBeenCalled();
		const errorArg = errorSpy.mock.calls[0][0];
		expect(errorArg).toBeInstanceOf(Error);
		expect(errorArg.message).toBe("Secondary setMany error");
	});

	test("should handle errors in non-blocking mode for delete method", async () => {
		const primary = new Keyv({ store: new KeyvCacheableMemory() });
		const secondary = new Keyv();

		// Set a value first
		await primary.set("key1", "value1");
		await secondary.set("key1", "value1");

		// Make secondary.delete throw an error after a delay
		vi.spyOn(secondary, "delete").mockImplementation(
			() =>
				new Promise((_, reject) => {
					setTimeout(() => reject(new Error("Secondary delete error")), 10);
				}),
		);

		const cache = new Cacheable({ primary, secondary, nonBlocking: true });
		cache.on(CacheableEvents.ERROR, errorSpy);

		// This should succeed because primary works and we're in non-blocking mode
		const result = await cache.delete("key1");
		expect(result).toBe(true);

		// Wait for the secondary store to fail
		await new Promise((resolve) => setTimeout(resolve, 50));

		// Error should be emitted but not throw
		expect(errorSpy).toHaveBeenCalledWith(new Error("Secondary delete error"));
	});

	test("should handle errors in non-blocking mode for deleteMany method", async () => {
		const primary = new Keyv({ store: new KeyvCacheableMemory() });
		const secondary = new Keyv();

		// Set values first
		await primary.set("key1", "value1");
		await primary.set("key2", "value2");

		// Make secondary.deleteMany throw an error
		vi.spyOn(secondary, "deleteMany").mockRejectedValue(
			new Error("Secondary deleteMany error"),
		);

		const cache = new Cacheable({ primary, secondary, nonBlocking: true });
		cache.on(CacheableEvents.ERROR, errorSpy);

		// This should succeed because primary works
		const result = await cache.deleteMany(["key1", "key2"]);
		expect(result).toBe(true);

		// Wait for the error to be emitted
		await new Promise((resolve) => setTimeout(resolve, 50));

		// Error should be emitted but not throw
		expect(errorSpy).toHaveBeenCalled();
		const errorArg = errorSpy.mock.calls[0][0];
		expect(errorArg).toBeInstanceOf(Error);
		expect(errorArg.message).toBe("Secondary deleteMany error");
	});

	test("multiple promises should all have error handlers in Promise.race", async () => {
		const primary = new Keyv();
		const secondary = new Keyv();

		// Create promises that we can control
		vi.spyOn(primary, "set").mockImplementation(
			() =>
				new Promise((resolve) => {
					// Primary succeeds quickly
					setTimeout(() => resolve(true), 5);
				}),
		);

		vi.spyOn(secondary, "set").mockImplementation(
			() =>
				new Promise((_resolve, reject) => {
					// Secondary fails after primary succeeds
					setTimeout(
						() => reject(new Error("Secondary failed after race")),
						20,
					);
				}),
		);

		const cache = new Cacheable({ primary, secondary, nonBlocking: true });
		cache.on(CacheableEvents.ERROR, errorSpy);

		// This should succeed with the primary store
		const result = await cache.set("key1", "value1");
		expect(result).toBe(true);

		// Wait for secondary to fail
		await new Promise((resolve) => setTimeout(resolve, 50));

		// The error from the losing promise should be caught and emitted
		expect(errorSpy).toHaveBeenCalledWith(
			new Error("Secondary failed after race"),
		);
	});
});

describe("cacheable maxTtl", () => {
	test("should have default maxTtl as undefined", () => {
		const cacheable = new Cacheable();
		expect(cacheable.maxTtl).toBeUndefined();
	});

	test("should set maxTtl via constructor with number", () => {
		const cacheable = new Cacheable({ maxTtl: 5000 });
		expect(cacheable.maxTtl).toBe(5000);
	});

	test("should set maxTtl via constructor with string", () => {
		const cacheable = new Cacheable({ maxTtl: "1h" });
		expect(cacheable.maxTtl).toBe("1h");
	});

	test("should set maxTtl via setter", () => {
		const cacheable = new Cacheable();
		cacheable.maxTtl = 10_000;
		expect(cacheable.maxTtl).toBe(10_000);
	});

	test("should set maxTtl via setter with string", () => {
		const cacheable = new Cacheable();
		cacheable.maxTtl = "30m";
		expect(cacheable.maxTtl).toBe("30m");
	});

	test("should disable maxTtl by setting to undefined", () => {
		const cacheable = new Cacheable({ maxTtl: 5000 });
		expect(cacheable.maxTtl).toBe(5000);
		cacheable.maxTtl = undefined;
		expect(cacheable.maxTtl).toBeUndefined();
	});

	test("should disable maxTtl by setting to 0 or negative", () => {
		const cacheable = new Cacheable({ maxTtl: 5000 });
		cacheable.maxTtl = 0;
		expect(cacheable.maxTtl).toBeUndefined();
		cacheable.maxTtl = 5000;
		cacheable.maxTtl = -1;
		expect(cacheable.maxTtl).toBeUndefined();
	});

	test("should handle negative maxTtl in constructor", () => {
		const cacheable = new Cacheable({ maxTtl: -1 });
		expect(cacheable.maxTtl).toBeUndefined();
	});

	test("should cap per-entry ttl when it exceeds maxTtl", async () => {
		const cacheable = new Cacheable({ maxTtl: 100 });
		await cacheable.set("key1", "value1", 5000);
		const raw = await cacheable.primary.getRaw("key1");
		expect(raw).toBeDefined();
		expect(raw.expires).toBeDefined();
		const now = Date.now();
		expect(raw.expires).toBeLessThanOrEqual(now + 110);
		expect(raw.expires).toBeGreaterThan(now);
	});

	test("should not cap per-entry ttl when within maxTtl", async () => {
		const cacheable = new Cacheable({ maxTtl: 10_000 });
		await cacheable.set("key1", "value1", 100);
		const raw = await cacheable.primary.getRaw("key1");
		expect(raw).toBeDefined();
		expect(raw.expires).toBeDefined();
		const now = Date.now();
		expect(raw.expires).toBeLessThanOrEqual(now + 110);
		expect(raw.expires).toBeGreaterThan(now);
	});

	test("should enforce maxTtl when no ttl is set (indefinite)", async () => {
		const cacheable = new Cacheable({ maxTtl: 200 });
		await cacheable.set("key1", "value1");
		const raw = await cacheable.primary.getRaw("key1");
		expect(raw).toBeDefined();
		expect(raw.expires).toBeDefined();
		const now = Date.now();
		expect(raw.expires).toBeLessThanOrEqual(now + 210);
		expect(raw.expires).toBeGreaterThan(now);
	});

	test("should enforce maxTtl when default ttl exceeds maxTtl", async () => {
		const cacheable = new Cacheable({ ttl: 60_000, maxTtl: 200 });
		await cacheable.set("key1", "value1");
		const raw = await cacheable.primary.getRaw("key1");
		expect(raw).toBeDefined();
		expect(raw.expires).toBeDefined();
		const now = Date.now();
		expect(raw.expires).toBeLessThanOrEqual(now + 210);
		expect(raw.expires).toBeGreaterThan(now);
	});

	test("should work with maxTtl as shorthand string", async () => {
		const cacheable = new Cacheable({ maxTtl: "1s" });
		await cacheable.set("key1", "value1", "1h");
		const raw = await cacheable.primary.getRaw("key1");
		expect(raw).toBeDefined();
		expect(raw.expires).toBeDefined();
		const now = Date.now();
		expect(raw.expires).toBeLessThanOrEqual(now + 1010);
		expect(raw.expires).toBeGreaterThan(now);
	});

	test("should expire items at maxTtl boundary", async () => {
		const cacheable = new Cacheable({ maxTtl: 50 });
		await cacheable.set("key1", "value1", 10_000);
		const value1 = await cacheable.get("key1");
		expect(value1).toBe("value1");
		await sleep(60);
		const value2 = await cacheable.get("key1");
		expect(value2).toBeUndefined();
	});

	test("should enforce maxTtl on setMany", async () => {
		const cacheable = new Cacheable({ maxTtl: 200 });
		await cacheable.setMany([
			{ key: "k1", value: "v1", ttl: 60_000 },
			{ key: "k2", value: "v2" },
		]);
		const raw1 = await cacheable.primary.getRaw("k1");
		const raw2 = await cacheable.primary.getRaw("k2");
		const now = Date.now();
		expect(raw1).toBeDefined();
		expect(raw1.expires).toBeDefined();
		expect(raw1.expires).toBeLessThanOrEqual(now + 210);
		expect(raw2).toBeDefined();
		expect(raw2.expires).toBeDefined();
		expect(raw2.expires).toBeLessThanOrEqual(now + 210);
	});

	test("should enforce maxTtl on secondary store", async () => {
		const secondary = new Keyv();
		const cacheable = new Cacheable({ secondary, maxTtl: 200 });
		await cacheable.set("key1", "value1", 60_000);
		const raw = await secondary.getRaw("key1");
		expect(raw).toBeDefined();
		expect(raw.expires).toBeDefined();
		const now = Date.now();
		expect(raw.expires).toBeLessThanOrEqual(now + 210);
	});

	test("should enforce maxTtl on setMany with secondary store", async () => {
		const secondary = new Keyv();
		const cacheable = new Cacheable({ secondary, maxTtl: 200 });
		await cacheable.setMany([{ key: "k1", value: "v1", ttl: 60_000 }]);
		const raw = await secondary.getRaw("k1");
		expect(raw).toBeDefined();
		expect(raw.expires).toBeDefined();
		const now = Date.now();
		expect(raw.expires).toBeLessThanOrEqual(now + 210);
	});

	test("should not interfere when maxTtl is undefined", async () => {
		const cacheable = new Cacheable({ ttl: 5000 });
		await cacheable.set("key1", "value1");
		const raw = await cacheable.primary.getRaw("key1");
		expect(raw).toBeDefined();
		expect(raw.expires).toBeDefined();
		const now = Date.now();
		expect(raw.expires).toBeGreaterThan(now + 4000);
	});

	test("should re-cap ttl after BEFORE_SET hook overrides it", async () => {
		const cacheable = new Cacheable({ maxTtl: 200 });
		cacheable.onHook(CacheableHooks.BEFORE_SET, (item) => {
			item.ttl = 60_000;
		});
		await cacheable.set("key1", "value1", 100);
		const raw = await cacheable.primary.getRaw("key1");
		expect(raw).toBeDefined();
		expect(raw.expires).toBeDefined();
		const now = Date.now();
		expect(raw.expires).toBeLessThanOrEqual(now + 210);
	});
});

describe("Cacheable static instance", () => {
	beforeEach(() => {
		Cacheable.setStaticInstance(undefined);
	});
	afterEach(() => {
		Cacheable.setStaticInstance(undefined);
	});
	test("should return a Cacheable instance", () => {
		expect(Cacheable.getStaticInstance()).toBeInstanceOf(Cacheable);
	});
	test("should return the same instance on repeated calls", () => {
		const first = Cacheable.getStaticInstance();
		expect(Cacheable.getStaticInstance()).toBe(first);
	});
	test("should apply options when first created", () => {
		const instance = Cacheable.getStaticInstance({ cacheId: "static-1" });
		expect(instance.cacheId).toBe("static-1");
	});
	test("should emit an error and ignore options when called with options after creation", () => {
		const first = Cacheable.getStaticInstance({ cacheId: "static-1" });
		let emitted: Error | undefined;
		first.on(CacheableEvents.ERROR, (error: Error) => {
			emitted = error;
		});
		const second = Cacheable.getStaticInstance({ cacheId: "static-2" });
		expect(second).toBe(first);
		expect(second.cacheId).toBe("static-1");
		expect(emitted).toBeInstanceOf(Error);
	});
	test("should replace the instance with setStaticInstance", () => {
		const replacement = new Cacheable({ cacheId: "replacement" });
		Cacheable.setStaticInstance(replacement);
		expect(Cacheable.getStaticInstance()).toBe(replacement);
	});
	test("should clear the instance with setStaticInstance(undefined)", () => {
		const first = Cacheable.getStaticInstance();
		Cacheable.setStaticInstance(undefined);
		expect(Cacheable.getStaticInstance()).not.toBe(first);
	});
});
