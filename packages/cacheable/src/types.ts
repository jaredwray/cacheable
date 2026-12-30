import type {
	CacheableItem,
	GetOrSetFunctionOptions as UtilsGetOrSetFunctionOptions,
	WrapFunctionOptions as UtilsWrapFunctionOptions,
} from "@cacheable/utils";
import type {
	Keyv,
	KeyvBridgeStore,
	KeyvStorageAdapter,
	KeyvValue,
} from "keyv";
import type { CacheableSync, CacheableSyncOptions } from "./sync.js";

/**
 * The time-to-live of a write: a number in milliseconds or a string such as `1s` or `1h`.
 * `undefined`, `null`, or `Infinity` gives no expiration time. Zero or a negative number deletes the
 * key. If you omit the ttl, the write uses the default ttl.
 */
export type CacheableTtl = number | string | null | undefined;

/**
 * A ttl for each store. A field that you omit uses the default ttl of that store. A field that is
 * `undefined` or `null` gives no expiration time.
 */
export type PerStoreTtl = {
	/** The ttl for the primary store. */
	primary?: CacheableTtl;
	/** The ttl for the secondary store. */
	secondary?: CacheableTtl;
};

/** The payload of the `warn` event for a default ttl that is not valid. */
export type CacheableWarning = {
	message: string;
	ttl: unknown;
};

/**
 * The raw entry of a key: the value and the expiry time in milliseconds since the Unix epoch.
 * `undefined` is a cache miss. Keyv 5 exported a type with this name. Keyv 6 does not.
 */
export type StoredDataRaw<T> = KeyvValue<T> | undefined;

/**
 * A store for the cacheable instance: a Keyv 6 instance, a Keyv 6 storage adapter, or a storage
 * adapter with the Keyv 5 functions. Keyv 6 uses its bridge for a Keyv 5 storage adapter.
 */
export type CacheableStore = Keyv | KeyvStorageAdapter | KeyvBridgeStore;

/**
 * Options for {@link Cacheable.getOrSet}. Extends the shared `GetOrSetFunctionOptions` from
 * `@cacheable/utils` with per-store TTLs and tags. The `ttl` option also accepts a per-store object
 * (`{ primary, secondary }`) so the primary and secondary stores can be given different
 * expirations for that operation, while `tags` associates newly computed entries with tags for
 * invalidation.
 */
export type GetOrSetFunctionOptions = Omit<
	UtilsGetOrSetFunctionOptions,
	"ttl"
> & {
	ttl?: CacheableTtl | PerStoreTtl;
	/**
	 * Tags to associate with a newly computed entry for tag-based invalidation. Tags are only
	 * applied when `getOrSet` stores a value after a cache miss.
	 * @type {string[]}
	 */
	tags?: string[];
};

/**
 * Options for {@link Cacheable.wrap}. Identical to the shared `WrapFunctionOptions` from
 * `@cacheable/utils`, except `ttl` also accepts a per-store object (`{ primary, secondary }`) so the
 * primary and secondary stores can be given different expirations for the wrapped value.
 */
export type WrapFunctionOptions = Omit<UtilsWrapFunctionOptions, "ttl"> & {
	ttl?: CacheableTtl | PerStoreTtl;
};

export enum CacheableHooks {
	BEFORE_SET = "BEFORE_SET",
	AFTER_SET = "AFTER_SET",
	BEFORE_SET_MANY = "BEFORE_SET_MANY",
	AFTER_SET_MANY = "AFTER_SET_MANY",
	BEFORE_GET = "BEFORE_GET",
	AFTER_GET = "AFTER_GET",
	BEFORE_GET_MANY = "BEFORE_GET_MANY",
	AFTER_GET_MANY = "AFTER_GET_MANY",
	BEFORE_SECONDARY_SETS_PRIMARY = "BEFORE_SECONDARY_SETS_PRIMARY",
}

export enum CacheableEvents {
	ERROR = "error",
	WARN = "warn",
	CACHE_HIT = "cache:hit",
	CACHE_MISS = "cache:miss",
}

export type CacheableOptions = {
	/**
	 * The primary store for the cacheable instance
	 */
	primary?: CacheableStore;
	/**
	 * The secondary store for the cacheable instance
	 */
	secondary?: CacheableStore;
	/**
	 * Whether to enable statistics for the cacheable instance
	 */
	stats?: boolean;
	/**
	 * Whether the secondary store is non-blocking mode. It is set to false by default.
	 * If it is set to true then the secondary store will not block the primary store.
	 */
	nonBlocking?: boolean;
	/**
	 * The time-to-live for the cacheable instance and will be used as the default value.
	 * can be a number in milliseconds or a human-readable format such as `1s` for 1 second or `1h` for 1 hour
	 * or undefined if there is no time-to-live. The instance ignores zero, a negative number, or
	 * `NaN`, and emits `warn`.
	 */
	ttl?: CacheableTtl;
	/**
	 * The maximum time-to-live for the cacheable instance. When set, any TTL that exceeds this value
	 * is capped to maxTtl. Entries with no TTL will also be capped to maxTtl.
	 * Can be a number in milliseconds or a human-readable format such as `1s`, `1m`, `1h`, `1d`.
	 * Default is `undefined` (no maximum).
	 */
	maxTtl?: number | string;
	/**
	 * The namespace for the cacheable instance. It can be a string or a function that returns a string.
	 */
	namespace?: string | (() => string);
	/**
	 * The cacheId for the cacheable instance. This is primarily used for the wrap function to not have conflicts.
	 * If it is not set then it will be a random string that is generated
	 */
	cacheId?: string;
	/**
	 * The sync instance for the cacheable instance to enable synchronization across cache instances
	 */
	sync?: CacheableSync | CacheableSyncOptions;
	/**
	 * Enables the tag service so tag-based invalidation can be used and freshness checks run on
	 * every `get` / `getMany`. Tags must be explicitly enabled — while disabled, all tag
	 * operations are no-ops and values set with `tags` are stored without tag tracking. Enable
	 * this on every instance that shares the store (writers and readers) so invalidations are
	 * honored consistently across distributed instances. Default is `false`.
	 */
	tags?: boolean;
};

