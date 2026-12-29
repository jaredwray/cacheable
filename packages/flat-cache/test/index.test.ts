import fs from "node:fs";
import { faker } from "@faker-js/faker";
import { stringify } from "flatted";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import defaultFlatCache, {
	clearAll,
	clearCacheById,
	create,
	createFromFile,
	FlatCache,
} from "../src/index.js";

const sleep = async (ms: number) =>
	new Promise((resolve) => setTimeout(resolve, ms));

describe("flat-cache", () => {
	test("should initialize", () => {
		const cache = new FlatCache();
		expect(cache.cache).toBeDefined();
	});
	test("should get all keys", () => {
		const cache = new FlatCache();
		expect(cache.keys()).toBeDefined();
		expect(cache.all()).toBeDefined();
	});
	test("should give the items in the sequence of the first set of each key", () => {
		const cache = new FlatCache({ cacheDir: ".cachefoo-sequence" });
		for (const key of ["b", "a", "c", "b"]) {
			cache.set(key, key);
		}

		cache.save();
		const loaded = new FlatCache({ cacheDir: ".cachefoo-sequence" });
		loaded.load();
		fs.rmSync(cache.cacheDirPath, { recursive: true, force: true });

		const sequence = ["b", "a", "c"];
		expect(cache.keys()).toEqual(sequence);
		expect(cache.items.map((item) => item.key)).toEqual(sequence);
		expect(Object.keys(cache.all())).toEqual(sequence);
		expect(loaded.keys()).toEqual(sequence);
	});
	test("should set legacy key", () => {
		const cache = new FlatCache();
		cache.setKey("foo", "bar");
		expect(cache.all().foo).toBe("bar");
	});
	test("should set a key with a ttl", async () => {
		const cache = new FlatCache();
		cache.set("foo", "bar", 10);
		await sleep(20);
		expect(cache.getKey("foo")).toBe(undefined);
	});
	test("should set a key with a ttl", async () => {
		const cache = new FlatCache();
		cache.set("foo", "bar", 10);
		await sleep(20);
		expect(cache.getKey("foo")).toBe(undefined);
	});
	test("should get a key with string ttl", async () => {
		const cache = new FlatCache();
		cache.set("foo", "bar", "20ms");
		await sleep(30);
		expect(cache.get<string>("foo")).toBe(undefined);
	});
	test("should remove key", () => {
		const cache = new FlatCache();
		cache.setKey("foo", "bar");
		cache.removeKey("foo");
		expect(cache.getKey("foo")).toBeUndefined();
	});
	test("should delete key", () => {
		const cache = new FlatCache();
		cache.set("foo", "bar");
		cache.delete("foo");
		expect(cache.get("foo")).toBeUndefined();
	});
	test("should set options", () => {
		const options = {
			ttl: 1000,
			useClones: true,
			lruSize: 1000,
			expirationInterval: 0,
			persistInterval: 6000,
			cacheDir: ".cachefoo",
		};
		const cache = new FlatCache(options);
		expect(cache.cacheDir).toBe(".cachefoo");
		cache.cacheDir = ".cachebar";
		expect(cache.cacheDir).toBe(".cachebar");
		expect(cache.persistInterval).toBe(6000);
		cache.persistInterval = 5000;
		expect(cache.persistInterval).toBe(5000);
	});
	test("should get all items", () => {
		const cache = new FlatCache();
		cache.set("foo", "bar");
		cache.set("bar", "baz");
		cache.set("baz", "foo");
		const values = cache.items.map((item) => item.value);
		expect(values).toContain("bar");
		expect(values).toContain("baz");
		expect(values).toContain("foo");
	});
	test("cache id to default", () => {
		const cache = new FlatCache();
		expect(cache.cacheId).toBe("cache1");
		cache.cacheId = "cache2";
		expect(cache.cacheId).toBe("cache2");
	});
	test("destroy should remove the directory, file, and memory cache", () => {
		const cache = new FlatCache();
		cache.set("foo", "bar");
		cache.save();
		cache.destroy();
		expect(fs.existsSync(cache.cacheFilePath)).toBe(false);
		expect(cache.cache.get("foo")).toBeUndefined();
		fs.rmSync(cache.cacheDirPath, { recursive: true, force: true });
	});
	test("should clear the cache", () => {
		const cache = new FlatCache();
		cache.set("foo", "bar");
		cache.clear();
		expect(cache.cache.size).toBe(0);
	});
	test("should not save to disk if no changes", () => {
		const cache = new FlatCache();
		cache.set("foo", "bar");
		expect(cache.changesSinceLastSave).toBe(true);
		cache.save();
		expect(fs.existsSync(cache.cacheFilePath)).toBe(true);
		fs.rmSync(cache.cacheDirPath, { recursive: true, force: true });
		expect(cache.changesSinceLastSave).toBe(false);
		cache.save(true);
		expect(cache.changesSinceLastSave).toBe(false);
		expect(fs.existsSync(cache.cacheFilePath)).toBe(true);
		fs.rmSync(cache.cacheDirPath, { recursive: true, force: true });
	});
});

