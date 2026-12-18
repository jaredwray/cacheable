import { Suite } from "../suite.js";
import type { Scenario } from "../types.js";
import {
	createRandom,
	type ValueFactory,
	type ValueKind,
} from "../workload.js";
import { lruChecks } from "./lru-checks.js";

export type LruSuiteOptions = {
	/** The maximum number of items that each cache can hold. Default: 10000. */
	maxSize?: number;
	/** The number of keys for each item that the cache can hold. Minimum: 3. Default: 10. */
	keyspaceFactor?: number;
	/** The type of the values, or a function that makes the values. Default: `string`. */
	value?: ValueKind | ValueFactory;
	/** The seed of the random number generator. Default: 42. */
	seed?: number;
	/** The skew of the Zipf distribution. Default: 0.99. */
	zipfSkew?: number;
	/** The part of the `mixed` scenario operations that are writes, from 0 to 1. Default: 0.2. */
	writeRatio?: number;
	/** The number of operations in the hit rate test. Default: 20 times `maxSize`. */
	traceLength?: number;
};

const HOT_SEQUENCE_LENGTH = 65_536;
const HOT_SEQUENCE_MASK = HOT_SEQUENCE_LENGTH - 1;

/**
 * Make the performance suite for a cache with a size limit and LRU eviction.
 * The benchmark gives the same `maxSize` to each adapter.
 *
 * Scenarios:
 * - `set (under capacity)`: write keys while the cache has free space.
 * - `set (evicting)`: write new keys while the cache is full. Each write evicts one item.
 * - `get (hit, full)`: read keys from a full cache. Each read changes the eviction sequence.
 * - `mixed`: read and write popular keys from a key set that is larger than the cache.
 *
 * Checks: the number of items held, the effect of a read on eviction, and the hit rate.
 * @param options The suite options.
 */
export function lruSuite(options: LruSuiteOptions = {}): Suite {
	const maxSize = options.maxSize ?? 10_000;
	const keyspaceFactor = options.keyspaceFactor ?? 10;
	if (!Number.isInteger(maxSize) || maxSize < 2) {
		throw new Error('The option "maxSize" must be an integer of 2 or more.');
	}

	if (!Number.isInteger(keyspaceFactor) || keyspaceFactor < 3) {
		throw new Error(
			'The option "keyspaceFactor" must be an integer of 3 or more.',
		);
	}

	const keys = maxSize * keyspaceFactor;
	const writeRatio = options.writeRatio ?? 0.2;
	const readPercent = Math.round((1 - writeRatio) * 100);
	const writePercent = 100 - readPercent;
	const traceLength = options.traceLength ?? maxSize * 20;
	const seed = options.seed ?? 42;

	// A random sequence of the keys that a full cache holds.
	const random = createRandom(seed);
	const hotSequence = new Uint32Array(HOT_SEQUENCE_LENGTH);
	for (let i = 0; i < HOT_SEQUENCE_LENGTH; i++) {
		hotSequence[i] = Math.floor(random() * maxSize);
	}

	const scenarios: Scenario[] = [
		{
			name: "set (under capacity)",
			description: "Write keys while the cache has free space.",
			emptyBeforeBatch: true,
			run: (cache, workload, index) =>
				cache.set(workload.key(index), workload.value(index)),
		},
		{
			name: "set (evicting)",
			description:
				"Write new keys while the cache is full. Each write evicts one item.",
			setup: async (cache, workload) => {
				// Fill the cache with the last keys. Then the first writes are also new keys.
				for (let i = workload.size - maxSize; i < workload.size; i++) {
					await cache.set(workload.keys[i], workload.value(i));
				}
			},
			run: (cache, workload, index) =>
				cache.set(workload.key(index), workload.value(index)),
		},
		{
			name: "get (hit, full)",
			description: "Read keys from a full cache.",
			setup: (cache, workload) => workload.fill(cache, maxSize),
			run: (cache, workload, index) =>
				cache.get(workload.keys[hotSequence[index & HOT_SEQUENCE_MASK]]),
		},
		{
			name: `mixed ${readPercent}/${writePercent}`,
			description: `Read (${readPercent}%) and write (${writePercent}%) keys with a Zipf distribution.`,
			setup: (cache, workload) => workload.fill(cache, maxSize),
			run: (cache, workload, index) =>
				workload.chance(index) < writeRatio
					? cache.set(workload.zipfKey(index), workload.value(index))
					: cache.get(workload.zipfKey(index)),
		},
	];

	return new Suite({
		name: "LRU suite",
		description:
			"The speed and the eviction behavior of a cache with a size limit.",
		workload: {
			keys,
			value: options.value,
			seed,
			zipfSkew: options.zipfSkew,
		},
		maxSize,
		scenarios,
		checks: lruChecks({ maxSize, traceLength }),
		parameters: {
			zipfSkew: options.zipfSkew ?? 0.99,
		},
	});
}
