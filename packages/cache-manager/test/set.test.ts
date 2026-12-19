import { faker } from "@faker-js/faker";
import { Keyv } from "keyv";
import { beforeEach, describe, expect, it } from "vitest";
import { createCache } from "../src/index.js";
import { sleep } from "./sleep.js";

describe("set", () => {
	let keyv: Keyv;
	let cache: ReturnType<typeof createCache>;
	let ttl = 500;
	const data = { key: "", value: "" };

	beforeEach(async () => {
		data.key = faker.string.alpha(20);
		data.value = faker.string.sample();
		ttl = faker.number.int({ min: 500, max: 1000 });
		keyv = new Keyv();
		cache = createCache({ stores: [keyv] });
	});

	it("basic", async () => {
		await expect(cache.set(data.key, data.value)).resolves.toEqual(data.value);
		await expect(cache.set(data.key, data.value, ttl)).resolves.toEqual(
			data.value,
		);
		await expect(cache.get(data.key)).resolves.toEqual(data.value);
	});

	it("a ttl of zero keeps the value with no expiry", async () => {
		const cache = createCache({ stores: [keyv], ttl });

		await cache.set(data.key, data.value, 0);

		await expect(cache.get(data.key)).resolves.toEqual(data.value);
		await expect(cache.ttl(data.key)).resolves.toBeUndefined();
	});

	it("a ttl below zero removes the key", async () => {
		await cache.set(data.key, data.value, ttl);

		await expect(cache.set(data.key, "new value", -1)).resolves.toEqual(
			"new value",
		);

		await expect(cache.get(data.key)).resolves.toBeUndefined();
		await expect(keyv.has(data.key)).resolves.toBe(false);
	});

	it("a default ttl below zero removes the key", async () => {
		await keyv.set(data.key, data.value, ttl);
		const cache = createCache({ stores: [keyv], ttl: -1 });

		await cache.set(data.key, "new value");

		await expect(cache.get(data.key)).resolves.toBeUndefined();
	});

	it("error", async () => {
		const error = new Error("set error");
		keyv.set = () => {
			throw error;
		};

		await expect(cache.set(data.key, data.value)).rejects.toThrowError(error);
		await expect(cache.get(data.key)).resolves.toBeUndefined();
	});
	it("set should be non-blocking", async () => {
		const secondKeyv = new Keyv();
		const cache = createCache({
			stores: [keyv, secondKeyv],
			nonBlocking: true,
		});
		await cache.set(data.key, data.value);
		await sleep(300);
		await expect(cache.get(data.key)).resolves.toEqual(data.value);
	});
});
