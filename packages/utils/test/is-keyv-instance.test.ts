import { Keyv } from "keyv";
import { Keyv as KeyvV5 } from "keyv-v5";
import { describe, expect, test } from "vitest";
import { isKeyvInstance } from "../src/is-keyv-instance.js";

describe("isKeyvInstance", () => {
	test("returns true for actual Keyv instance", () => {
		// Arrange
		const keyv = new Keyv();

		// Act & Assert
		expect(isKeyvInstance(keyv)).toBe(true);
	});

	// The methods and properties of a Keyv 6 instance, as `detectKeyv` from `keyv` reads them.
	const createKeyvLike = () => ({
		get: () => {},
		getMany: () => {},
		getRaw: () => {},
		getManyRaw: () => {},
		set: () => {},
		setMany: () => {},
		setRaw: () => {},
		setManyRaw: () => {},
		delete: () => {},
		deleteMany: () => {},
		has: () => {},
		hasMany: () => {},
		clear: () => {},
		disconnect: () => {},
		iterator: () => {},
		hooks: {},
		stats: {},
	});

	test("returns true for a Keyv 6 instance from a different copy of the module", () => {
		// Arrange: the object is not an `instanceof Keyv`, as with a second copy of `keyv`.
		const keyvLike = createKeyvLike();

		// Act & Assert
		expect(keyvLike).not.toBeInstanceOf(Keyv);
		expect(isKeyvInstance(keyvLike)).toBe(true);
	});

	test("returns false for a Keyv 5 instance", () => {
		// Arrange
		const keyv = new KeyvV5();

		// Act & Assert
		expect(isKeyvInstance(keyv)).toBe(false);
	});

	test("returns false for object missing some Keyv methods", () => {
		// Arrange
		const notKeyvLike = {
			get: () => {},
			set: () => {},
			delete: () => {},
			// Missing other methods
		};

		// Act & Assert
		expect(isKeyvInstance(notKeyvLike)).toBe(false);
	});

	test("returns false for object with non-function Keyv properties", () => {
		// Arrange
		const notKeyvLike = { ...createKeyvLike(), iterator: "not a function" };

		// Act & Assert
		expect(isKeyvInstance(notKeyvLike)).toBe(false);
	});

	test("returns false for null", () => {
		// Act & Assert
		expect(isKeyvInstance(null)).toBe(false);
	});

	test("returns false for undefined", () => {
		// Act & Assert
		expect(isKeyvInstance(undefined)).toBe(false);
	});

	test("returns false for primitive types", () => {
		// Act & Assert
		expect(isKeyvInstance("string")).toBe(false);
		expect(isKeyvInstance(123)).toBe(false);
		expect(isKeyvInstance(true)).toBe(false);
	});

	test("returns false for plain object", () => {
		// Arrange
		const plainObject = { foo: "bar" };

		// Act & Assert
		expect(isKeyvInstance(plainObject)).toBe(false);
	});

	test("returns false for array", () => {
		// Act & Assert
		expect(isKeyvInstance([])).toBe(false);
		expect(isKeyvInstance([1, 2, 3])).toBe(false);
	});

	test("returns false for empty object", () => {
		// Act & Assert
		expect(isKeyvInstance({})).toBe(false);
	});
});