describe("flat-cache file cache", () => {
	test("should be able to see the cache path", () => {
		const cache = new FlatCache();
		expect(cache.cacheFilePath).toContain(".cache/cache1");
	});
	test("save the cache", () => {
		const cache = new FlatCache();
		cache.setKey("foo", "bar");
		cache.setKey("bar", { foo: "bar" });
		cache.setKey("baz", [1, 2, 3]);
		cache.setKey("qux", 123);
		expect(cache.changesSinceLastSave).toBe(true);
		cache.save();
		expect(fs.existsSync(cache.cacheFilePath)).toBe(true);
		fs.rmSync(cache.cacheDirPath, { recursive: true, force: true });
	});
	test("do a custom cache path and cache id", () => {
		const cache = new FlatCache({ cacheDir: ".cachefoo", cacheId: "cache2" });
		expect(cache.cacheFilePath).toContain(".cachefoo/cache2");
		cache.setKey("bar", { foo: "bar" });
		cache.setKey("baz", [1, 2, 3]);
		cache.save();
		expect(fs.existsSync(cache.cacheFilePath)).toBe(true);
		fs.rmSync(cache.cacheDirPath, { recursive: true, force: true });
	});
	test("should be able to delete the file cache", () => {
		const cache = new FlatCache();
		cache.setKey("foo", "bar");
		cache.save();
		cache.removeCacheFile();
		expect(fs.existsSync(cache.cacheFilePath)).toBe(false);
		fs.rmSync(cache.cacheDirPath, { recursive: true, force: true });
	});
	test("should return false to delete the file cache", () => {
		const cache = new FlatCache();
		expect(cache.removeCacheFile()).toBe(false);
	});
	test("auto save the cache", async () => {
		const cache = new FlatCache({
			cacheDir: ".cachefoo2",
			cacheId: "cache3",
			persistInterval: 100,
		});
		cache.setKey("foo", "bar");
		cache.startAutoPersist();
		await sleep(200);
		cache.stopAutoPersist();
		expect(fs.existsSync(cache.cacheFilePath)).toBe(true);
		fs.rmSync(cache.cacheDirPath, { recursive: true, force: true });
	});
});