export type GetOptions = {
	/**
	 * If set, this will bypass the instances nonBlocking setting.
	 * @type {boolean}
	 */
	nonBlocking?: boolean;
};

export type SetOptions = {
	/**
	 * If set, this will bypass the instances nonBlocking setting.
	 * @type {boolean}
	 */
	nonBlocking?: boolean;
	/**
	 * Time-to-live. If you set a number it is milliseconds, if you set a string it is a
	 * human-readable format such as `1s` for 1 second or `1h` for 1 hour. If you omit it, the value
	 * gets the default time-to-live. `undefined`, `null`, or `Infinity` gives no expiration time.
	 * Zero or a negative number deletes the key.
	 *
	 * You can also pass a per-store object to give each store its own TTL for this operation, such
	 * as `{ primary: '10s', secondary: '5m' }`. A field that you omit uses the default TTL of that
	 * store. This is useful for multi-layer caches where the in-memory primary
	 * and a distributed secondary should expire at different rates.
	 * @type {number | string | null | PerStoreTtl}
	 */
	ttl?: CacheableTtl | PerStoreTtl;
	/**
	 * Tags to associate with the entry for tag-based invalidation. Invalidating any of these tags
	 * via `invalidateTag` / `invalidateTags` makes the entry stale, causing the next `get` to treat
	 * it as a miss and remove it.
	 * @type {string[]}
	 */
	tags?: string[];
};

/**
 * An item for `setMany` that can optionally carry tags for tag-based invalidation.
 */
export type CacheableSetItem = Omit<CacheableItem, "ttl"> & {
	/**
	 * Time-to-live. If you set a number it is milliseconds, if you set a string it is a
	 * human-readable format such as `1s` for 1 second or `1h` for 1 hour. If you omit it, the value
	 * gets the default time-to-live. `undefined`, `null`, or `Infinity` gives no expiration time.
	 * Zero or a negative number deletes the key.
	 *
	 * You can also pass a per-store object to give each store its own TTL for this item, such as
	 * `{ primary: '10s', secondary: '5m' }`. A field that you omit uses the default TTL of that store.
	 * @type {number | string | null | PerStoreTtl}
	 */
	ttl?: CacheableTtl | PerStoreTtl;
	/**
	 * Tags to associate with the entry for tag-based invalidation. Invalidating any of these tags
	 * via `invalidateTag` / `invalidateTags` makes the entry stale, causing the next `get` to treat
	 * it as a miss and remove it.
	 * @type {string[]}
	 */
	tags?: string[];
};

/**
 * The mutable item passed to the `BEFORE_SET` and `AFTER_SET` hooks. Within a `BEFORE_SET` handler
 * you may reassign `ttl` to give the entry a new expiration — either a single value (a number in
 * milliseconds or a shorthand string, applied to every store) or a per-store object
 * (`{ primary, secondary }`) so the primary and secondary stores expire at different rates. Any
 * assignment counts as an override (even assigning the value it already holds); a field omitted from
 * a per-store object keeps the TTL that the caller gave for that store. An `undefined` or `null`
 * TTL gives no expiration time, and zero or a negative number deletes the key.
 *
 * By the time `AFTER_SET` runs, `ttl` has been normalized to the effective **primary** TTL as a
 * number (the value written to the primary store, after `maxTtl` capping); the secondary store's
 * effective TTL is not exposed on the item.
 */
export type CacheableHookItem<T = unknown> = {
	key: string;
	value: T;
	ttl?: CacheableTtl | PerStoreTtl;
	tags?: string[];
};

/**
 * The item passed to the `AFTER_GET` hook after a `get` / `getRaw`.
 */
export type CacheableAfterGetItem = {
	key: string;
	result?: StoredDataRaw<unknown>;
	ttl?: number | string;
};

/**
 * The item passed to the `AFTER_GET_MANY` hook after a `getMany` / `getManyRaw`.
 */
export type CacheableAfterGetManyItem = {
	keys: string[];
	result: Array<StoredDataRaw<unknown>>;
};

/**
 * The item passed to the `BEFORE_SECONDARY_SETS_PRIMARY` hook. This hook only writes the primary
 * store, so its `ttl` is a single value (a number in milliseconds or a shorthand string), not a
 * per-store object.
 */
export type CacheableSecondarySetsPrimaryItem<T = unknown> = {
	key: string;
	value: T;
	ttl?: CacheableTtl;
};

export type TakeOptions = {
	/**
	 * If set, this will bypass the instances nonBlocking setting.
	 * @type {boolean}
	 */
	nonBlocking?: boolean;
};

export type HasOptions = {
	/**
	 * If set, this will bypass the instances nonBlocking setting.
	 * @type {boolean}
	 */
	nonBlocking?: boolean;
};

export type DeleteOptions = {
	/**
	 * If set, this will bypass the instances nonBlocking setting.
	 * @type {boolean}
	 */
	nonBlocking?: boolean;
};
