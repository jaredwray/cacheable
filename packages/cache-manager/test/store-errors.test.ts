import { Keyv } from "keyv";
import { describe, expect, it, vi } from "vitest";
import { createCache } from "../src/index.js";
import { sleep } from "./sleep.js";

// A store that fails in each operation, for example a database that is not available.
// The Keyv instance has no `error` listener of the user.
function createFailingStore() {
	const fail = async () => {
		throw new Error("store failure");
	};

	return new Keyv({
		store: { get: fail, set: fail, delete: fail, clear: fail },
	});
}

describe("store failure when the store has no error listener", () => {
	const operations = [
		{
			name: "set",
			run: async (cache: ReturnType<typeof createCache>) =>
				cache.set("key", "value"),
			result: "value",
		},
		{
			name: "mset",
			run: async (cache: ReturnType<typeof createCache>) =>
				cache.mset([{ key: "key", value: "value" }]),
			result: [{ key: "key", value: "value" }],
		},
		{
			name: "del",
			run: async (cache: ReturnType<typeof createCache>) => cache.del("key"),
			result: true,
		},
		{
			name: "mdel",
			run: async (cache: ReturnType<typeof createCache>) => cache.mdel(["key"]),
			result: true,
		},
		{
			name: "clear",
			run: async (cache: ReturnType<typeof createCache>) => cache.clear(),
			result: true,
		},
		{
			name: "wrap",
			run: async (cache: ReturnType<typeof createCache>) =>
				cache.wrap("key", () => "value"),
			result: "value",
		},
	];

	it.each(operations)("$name does not reject", async ({ run, result }) => {
		const cache = createCache({ stores: [createFailingStore()] });

		await expect(run(cache)).resolves.toEqual(result);
	});

	it.each(operations)(
		"$name gives no unhandled rejection with nonBlocking when the store throws",
		async ({ run, result }) => {
			const unhandledRejection = vi.fn();
			process.on("unhandledRejection", unhandledRejection);
			const store = createFailingStore();
			store.throwOnEmitError = true;
			const cache = createCache({ stores: [store], nonBlocking: true });

			try {
				await expect(run(cache)).resolves.toEqual(result);
				// Node.js reports an unhandled rejection after the microtask queue is empty.
				await sleep(10);
				expect(unhandledRejection).not.toHaveBeenCalled();
			} finally {
				process.off("unhandledRejection", unhandledRejection);
			}
		},
	);

	it("the user gets the store error from an error listener on the store", async () => {
		const store = createFailingStore();
		const errorListener = vi.fn();
		store.on("error", errorListener);
		const cache = createCache({ stores: [store] });

		await cache.set("key", "value");

		expect(errorListener).toHaveBeenCalledWith(
			expect.objectContaining({ message: "store failure" }),
		);
	});

	it("adds one error listener when two caches use the same store", () => {
		const store = new Keyv();

		createCache({ stores: [store] });
		createCache({ stores: [store] });

		expect(store.listenerCount("error")).toBe(1);
	});
});
