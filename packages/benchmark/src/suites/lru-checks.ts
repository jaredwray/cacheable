import type { CacheInstance, Check, CheckContext } from "../types.js";
import type { Workload } from "../workload.js";
import { ReferenceLru } from "./reference-lru.js";

export type LruCheckOptions = {
	/** The maximum number of items that each cache can hold. */
	maxSize: number;
	/** The number of operations in the hit rate test. */
	traceLength: number;
};

function isMiss(value: unknown): boolean {
	return value === undefined || value === null;
}

async function fillToCapacity(
	cache: CacheInstance,
	workload: Workload,
	maxSize: number,
): Promise<void> {
	for (let i = 0; i < maxSize; i++) {
		await cache.set(workload.keys[i], workload.value(i));
	}
}

/**
 * Fill a cache, read the oldest key, then write new keys.
 * @returns The state of the oldest key (which the test read) and of the second key.
 */
async function readOldestThenInsert(
	context: CheckContext,
	maxSize: number,
	inserts: number,
): Promise<{ oldestIsPresent: boolean; secondIsPresent: boolean }> {
	const { workload } = context;
	const cache = await context.create({ maxSize });
	await fillToCapacity(cache, workload, maxSize);
	await cache.get(workload.keys[0]);
	for (let i = maxSize; i < maxSize + inserts; i++) {
		await cache.set(workload.keys[i], workload.value(i));
	}

	return {
		oldestIsPresent: !isMiss(await cache.get(workload.keys[0])),
		secondIsPresent: !isMiss(await cache.get(workload.keys[1])),
	};
}

/**
 * Count the items that a cache holds after the test writes more keys than the limit.
 */
function itemsHeldCheck({ maxSize }: LruCheckOptions): Check {
	return {
		name: "items held",
		async run(context) {
			const { workload } = context;
			const cache = await context.create({ maxSize });
			// The number of writes is not a multiple of the limit. A cache that evicts
			// a group of items at each multiple then shows the items that it holds between two evictions.
			const count = Math.floor(maxSize * 2.5);
			for (let i = 0; i < count; i++) {
				await cache.set(workload.keys[i], workload.value(i));
			}

			// A read can change the eviction sequence. Thus the test prefers has(),
			// and it examines the newest keys first.
			let held = 0;
			for (let i = count - 1; i >= 0; i--) {
				const key = workload.keys[i];
				const present = cache.has
					? Boolean(await cache.has(key))
					: !isMiss(await cache.get(key));
				if (present) {
					held++;
				}
			}

			return { "items held": held };
		},
	};
}

/**
 * Find if a read keeps a key in the cache longer than the keys that the test did not read.
 *
 * Results:
 * - `yes`: the cache evicted the oldest key that the test did not read. This is exact LRU.
 * - `approximate`: the cache kept the key that the test read, but it evicted other keys late.
 * - `no`: the cache evicted the key that the test read.
 * - `no eviction`: the cache did not evict a key.
 */
function getPromotesCheck({ maxSize }: LruCheckOptions): Check {
	return {
		name: "get promotes",
		async run(context) {
			const column = "get promotes";
			const first = await readOldestThenInsert(context, maxSize, 1);
			if (!first.oldestIsPresent) {
				return { [column]: "no" };
			}

			if (!first.secondIsPresent) {
				return { [column]: "yes" };
			}

			// The cache did not evict a key after one write. Write almost a full cache of new keys.
			// An exact LRU cache then holds only the key that the test read and the new keys.
			const second = await readOldestThenInsert(context, maxSize, maxSize - 1);
			if (!second.oldestIsPresent) {
				return { [column]: "no" };
			}

			return {
				[column]: second.secondIsPresent ? "no eviction" : "approximate",
			};
		},
	};
}

function formatDifference(points: number): string {
	const rounded = Math.round(points * 10) / 10;
	if (rounded === 0) {
		return "0.0 pts";
	}

	return `${rounded > 0 ? "+" : "-"}${Math.abs(rounded).toFixed(1)} pts`;
}

/**
 * Measure the hit rate of a cache-aside workload with a Zipf distribution.
 * The test compares the result with an exact LRU cache of the same size.
 */
function hitRateCheck({ maxSize, traceLength }: LruCheckOptions): Check {
	let exactHits: number | undefined;

	return {
		name: "hit rate",
		async run(context) {
			const { workload } = context;
			const trace = workload.zipfTrace(traceLength);

			if (exactHits === undefined) {
				const exact = new ReferenceLru(maxSize);
				exactHits = 0;
				for (const keyIndex of trace) {
					const key = workload.keys[keyIndex];
					if (exact.get(key) === undefined) {
						exact.set(key, workload.value(keyIndex));
					} else {
						exactHits++;
					}
				}
			}

			const cache = await context.create({ maxSize });
			let hits = 0;
			for (const keyIndex of trace) {
				const key = workload.keys[keyIndex];
				if (isMiss(await cache.get(key))) {
					await cache.set(key, workload.value(keyIndex));
				} else {
					hits++;
				}
			}

			const hitRate = (hits / trace.length) * 100;
			const exactRate = (exactHits / trace.length) * 100;
			return {
				"hit rate": `${hitRate.toFixed(1)}%`,
				"vs exact LRU": formatDifference(hitRate - exactRate),
			};
		},
	};
}

/**
 * Make the behavior tests of the LRU suite. The benchmark does not time these tests.
 * @param options The size of the caches and the length of the hit rate test.
 */
export function lruChecks(options: LruCheckOptions): Check[] {
	return [
		itemsHeldCheck(options),
		getPromotesCheck(options),
		hitRateCheck(options),
	];
}
