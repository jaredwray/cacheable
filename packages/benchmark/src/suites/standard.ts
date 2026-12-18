import { Suite } from "../suite.js";
import type { Scenario } from "../types.js";
import type { ValueFactory, ValueKind } from "../workload.js";

export type StandardSuiteOptions = {
	/** The number of keys. Default: 10000. */
	keys?: number;
	/** The type of the values, or a function that makes the values. Default: `string`. */
	value?: ValueKind | ValueFactory;
	/** The seed of the random number generator. Default: 42. */
	seed?: number;
	/** The time to live of the `set (ttl)` scenario, in milliseconds. Default: 60000. */
	ttl?: number;
	/** The part of the `mixed` scenario operations that are writes, from 0 to 1. Default: 0.1. */
	writeRatio?: number;
};

/**
 * Make the standard performance suite.
 * Use it for a cache that has no size limit.
 *
 * Scenarios:
 * - `set (new)`: write keys that are not in the cache.
 * - `set (overwrite)`: write keys that are in the cache.
 * - `get (hit)`: read keys that are in the cache.
 * - `get (miss)`: read keys that are not in the cache.
 * - `has`: test for keys that are in the cache.
 * - `delete`: delete keys that are in the cache.
 * - `set (ttl)`: write keys with an expiry time.
 * - `mixed`: read and write popular keys.
 * @param options The suite options.
 */
export function standardSuite(options: StandardSuiteOptions = {}): Suite {
	const ttl = options.ttl ?? 60_000;
	const writeRatio = options.writeRatio ?? 0.1;
	const readPercent = Math.round((1 - writeRatio) * 100);
	const writePercent = 100 - readPercent;

	const scenarios: Scenario[] = [
		{
			name: "set (new)",
			description: "Write keys that are not in the cache.",
			emptyBeforeBatch: true,
			run: (cache, workload, index) =>
				cache.set(workload.key(index), workload.value(index)),
		},
		{
			name: "set (overwrite)",
			description: "Write keys that are in the cache.",
			setup: (cache, workload) => workload.fill(cache),
			run: (cache, workload, index) =>
				cache.set(workload.randomKey(index), workload.value(index)),
		},
		{
			name: "get (hit)",
			description: "Read keys that are in the cache.",
			setup: (cache, workload) => workload.fill(cache),
			run: (cache, workload, index) => cache.get(workload.randomKey(index)),
		},
		{
			name: "get (miss)",
			description: "Read keys that are not in the cache.",
			setup: (cache, workload) => workload.fill(cache),
			run: (cache, workload, index) => cache.get(workload.missKey(index)),
		},
		{
			name: "has",
			description: "Test for keys that are in the cache.",
			requires: ["has"],
			setup: (cache, workload) => workload.fill(cache),
			run: (cache, workload, index) => cache.has?.(workload.randomKey(index)),
		},
		{
			name: "delete",
			description: "Delete keys that are in the cache.",
			requires: ["delete"],
			beforeBatch: async (cache, workload, batch) => {
				const end = batch.start + batch.size;
				for (let index = batch.start; index < end; index++) {
					await cache.set(workload.key(index), workload.value(index));
				}
			},
			run: (cache, workload, index) => cache.delete?.(workload.key(index)),
		},
		{
			name: "set (ttl)",
			description: `Write keys with an expiry time of ${ttl} ms.`,
			requires: ["setWithTtl"],
			setup: (cache, workload) => workload.fill(cache),
			run: (cache, workload, index) =>
				cache.setWithTtl?.(
					workload.randomKey(index),
					workload.value(index),
					ttl,
				),
		},
		{
			name: `mixed ${readPercent}/${writePercent}`,
			description: `Read (${readPercent}%) and write (${writePercent}%) keys with a Zipf distribution.`,
			setup: (cache, workload) => workload.fill(cache),
			run: (cache, workload, index) =>
				workload.chance(index) < writeRatio
					? cache.set(workload.zipfKey(index), workload.value(index))
					: cache.get(workload.zipfKey(index)),
		},
	];

	return new Suite({
		name: "Standard suite",
		description: "The speed of the basic operations of a cache.",
		workload: {
			keys: options.keys,
			value: options.value,
			seed: options.seed,
		},
		scenarios,
	});
}
