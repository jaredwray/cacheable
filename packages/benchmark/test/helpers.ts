import { ReferenceLru } from "../src/suites/reference-lru.js";
import type {
	CacheAdapter,
	CacheCreateOptions,
	CacheInstance,
	RunOptions,
} from "../src/types.js";

export const PROBE_KEY = "@cacheable/benchmark:probe";

/** Run options that make a test fast. */
export const fast: RunOptions = {
	time: 1,
	warmupTime: 0,
	minSamples: 2,
	rounds: 1,
	batchSize: 10,
};

export type Op = {
	adapter: string;
	/** The number of the cache instance, in the sequence of the `create` calls. */
	instance: number;
	method: string;
	key?: string;
	/** `true` when the key was in the cache before the call. */
	present?: boolean;
	/** The number of items before the call. */
	size?: number;
	result?: unknown;
	ttl?: number;
	options?: CacheCreateOptions;
};

type Store = {
	get(key: string): unknown;
	set(key: string, value: unknown): unknown;
	has(key: string): boolean;
	delete(key: string): boolean;
	clear(): void;
	readonly size: number;
};

export type RecordingOptions = {
	/** Make the store behind the adapter. Default: a `Map`. */
	store?: (options: CacheCreateOptions) => Store;
	/** The optional methods that the cache does not have. */
	omit?: Array<"has" | "delete" | "clear" | "setWithTtl" | "close">;
	/** Return promises from all methods. */
	async?: boolean;
};

export type Recording = {
	adapter: CacheAdapter;
	/** All calls, without the calls of the adapter probe. */
	ops: Op[];
	/** The largest number of calls that were in progress at the same time. */
	maxInFlight: () => number;
};

/**
 * Make an adapter that records each call with the state of the cache before the call.
 */
export function recording(
	name: string,
	options: RecordingOptions = {},
	sharedOps: Op[] = [],
): Recording {
	const ops = sharedOps;
	const omit = new Set(options.omit ?? []);
	let instances = 0;
	let inFlight = 0;
	let maxInFlight = 0;

	const wrap = <T>(compute: () => T): T | Promise<T> => {
		if (!options.async) {
			return compute();
		}

		inFlight++;
		maxInFlight = Math.max(maxInFlight, inFlight);
		return Promise.resolve().then(() => {
			inFlight--;
			return compute();
		});
	};

	const adapter: CacheAdapter = {
		name,
		create(createOptions) {
			const instance = instances++;
			const store =
				options.store?.(createOptions) ?? new Map<string, unknown>();
			const record = (op: Omit<Op, "adapter" | "instance">) => {
				if (op.key !== PROBE_KEY) {
					ops.push({ adapter: name, instance, ...op });
				}
			};

			record({ method: "create", options: createOptions });
			const cache: CacheInstance = {
				get: (key) =>
					wrap(() => {
						const present = store.has(key);
						const result = store.get(key);
						record({ method: "get", key, present, result });
						return result;
					}),
				set: (key, value) =>
					wrap(() => {
						record({
							method: "set",
							key,
							present: store.has(key),
							size: store.size,
						});
						store.set(key, value);
					}),
			};
			if (!omit.has("setWithTtl")) {
				cache.setWithTtl = (key, value, ttl) =>
					wrap(() => {
						record({
							method: "setWithTtl",
							key,
							present: store.has(key),
							ttl,
						});
						store.set(key, value);
					});
			}

			if (!omit.has("has")) {
				cache.has = (key) =>
					wrap(() => {
						const result = store.has(key);
						record({ method: "has", key, present: result, result });
						return result;
					});
			}

			if (!omit.has("delete")) {
				cache.delete = (key) =>
					wrap(() => {
						record({ method: "delete", key, present: store.has(key) });
						return store.delete(key);
					});
			}

			if (!omit.has("clear")) {
				cache.clear = () =>
					wrap(() => {
						record({ method: "clear" });
						store.clear();
					});
			}

			if (!omit.has("close")) {
				cache.close = () => {
					record({ method: "close" });
				};
			}

			return cache;
		},
	};

	return { adapter, ops, maxInFlight: () => maxInFlight };
}

/** Make a recording adapter on the exact LRU cache of the package. */
export function recordingLru(name: string, options: RecordingOptions = {}) {
	return recording(name, {
		store: ({ maxSize }) => new ReferenceLru(maxSize),
		...options,
	});
}

/** Get the calls of one method. */
export function calls(ops: Op[], method: string): Op[] {
	return ops.filter((op) => op.method === method);
}
