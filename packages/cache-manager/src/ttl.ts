import { shorthandToMilliseconds } from "@cacheable/utils";
import type { Keyv } from "keyv";

/**
 * The time to live of a write in milliseconds. `undefined`, `null`, or `Infinity` gives no expiration
 * time. Zero or a negative number deletes the key. If you omit the ttl, the write uses the default ttl.
 */
export type CacheTtl = number | null | undefined;

/** Shows that the caller omitted the ttl. This is different from an explicit `undefined`. */
export const omittedTtl = Symbol("omittedTtl");

export type TtlInput = CacheTtl | typeof omittedTtl;

/**
 * Resolves the ttl of a write. `Infinity` is no expiration time. A result of zero or less means that
 * the write must delete the key. `undefined` means that each store uses its own default.
 * @throws {TypeError} If the ttl is `NaN`
 */
export const resolveTtl = (
	ttl: TtlInput,
	defaultTtl: number | undefined,
): number | undefined => {
	if (ttl === omittedTtl) {
		return defaultTtl;
	}

	if (Number.isNaN(ttl)) {
		throw new TypeError("The ttl must not be NaN.");
	}

	return ttl ?? Number.POSITIVE_INFINITY;
};

/** Tells if a write must delete the key. A Keyv instance can keep a value that has such a ttl. */
export const isExpiredTtl = (ttl: number | undefined): boolean =>
	ttl !== undefined && ttl <= 0;

/**
 * Gives the ttl argument for a store. A store that has its own default uses that default for
 * `undefined`, thus it needs a value for no expiration time.
 */
export const toStoreTtl = (
	ttl: number | undefined,
	store: Keyv,
): number | undefined => {
	if (ttl !== Number.POSITIVE_INFINITY) {
		return ttl;
	}

	if (store.ttl === undefined) {
		return undefined;
	}

	// Only Keyv 5 has `generateIterator()`. It uses zero for no expiration time, and it sends
	// `Infinity` to the storage adapter, where the write can fail.
	return "generateIterator" in store ? 0 : ttl;
};

type TtlSource = { ttl?: number | string; store?: TtlSource } | undefined;

/**
 * Gives the default ttl of a store, or `Infinity` if it has no default. A storage adapter can have the
 * default. `KeyvCacheableMemory` keeps it in its own `store`, and it can be a string such as `1h`.
 */
const getStoreDefaultTtl = (store: Keyv): number => {
	const adapter = store.store as TtlSource;
	for (const source of [store as TtlSource, adapter, adapter?.store]) {
		const ttl = shorthandToMilliseconds(source?.ttl);
		if (ttl !== undefined && ttl > 0) {
			return ttl;
		}
	}

	return Number.POSITIVE_INFINITY;
};

/**
 * Gives the ttl for a copy of a value from a lower store. The copy must not live longer than the
 * value in the lower store. A shorter ttl, or a shorter default of the upper store, stays.
 */
export const toCopyTtl = (
	ttl: number | undefined,
	remainingTtl: number,
	store: Keyv,
): number => Math.min(ttl ?? getStoreDefaultTtl(store), remainingTtl);

/** Gives the expiration time of a value that the cache writes now. */
export const toExpires = (ttl: number | undefined): number | undefined =>
	ttl === undefined || ttl === Number.POSITIVE_INFINITY
		? undefined
		: Date.now() + Math.max(0, ttl);