describe("flat-cache load from persisted cache", () => {
	test("should load the cache from the file", () => {
		const cacheDir = ".cachefoo3";
		const cacheId = "cache4";
		const firstCache = new FlatCache({ cacheDir, cacheId });
		firstCache.setKey("foo", "bar");
		firstCache.setKey("bar", { foo: "bar" });
		firstCache.setKey("baz", [1, 2, 3]);
		firstCache.save();
		const secondCache = new FlatCache();
		secondCache.load(cacheId, cacheDir);
		expect(secondCache.getKey("foo")).toBe("bar");
		expect(secondCache.getKey("bar")).toEqual({ foo: "bar" });
		expect(secondCache.getKey("baz")).toEqual([1, 2, 3]);
		firstCache.destroy();
	});
	test("should load the cache from the file", () => {
		const cacheDir = ".cachefoo3";
		const cacheId = "cache4";
		const firstCache = new FlatCache({ cacheDir, cacheId });
		firstCache.setKey("foo", "bar");
		firstCache.setKey("bar", { foo: "bar" });
		firstCache.setKey("baz", [1, 2, 3]);
		firstCache.save();
		const secondCache = new FlatCache({ cacheDir });
		secondCache.load(cacheId);
		expect(secondCache.getKey("foo")).toBe("bar");
		expect(secondCache.getKey("bar")).toEqual({ foo: "bar" });
		expect(secondCache.getKey("baz")).toEqual([1, 2, 3]);
		firstCache.destroy(true);
	});

	test("should apply the default ttl on load to an item that was set with no ttl", async () => {
		const cacheDir = ".cachefoo458";
		const cacheId = "cache4";
		const firstCache = new FlatCache({ cacheDir, cacheId });
		firstCache.setKey("foo", "bar");
		firstCache.save();
		const secondCache = new FlatCache({ cacheDir, cacheId, ttl: 50 });
		secondCache.load();
		expect(secondCache.getKey("foo")).toBe("bar");
		await sleep(100);
		expect(secondCache.getKey("foo")).toBeUndefined();
		firstCache.destroy(true);
	});

	test("should save the expiration time when a maxTtl limits a ttl of 0", () => {
		const cacheDir = ".cachefoo459";
		const cacheId = "cache4";
		const firstCache = new FlatCache({ cacheDir, cacheId });
		firstCache.cache.maxTtl = 5000;
		firstCache.setKey("foo", "bar", 0);
		firstCache.save();
		const secondCache = new FlatCache({ cacheDir, cacheId });
		secondCache.load();
		expect(secondCache.items[0].expires).toBe(firstCache.items[0].expires);
		expect(secondCache.items[0].expires).toBeGreaterThan(Date.now());
		firstCache.destroy(true);
	});

	test("should load the cache from the file with expiration", async () => {
		const cacheDir = ".cachefoo456";
		const cacheId = "cache4";
		const firstCache = new FlatCache({ cacheDir, cacheId });
		firstCache.setKey("foo", "bar", 250);
		firstCache.setKey("bar", { foo: "bar" }, 500);
		firstCache.setKey("baz", [1, 2, 3]);
		firstCache.save();
		const secondCache = new FlatCache({ cacheDir });
		secondCache.load(cacheId);
		expect(secondCache.getKey("foo")).toBe("bar");
		expect(secondCache.getKey("bar")).toEqual({ foo: "bar" });
		expect(secondCache.getKey("baz")).toEqual([1, 2, 3]);
		await sleep(300);
		expect(secondCache.getKey("foo")).toBeUndefined();
		expect(secondCache.getKey("bar")).toEqual({ foo: "bar" });
		expect(secondCache.getKey("baz")).toEqual([1, 2, 3]);
		await sleep(300);
		expect(secondCache.getKey("bar")).toBeUndefined();
		firstCache.destroy(true);
	});

	test("should load cache via file stream", async () => {
		let progressCount = 0;
		const onProgress = (progress: number, total: number) => {
			progressCount++;
			expect(progress).toBeGreaterThanOrEqual(0);
			expect(total).toBeGreaterThan(0);
		};

		let errorCount = 0;
		const onError = (error: Error) => {
			errorCount++;
			expect(error).toBeInstanceOf(Error);
		};

		let endCount = 0;
		const onEnd = () => {
			endCount++;
		};

		const cacheDir = ".cachefoo3";
		const cacheId = "cache4";
		const firstCache = new FlatCache({ cacheDir, cacheId });
		firstCache.setKey("foo", "bar");
		firstCache.setKey("bar", { foo: "bar" });
		firstCache.setKey("baz", [1, 2, 3]);
		firstCache.save();
		const secondCache = new FlatCache({ cacheDir });

		secondCache.loadFileStream(
			firstCache.cacheFilePath,
			onProgress,
			onEnd,
			onError,
		);

		await sleep(400);

		expect(secondCache.getKey("foo")).toBe("bar");
		expect(secondCache.getKey("bar")).toEqual({ foo: "bar" });
		expect(secondCache.getKey("baz")).toEqual([1, 2, 3]);

		expect(progressCount).toBeGreaterThan(0);
		expect(endCount).toBe(1);
		expect(errorCount).toBe(0);
		fs.rmSync(firstCache.cacheDirPath, { recursive: true, force: true });
		firstCache.destroy(true);
	});

	test("should error on file stream load with bad path", async () => {
		const cache = new FlatCache();
		// biome-ignore lint/suspicious/noImplicitAnyLet: test
		let errorMessage;

		const onError = (error: Error) => {
			errorMessage = error.message;
		};

		cache.loadFileStream(
			"bad/path/to/file",
			() => {},
			() => {},
			onError,
		);

		await sleep(10);

		expect(errorMessage).toBeDefined();
	});
});

