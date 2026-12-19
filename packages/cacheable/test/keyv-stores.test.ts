import { Keyv } from "keyv";
import { Keyv as KeyvV5 } from "keyv-v5";
import { describe, expect, test } from "vitest";
import {
	Cacheable,
	CacheableEvents,
	type KeyvCacheableMemory,
} from "../src/index.js";

type StoreOperation = "get" | "set" | "delete";

// A storage adapter that fails for one operation.
const createFailingStore = (operation: StoreOperation) => {
	const map = new Map<string, unknown>();
	const fail = (name: StoreOperation) => {
		if (name === operation) {
			throw new Error(`${name} failed`);
		}
	};

	return {
		async get(key: string) {
			fail("get");
			return map.get(key);
		},
		async set(key: string, value: unknown) {
			fail("set");
			map.set(key, value);
			return true;
		},
		async delete(key: string) {
			fail("delete");
			return map.delete(key);
		},
		async clear() {
			map.clear();
		},
	};
};

const collectErrors = (cache: Cacheable): string[] => {
	const errors: string[] = [];
	cache.on(CacheableEvents.ERROR, (error: unknown) => {
		errors.push(error instanceof Error ? error.message : String(error));
	});
	return errors;
};

describe("Cacheable stores with Keyv 6", () => {
	test.each(["primary", "secondary"] as const)(
		"should throw a TypeError for a Keyv 5 instance as the %s store",
		(name) => {
			const keyv = new KeyvV5() as unknown as Keyv;
			expect(() => new Cacheable({ [name]: keyv })).toThrow(
				new TypeError(
					"The store is a Keyv instance of a version before 6. Use a Keyv 6 instance or a Keyv storage adapter.",
				),
			);
			const cache = new Cacheable();
			expect(() => {
				cache[name] = keyv;
			}).toThrow(TypeError);
		},
	);

	test("should send an error of the default primary store to the error event", () => {
		const cache = new Cacheable();
		const errors = collectErrors(cache);
		const { store } = cache.primary.store as KeyvCacheableMemory;
		// The memory store emits an error for an LRU size that is too large.
		store.lruSize = 2 ** 25;
		expect(errors).toEqual([
			"LRU size cannot be larger than 16777216 due to Map limitations.",
		]);
	});

	test("should not reject when a store from the primary setter fails", async () => {
		const cache = new Cacheable();
		cache.primary = new Keyv({ store: createFailingStore("delete") });
		const errors = collectErrors(cache);
		await cache.set("key", "value");
		expect(await cache.delete("key")).toBe(false);
		expect(errors).toEqual(["delete failed"]);
	});

	test("should not reject when a store from the secondary setter fails", async () => {
		const cache = new Cacheable();
		cache.secondary = new Keyv({ store: createFailingStore("delete") });
		const errors = collectErrors(cache);
		await cache.set("key", "value");
		expect(await cache.delete("key")).toBe(true);
		expect(errors).toEqual(["delete failed"]);
	});

	test("should stop the use of the secondary store when the setter gets undefined", async () => {
		const secondary = new Keyv();
		const cache = new Cacheable({ secondary });
		await cache.set("key", "value");
		cache.secondary = undefined;
		expect(cache.secondary).toBeUndefined();
		await cache.primary.delete("key");
		expect(await cache.get("key")).toBeUndefined();
		expect(await secondary.get("key")).toBe("value");
	});

	test("should emit one error when the same Keyv instance is set two times", async () => {
		const keyv = new Keyv({ store: createFailingStore("get") });
		const cache = new Cacheable({ primary: keyv });
		cache.primary = keyv;
		const errors = collectErrors(cache);
		expect(await cache.get("key")).toBeUndefined();
		expect(errors).toEqual(["get failed"]);
	});

	test("should get the value from the secondary store when the primary read fails", async () => {
		const cache = new Cacheable({
			primary: createFailingStore("get"),
			secondary: new Keyv(),
		});
		const errors = collectErrors(cache);
		await cache.set("key", "value");
		expect(await cache.get("key")).toBe("value");
		expect(errors).toEqual(["get failed"]);
	});
});
