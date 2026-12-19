import { describe, expect, test } from "vitest";
import { LruItem, LruList } from "../src/memory-lru.js";

/**
 * Remove the items from the oldest to the newest and give their keys.
 * @param list The list to empty.
 */
function drain(list: LruList): string[] {
	const keys: string[] = [];
	let item = list.oldest;
	while (item !== undefined) {
		keys.push(item.key);
		list.remove(item);
		item = list.oldest;
	}

	return keys;
}

describe("LruList", () => {
	test("should have no oldest item when it is empty", () => {
		const list = new LruList();
		expect(list.size).toBe(0);
		expect(list.oldest).toBeUndefined();
	});

	test("should keep the items in the sequence of the add calls", () => {
		const list = new LruList();
		list.add(new LruItem("a", 1));
		list.add(new LruItem("b", 2));
		list.add(new LruItem("c", 3));
		expect(list.size).toBe(3);
		expect(drain(list)).toEqual(["a", "b", "c"]);
		expect(list.size).toBe(0);
	});

	describe("touch()", () => {
		test("should make the oldest item the newest item", () => {
			const list = new LruList();
			const a = new LruItem("a", 1);
			list.add(a);
			list.add(new LruItem("b", 2));
			list.add(new LruItem("c", 3));

			list.touch(a);
			expect(list.size).toBe(3);
			expect(drain(list)).toEqual(["b", "c", "a"]);
		});

		test("should make a middle item the newest item", () => {
			const list = new LruList();
			const b = new LruItem("b", 2);
			list.add(new LruItem("a", 1));
			list.add(b);
			list.add(new LruItem("c", 3));

			list.touch(b);
			expect(drain(list)).toEqual(["a", "c", "b"]);
		});

		test("should keep the sequence when the item is the newest item", () => {
			const list = new LruList();
			const b = new LruItem("b", 2);
			list.add(new LruItem("a", 1));
			list.add(b);

			list.touch(b);
			expect(drain(list)).toEqual(["a", "b"]);
		});

		test("should not add an item that is not in the list", () => {
			const list = new LruList();
			list.add(new LruItem("a", 1));

			list.touch(new LruItem("b", 2));
			list.touch({ key: "c", value: 3 });
			expect(list.size).toBe(1);
			expect(drain(list)).toEqual(["a"]);
		});
	});

	describe("remove()", () => {
		test("should remove the only item", () => {
			const list = new LruList();
			const a = new LruItem("a", 1);
			list.add(a);

			expect(list.remove(a)).toBe(true);
			expect(list.size).toBe(0);
			expect(list.oldest).toBeUndefined();
		});

		test.each([
			{ name: "the oldest item", key: "a", remaining: ["b", "c"] },
			{ name: "a middle item", key: "b", remaining: ["a", "c"] },
			{ name: "the newest item", key: "c", remaining: ["a", "b"] },
		])("should remove $name", ({ key, remaining }) => {
			const list = new LruList();
			const items = new Map<string, LruItem>();
			for (const itemKey of ["a", "b", "c"]) {
				const item = new LruItem(itemKey, itemKey);
				items.set(itemKey, item);
				list.add(item);
			}

			expect(list.remove(items.get(key) as LruItem)).toBe(true);
			expect(list.size).toBe(2);
			expect(drain(list)).toEqual(remaining);
		});

		test("should return false for an item that is not in the list", () => {
			const list = new LruList();
			const a = new LruItem("a", 1);
			list.add(a);
			expect(list.remove(a)).toBe(true);

			// The item is not in the list now.
			expect(list.remove(a)).toBe(false);
			expect(list.remove(new LruItem("b", 2))).toBe(false);
			expect(list.remove({ key: "c", value: 3 })).toBe(false);
			expect(list.size).toBe(0);
		});

		test("should let the item go into a list again", () => {
			const list = new LruList();
			const a = new LruItem("a", 1);
			list.add(a);
			list.add(new LruItem("b", 2));
			list.remove(a);

			list.add(a);
			expect(drain(list)).toEqual(["b", "a"]);
		});
	});

	describe("clear()", () => {
		test("should remove all items", () => {
			const list = new LruList();
			const a = new LruItem("a", 1);
			const b = new LruItem("b", 2);
			list.add(a);
			list.add(b);

			list.clear();
			expect(list.size).toBe(0);
			expect(list.oldest).toBeUndefined();
			// The items are not in the list. A touch must not put them back.
			list.touch(a);
			expect(list.remove(b)).toBe(false);
			expect(list.oldest).toBeUndefined();
		});
	});
});

describe("LruItem", () => {
	test("should show only the key, the value, and the expiry time", () => {
		const list = new LruList();
		const a = new LruItem("a", { count: 1 }, 1000);
		list.add(a);
		list.add(new LruItem("b", 2));

		expect(Object.keys(a)).toEqual(["key", "value", "expires"]);
		expect(JSON.parse(JSON.stringify(a))).toEqual({
			key: "a",
			value: { count: 1 },
			expires: 1000,
		});
		expect(structuredClone(a)).toEqual({
			key: "a",
			value: { count: 1 },
			expires: 1000,
		});
	});
});
