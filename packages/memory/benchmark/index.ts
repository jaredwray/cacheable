// The benchmark of @cacheable/memory. It uses @cacheable/benchmark.
//
// Run `pnpm benchmark` to print the full report.
// Run `pnpm benchmark --markdown` to print the summary tables for the README file.
//
// Node.js removes the types when it runs this file. Use Node.js 22.18 or a later version.
import process from "node:process";
import {
	type CacheAdapter,
	defineAdapter,
	lruSuite,
	mapAdapter,
	referenceLruAdapter,
	report,
	runSuite,
	standardSuite,
} from "@cacheable/benchmark";
// This import gives the build of this package. Run `pnpm build` first.
import {
	CacheableMemory,
	type CacheableMemoryOptions,
} from "@cacheable/memory";
import { BentoCache, bentostore } from "bentocache";
import { memoryDriver } from "bentocache/drivers/memory";
import { createLRU } from "lru.min";
import NodeCache from "node-cache";
import QuickLRU from "quick-lru";
import packageJson from "../package.json" with { type: "json" };

// The number of items for a cache that must not evict items.
// bentocache, quick-lru, and lru.min need a limit.
// This limit is larger than the key set of the standard suite.
const NO_LIMIT = 1_000_000;

/**
 * Make an adapter for CacheableMemory.
 * @param name The name that the report shows.
 * @param options The CacheableMemory options.
 */
const cacheableMemoryAdapter = (
	name: string,
	options: CacheableMemoryOptions = {},
): CacheAdapter =>
	defineAdapter({
		name,
		version: packageJson.version,
		create: ({ maxSize }) => {
			const cache = new CacheableMemory({ ...options, lruSize: maxSize ?? 0 });
			return {
				get: (key) => cache.get(key),
				set: (key, value) => cache.set(key, value),
				setWithTtl: (key, value, ttlMs) => cache.set(key, value, ttlMs),
				delete: (key) => cache.delete(key),
				has: (key) => cache.has(key),
				clear: () => cache.clear(),
				close: () => cache.stopIntervalCheck(),
			};
		},
	});

// The default configuration uses one Map store. The cache does not calculate a store hash.
const cacheableMemory = cacheableMemoryAdapter("@cacheable/memory");
// 16 Map stores. The cache calculates a store hash for each key.
const cacheableMemoryHashStores = cacheableMemoryAdapter(
	"@cacheable/memory (storeHashSize: 16)",
	{ storeHashSize: 16 },
);

const nodeCache = defineAdapter({
	name: "node-cache",
	package: "node-cache",
	create: () => {
		const cache = new NodeCache();
		return {
			get: (key) => cache.get(key),
			set: (key, value) => cache.set(key, value),
			// node-cache uses seconds.
			setWithTtl: (key, value, ttlMs) => cache.set(key, value, ttlMs / 1000),
			delete: (key) => cache.del(key),
			has: (key) => cache.has(key),
			clear: () => cache.flushAll(),
			close: () => cache.close(),
		};
	},
});

const bentoCache = defineAdapter({
	name: "bentocache",
	package: "bentocache",
	create: ({ maxSize }) => {
		const cache = new BentoCache({
			default: "memory",
			stores: {
				memory: bentostore().useL1Layer(
					memoryDriver({ maxItems: maxSize ?? NO_LIMIT }),
				),
			},
		});
		return {
			get: (key) => cache.get({ key }),
			set: (key, value) => cache.set({ key, value }),
			setWithTtl: (key, value, ttlMs) => cache.set({ key, value, ttl: ttlMs }),
			delete: (key) => cache.delete({ key }),
			has: (key) => cache.has({ key }),
			clear: () => cache.clear(),
			close: () => cache.disconnectAll(),
		};
	},
});

const quickLru = defineAdapter({
	name: "quick-lru",
	package: "quick-lru",
	create: ({ maxSize }) =>
		new QuickLRU<string, unknown>({ maxSize: maxSize ?? NO_LIMIT }),
});

const lruMin = defineAdapter({
	name: "lru.min",
	package: "lru.min",
	create: ({ maxSize }) =>
		createLRU<string, unknown>({ max: maxSize ?? NO_LIMIT }),
});

const onProgress = (message: string) => process.stderr.write(`${message}\n`);

const standard = await runSuite(
	standardSuite(),
	[cacheableMemory, cacheableMemoryHashStores, mapAdapter, nodeCache, bentoCache],
	{ onProgress },
);

const lru = await runSuite(
	lruSuite(),
	[
		cacheableMemory,
		cacheableMemoryHashStores,
		quickLru,
		lruMin,
		bentoCache,
		referenceLruAdapter,
	],
	{ onProgress },
);

if (process.argv.includes("--markdown")) {
	process.stdout.write(
		await report.markdown([standard, lru], { summary: true }),
	);
} else {
	report.console([standard, lru]);
}
