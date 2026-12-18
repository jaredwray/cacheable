import { describe, expect, test } from "vitest";
import { Workload } from "../src/workload.js";

describe("Workload", () => {
	test("gives the same data for the same options", () => {
		const a = new Workload({ keys: 200, seed: 7 });
		const b = new Workload({ keys: 200, seed: 7 });

		expect(a.keys).toEqual(b.keys);
		for (let i = 0; i < 500; i++) {
			expect(a.value(i)).toBe(b.value(i));
			expect(a.randomKey(i)).toBe(b.randomKey(i));
			expect(a.zipfKey(i)).toBe(b.zipfKey(i));
			expect(a.chance(i)).toBe(b.chance(i));
		}

		expect([...a.zipfTrace(300)]).toEqual([...b.zipfTrace(300)]);
	});

	test("gives different sequences for a different seed", () => {
		const a = new Workload({ keys: 200, seed: 1 });
		const b = new Workload({ keys: 200, seed: 2 });
		const sequence = (workload: Workload) =>
			Array.from({ length: 50 }, (_, i) => workload.randomKey(i));

		expect(sequence(a)).not.toEqual(sequence(b));
		expect(a.value(0)).not.toBe(b.value(0));
	});

	test("makes unique keys, and miss keys that are not stored keys", () => {
		const workload = new Workload({ keys: 1000 });
		const keys = new Set(workload.keys);

		expect(keys.size).toBe(1000);
		expect(workload.missKeys).toHaveLength(1000);
		expect(workload.missKeys.some((key) => keys.has(key))).toBe(false);
	});

	test("key() and missKey() start again after the last key", () => {
		const workload = new Workload({ keys: 3 });

		expect(workload.key(4)).toBe(workload.keys[1]);
		expect(workload.missKey(5)).toBe(workload.missKeys[2]);
	});

	test("randomKey() uses the full key set with an equal probability", () => {
		const workload = new Workload({ keys: 10 });
		const counts = new Map<string, number>();
		for (let i = 0; i < 20_000; i++) {
			const key = workload.randomKey(i);
			counts.set(key, (counts.get(key) ?? 0) + 1);
		}

		expect([...counts.keys()].sort()).toEqual([...workload.keys].sort());
		for (const count of counts.values()) {
			expect(count).toBeGreaterThan(1600);
			expect(count).toBeLessThan(2400);
		}
	});

	test("zipfKey() makes a small number of keys popular, and more so with a larger skew", () => {
		const topShare = (zipfSkew: number) => {
			const workload = new Workload({ keys: 1000, zipfSkew });
			const counts = new Map<string, number>();
			const total = 20_000;
			for (let i = 0; i < total; i++) {
				const key = workload.zipfKey(i);
				counts.set(key, (counts.get(key) ?? 0) + 1);
			}

			const top = [...counts.values()].sort((a, b) => b - a).slice(0, 10);
			return top.reduce((sum, count) => sum + count, 0) / total;
		};

		// With an equal probability, 10 of 1000 keys get 1% of the operations.
		expect(topShare(0.99)).toBeGreaterThan(0.3);
		expect(topShare(1.5)).toBeGreaterThan(topShare(0.99));
	});

	test("chance() gives numbers from 0 to 1 with a mean near 0.5", () => {
		const workload = new Workload({ keys: 10 });
		let total = 0;
		for (let i = 0; i < 10_000; i++) {
			const chance = workload.chance(i);
			expect(chance).toBeGreaterThanOrEqual(0);
			expect(chance).toBeLessThan(1);
			total += chance;
		}

		expect(total / 10_000).toBeGreaterThan(0.45);
		expect(total / 10_000).toBeLessThan(0.55);
	});

	test("zipfTrace() gives indexes of keys", () => {
		const workload = new Workload({ keys: 50 });
		const trace = workload.zipfTrace(2000);

		expect(trace).toHaveLength(2000);
		expect(Math.max(...trace)).toBeLessThan(50);
		expect(new Set(trace).size).toBeGreaterThan(10);
	});

	test("makes string values of 100 characters by default", () => {
		const workload = new Workload({ keys: 10 });

		expect(workload.value(0)).toMatch(/^[A-Za-z0-9]{100}$/);
		expect(workload.value(1)).not.toBe(workload.value(0));
		expect(workload.describe()).toEqual({
			keys: 10,
			value: "string (100 characters)",
			seed: 42,
		});
	});

	test("makes number values", () => {
		const workload = new Workload({ keys: 10, value: "number" });

		expect(Number.isInteger(workload.value(0))).toBe(true);
		expect(workload.describe().value).toBe("number");
	});

	test("makes object values with nested data", () => {
		const workload = new Workload({ keys: 10, value: "object" });

		expect(workload.value(0)).toEqual({
			id: expect.stringMatching(/^[A-Za-z0-9]{16}$/),
			name: expect.any(String),
			email: expect.stringMatching(/@example\.com$/),
			active: expect.any(Boolean),
			score: expect.any(Number),
			tags: [expect.any(String), expect.any(String)],
			address: { city: expect.any(String), postalCode: expect.any(String) },
			createdAt: expect.any(Number),
		});
		expect(workload.describe().value).toBe("object");
	});

	test("makes values from a function", () => {
		const workload = new Workload({
			keys: 10,
			value: (index) => ({ custom: index }),
		});

		expect(workload.value(3)).toEqual({ custom: 3 });
		expect(workload.describe().value).toBe("custom");
	});

	test("fill() stores the first keys and waits for an asynchronous cache", async () => {
		const workload = new Workload({ keys: 20 });
		const store = new Map<string, unknown>();
		const cache = {
			get: (key: string) => store.get(key),
			set: async (key: string, value: unknown) => {
				await new Promise((resolve) => setTimeout(resolve, 0));
				store.set(key, value);
			},
		};

		await workload.fill(cache, 5);
		expect([...store.keys()]).toEqual(workload.keys.slice(0, 5));
		expect(store.get(workload.keys[2])).toBe(workload.value(2));

		await workload.fill(cache);
		expect(store.size).toBe(20);

		await workload.fill(cache, 500);
		expect(store.size).toBe(20);
	});

	test.each([0, -1, 1.5, Number.NaN])("rejects %s keys", (keys) => {
		expect(() => new Workload({ keys })).toThrow(
			"The number of keys must be an integer of 1 or more.",
		);
	});
});