describe("flat-cache ttl of zero with a default ttl", () => {
	const cacheDir = ".cachefoo-zero-ttl";
	const options = { cacheDir, cacheId: "zero", ttl: 1000 };

	const loaders = {
		load: async (cache: FlatCache) => {
			cache.load();
		},
		loadFile: async (cache: FlatCache) => {
			cache.loadFile(cache.cacheFilePath);
		},
		loadFileStream: async (cache: FlatCache) =>
			new Promise<void>((resolve, reject) => {
				cache.loadFileStream(cache.cacheFilePath, () => {}, resolve, reject);
			}),
	};
	const loaderNames = Object.keys(loaders) as Array<keyof typeof loaders>;

	const writeItems = (items: unknown) => {
		fs.mkdirSync(cacheDir, { recursive: true });
		fs.writeFileSync(new FlatCache(options).cacheFilePath, stringify(items));
	};

	const expiresOf = (cache: FlatCache, key: string) =>
		cache.items.find((item) => item.key === key)?.expires;

	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["Date"] });
	});

	afterEach(() => {
		vi.useRealTimers();
		fs.rmSync(cacheDir, { recursive: true, force: true });
	});

	test.each(loaderNames)(
		"should keep the zero override and the deadlines after two cycles of save and %s",
		async (loader) => {
			const start = Date.now();
			let cache = new FlatCache(options);
			cache.set("number", "value", 0);
			cache.set("string", "value", "0");
			cache.setKey("shorthand", "value", "0s");
			cache.set("omitted", "value");
			cache.setKey("undefined", "value", undefined);
			cache.set("positive", "value", "5s");
			cache.set("replaced", "value", 0);
			cache.set("replaced", "value", 5000);

			for (let cycle = 0; cycle < 2; cycle++) {
				cache.save();
				vi.advanceTimersByTime(100);
				cache = new FlatCache(options);
				await loaders[loader](cache);
			}

			expect(expiresOf(cache, "omitted")).toBe(start + 1000);
			expect(expiresOf(cache, "undefined")).toBe(start + 1000);
			expect(expiresOf(cache, "positive")).toBe(start + 5000);
			expect(expiresOf(cache, "replaced")).toBe(start + 5000);
			vi.advanceTimersByTime(60_000);
			expect(cache.keys()).toEqual(["number", "string", "shorthand"]);
		},
	);

	test.each(loaderNames)(
		"should restore a zero override from the object format with %s",
		async (loader) => {
			writeItems({ foo: { key: "foo", value: "bar", expires: 0 } });

			let cache = new FlatCache(options);
			await loaders[loader](cache);
			cache.save();
			cache = new FlatCache(options);
			cache.load();
			vi.advanceTimersByTime(60_000);

			expect(cache.get("foo")).toBe("bar");
		},
	);

	test.each([
		// The two array loaders are different: only loadFileStream() ignores the default ttl
		{ loader: "loadFile", format: "array", inherits: true },
		{ loader: "loadFile", format: "object", inherits: false },
		{ loader: "loadFileStream", format: "array", inherits: false },
	] as const)(
		"should load an item with no expires from the $format format with $loader",
		async ({ loader, format, inherits }) => {
			const item = { key: "foo", value: "bar" };
			writeItems(format === "array" ? [item] : { foo: item });

			const cache = new FlatCache(options);
			await loaders[loader](cache);

			expect(expiresOf(cache, "foo")).toBe(
				inherits ? Date.now() + 1000 : undefined,
			);
			// The item is not an explicit zero, so the next array load applies the default ttl
			cache.save();
			const nextCache = new FlatCache(options);
			nextCache.load();
			expect(expiresOf(nextCache, "foo")).toBe(Date.now() + 1000);
		},
	);

	test("should save the deadline that a hook gives to a write with a ttl of 0", () => {
		const cache = new FlatCache(options);
		cache.cache.onHook({
			event: "BEFORE_SET",
			handler: (item: { ttl?: number }) => {
				item.ttl = 5000;
			},
		});
		cache.set("foo", "bar", 0);
		cache.save();

		const nextCache = new FlatCache(options);
		nextCache.load();
		expect(expiresOf(nextCache, "foo")).toBe(Date.now() + 5000);
	});

	test.each([0, "0", "0s"])("should ignore a default ttl of %j", (ttl) => {
		const cache = new FlatCache({ cacheDir, ttl });
		cache.set("foo", "bar");
		expect(cache.cache.ttl).toBeUndefined();
		expect(expiresOf(cache, "foo")).toBeUndefined();
	});

	test("should not change the zero ttl rule of the memory cache", () => {
		const cache = new FlatCache(options);
		cache.set("foo", "bar", 0);
		cache.cache.set("foo", "bar", 0);
		expect(cache.get("foo")).toBeUndefined();
	});

	test("should report an incorrect default ttl on a write and not in the constructor", () => {
		const cache = new FlatCache({ cacheDir, ttl: "incorrect" });
		expect(() => cache.set("foo", "bar")).toThrow("Unsupported time format");
	});

	test("should inherit the default for a ttl of null and give no expiration time for NaN", () => {
		const cache = new FlatCache(options);
		cache.set("null", "value", null as unknown as undefined);
		cache.set("nan", "value", Number.NaN);
		expect(expiresOf(cache, "null")).toBe(Date.now() + 1000);
		vi.advanceTimersByTime(60_000);
		expect(cache.keys()).toEqual(["nan"]);
	});
});

