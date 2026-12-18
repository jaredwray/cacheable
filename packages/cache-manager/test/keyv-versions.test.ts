import { faker } from "@faker-js/faker";
import { Keyv } from "keyv";
import { Keyv as KeyvV6 } from "keyv-v6";
import { describe, expect, it, vi } from "vitest";
import { createCache } from "../src/index.js";

const ttl = 60_000;

// The user makes each store, so its Keyv version can be different from the version of
// `cache-manager`. Each factory makes a store that has a different API to read the stored entry.
const storeFactories = [
	{
		// The `stores` option has the Keyv 5 type. A Keyv 6 instance needs a cast.
		name: "Keyv 6 store, get() has no raw option",
		createStore: () => new KeyvV6() as unknown as Keyv,
	},
	{
		// Keyv before 5.5.0 has no getRaw().
		name: "Keyv 5 store that has no getRaw()",
		createStore: () => {
			const keyv = new Keyv();
			(keyv as { getRaw?: Keyv["getRaw"] }).getRaw = undefined;
			return keyv;
		},
	},
];

describe.each(storeFactories)("$name", ({ createStore }) => {
	it("wrap reads the cached value", async () => {
		const cache = createCache({ stores: [createStore()] });
		const key = faker.string.alpha(20);
		const getValue = vi.fn(async () => ({ id: 1 }));

		await cache.wrap(key, getValue, ttl);
		await cache.wrap(key, getValue, ttl);

		expect(getValue).toHaveBeenCalledTimes(1);
	});

	it("ttl returns the expiration of a key", async () => {
		const cache = createCache({ stores: [createStore()] });
		const key = faker.string.alpha(20);
		const start = Date.now();

		await cache.set(key, "value", ttl);

		const expires = await cache.ttl(key);
		expect(expires).toBeGreaterThanOrEqual(start + ttl);
		expect(expires).toBeLessThanOrEqual(Date.now() + ttl);
	});

	it("ttl returns the expiration of a key with nonBlocking", async () => {
		const cache = createCache({
			stores: [createStore(), createStore()],
			nonBlocking: true,
		});
		const key = faker.string.alpha(20);
		const start = Date.now();

		// With nonBlocking, cache.set() does not wait for the stores.
		await Promise.all(
			cache.stores.map(async (store) => store.set(key, "value", ttl)),
		);

		const expires = await cache.ttl(key);
		expect(expires).toBeGreaterThanOrEqual(start + ttl);
		expect(expires).toBeLessThanOrEqual(Date.now() + ttl);
	});
});