describe("flat-cache exported functions", () => {
	test("should create a new cache", () => {
		const cache = create({ cacheId: "cache5" });
		expect(cache.cacheId).toBe("cache5");
	});
	test("should create a new cache with directory", () => {
		const cache = create({ cacheDir: ".cachefoo5", cacheId: "cache5" });
		expect(cache.cacheId).toBe("cache5");
		expect(cache.cacheDir).toBe(".cachefoo5");
	});
	test("should create a new cache from file", () => {
		const firstCache = new FlatCache({
			cacheDir: ".cachefoo4",
			cacheId: "cache6",
		});
		firstCache.setKey("foo", "bar");
		firstCache.setKey("bar", { foo: "bar" });
		firstCache.setKey("baz", [1, 2, 3]);
		firstCache.save();
		const filePath = firstCache.cacheFilePath;
		const cache = createFromFile(filePath);
		expect(cache.getKey("foo")).toBe("bar");
		expect(cache.getKey("bar")).toEqual({ foo: "bar" });
		expect(cache.getKey("baz")).toEqual([1, 2, 3]);
		fs.rmSync(firstCache.cacheDirPath, { recursive: true, force: true });
	});
	test("should clear all caches", () => {
		const cache1 = create({ cacheId: "cache1" });
		const cache2 = create({ cacheId: "cache2" });
		clearAll();
		expect(cache1.cache.size).toBe(0);
		expect(cache2.cache.size).toBe(0);
		expect(fs.existsSync(cache1.cacheFilePath)).toBe(false);
		expect(fs.existsSync(cache2.cacheFilePath)).toBe(false);
	});
	test("should clear cache by id", () => {
		const cacheId = faker.string.alphanumeric(10);
		const cache = create({ cacheId });
		const data = {
			key: faker.string.alphanumeric(10),
			value: faker.string.alphanumeric(20),
		};
		cache.set(data.key, data.value);
		cache.save();
		expect(fs.existsSync(cache.cacheFilePath)).toBe(true);
		clearCacheById(cacheId);
		expect(fs.existsSync(cache.cacheFilePath)).toBe(false);
	});
});

describe("flat-cache with JSON", () => {
	test("should be able to set and get via JSON parse and stringify methods", () => {
		const options = {
			serialize: JSON.stringify,
			deserialize: JSON.parse,
		};
		const cache = new FlatCache(options);
		cache.set("foo", { bar: "baz" });
		cache.set("bar", [1, 2, 3]);
		expect(cache.get("foo")).toEqual({ bar: "baz" });
		expect(cache.get("bar")).toEqual([1, 2, 3]);
		cache.save();
		expect(fs.existsSync(cache.cacheFilePath)).toBe(true);
		const cache2 = new FlatCache(options);
		cache2.load();
		expect(cache2.get("foo")).toEqual({ bar: "baz" });
		expect(cache2.get("bar")).toEqual([1, 2, 3]);
		fs.rmSync(cache.cacheDirPath, { recursive: true, force: true });
	});
});

describe("flat cache as a default export for create", () => {
	test("should create a new cache", () => {
		const cache = defaultFlatCache.create({ cacheId: "cache5" });
		expect(cache.cacheId).toBe("cache5");
	});
});
