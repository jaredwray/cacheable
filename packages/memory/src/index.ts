import {
	type CacheableItem,
	type CacheableStoreItem,
	type CacheSyncInstance,
	type GetOrSetFunctionOptions,
	type GetOrSetSyncKey,
	type GetOrSetSyncOptions,
	getOrSetSync,
	HashAlgorithm,
	hashToNumberSync,
	Stats,
	type WrapFunctionOptions,
	wrapSync,
} from "@cacheable/utils";
import { Hookified } from "hookified";
import { LruItem, LruList } from "./memory-lru.js";
import { isInvalidDefaultTtl, timeToMilliseconds } from "./memory-ttl.js";

/**
 * Lifecycle hooks fired by {@link CacheableMemory}. Register handlers with the inherited
 * `onHook(hook, handler)` method. Hooks are dispatched synchronously via `hookSync`, which skips
 * `async` handler functions entirely — register only synchronous handlers.
 */
export enum CacheableMemoryHooks {
	BEFORE_SET = "BEFORE_SET",
	AFTER_SET = "AFTER_SET",
	BEFORE_SET_MANY = "BEFORE_SET_MANY",
	AFTER_SET_MANY = "AFTER_SET_MANY",
	BEFORE_GET = "BEFORE_GET",
	AFTER_GET = "AFTER_GET",
	BEFORE_GET_MANY = "BEFORE_GET_MANY",
	AFTER_GET_MANY = "AFTER_GET_MANY",
	BEFORE_DELETE = "BEFORE_DELETE",
	AFTER_DELETE = "AFTER_DELETE",
	BEFORE_DELETE_MANY = "BEFORE_DELETE_MANY",
	AFTER_DELETE_MANY = "AFTER_DELETE_MANY",
	BEFORE_CLEAR = "BEFORE_CLEAR",
	AFTER_CLEAR = "AFTER_CLEAR",
}

export type StoreHashAlgorithmFunction = (
	key: string,
	storeHashSize: number,
) => number;

/**
 * @typedef {Object} CacheableMemoryOptions
 * @property {number|string|null} [ttl] - The default time-to-live. A number is in milliseconds. A string is a human-readable format
 * such as `1s` for 1 second or `1h` for 1 hour. `undefined`, `null`, or `Infinity` gives no default. The cache ignores zero, a negative
 * number, and `NaN`, and emits `warn`.
 * @property {number|string} [maxTtl] - Maximum Time to Live - The upper bound for any TTL set on a cache entry. If a TTL (whether from the
 * default or per-entry) exceeds this value, the entry's TTL is capped to maxTtl. Can be a number in milliseconds or a human-readable
 * format such as `1s`, `1m`, `1h`, `1d`. Default is `undefined` (no maximum).
 * @property {boolean} [useClone] - If true, it will clone the value before returning it. If false, it will return the value directly. Default is true.
 * @property {number} [lruSize] - The size of the LRU cache. If set to 0, it will not use LRU cache. Default is 0. If you are using LRU then the limit is based on Map() size 17mm.
 * @property {number} [checkInterval] - The interval to check for expired items. If set to 0, it will not check for expired items. Default is 0.
 * @property {number} [storeHashSize] - The number of Map stores. Default is 1. With 2 or more stores, the cache calculates a hash for each key to select the store.
 * @property {boolean} [stats] - If true, it will track statistics such as hits, misses, gets, sets, and deletes for this
 * instance. Statistics are accessible via the `stats` property. Default is `false`.
 */
export type CacheableMemoryOptions = {
	ttl?: number | string | null;
	maxTtl?: number | string;
	useClone?: boolean;
	lruSize?: number;
	checkInterval?: number;
	storeHashSize?: number;
	storeHashAlgorithm?:
		| HashAlgorithm
		| ((key: string, storeHashSize: number) => number);
	stats?: boolean;
};

/**
 * The options of a write. `ttl` is relative to the time of the write, and `expire` is an absolute time.
 * If `ttl` has a value, the cache ignores `expire`. If the object has no `ttl` property and no `expire`
 * property, the write uses the default ttl.
 */
export type SetOptions = {
	ttl?: number | string | null;
	expire?: number | Date;
};

/**
 * The time-to-live of a write:
 * - An omitted ttl uses the default ttl.
 * - A positive number, or a string such as `1h`, is the time-to-live.
 * - `undefined`, `null`, or `Infinity` gives no expiration time, also when the cache has a default ttl.
 * - Zero, a negative number, or a string such as `0s` deletes the key.
 * - `NaN` causes a `TypeError`.
 */
export type CacheableMemoryTtl =
	| number
	| string
	| SetOptions
	| null
	| undefined;

/** The options of {@link CacheableMemory.wrap}. A `ttl` of `null` gives no expiration time. */
export type CacheableMemoryWrapOptions = Omit<WrapFunctionOptions, "ttl"> & {
	ttl?: number | string | null;
};

/** The options of {@link CacheableMemory.getOrSet}. A `ttl` of `null` gives no expiration time. */
export type CacheableMemoryGetOrSetOptions = Omit<
	GetOrSetFunctionOptions,
	"ttl"
> & {
	ttl?: number | string | null;
};

/** The payload of the `warn` event for a default ttl that is not valid. */
export type CacheableMemoryWarning = {
	message: string;
	ttl: unknown;
};

/**
 * The payload passed to the `BEFORE_SET` and `AFTER_SET` hooks. Inside a `BEFORE_SET` handler
 * you can reassign `key`, `value`, or `ttl` to change what gets stored. The object has no `ttl`
 * property when the caller omitted the ttl. A handler that sets `ttl` to `undefined` gives the
 * value no expiration time.
 */
export type CacheableMemoryHookItem<T = unknown> = {
	key: string;
	value: T;
	ttl?: CacheableMemoryTtl;
};

/** The payload passed to the `AFTER_GET` hook. `result` is `undefined` on a cache miss. */
export type CacheableMemoryAfterGetItem<T = unknown> = {
	key: string;
	result: T | undefined;
};

/**
 * The payload passed to the `AFTER_GET_MANY` hook. Entries are `undefined` for keys that were
 * missing or expired, mirroring what `getMany` collects.
 */
export type CacheableMemoryAfterGetManyItem<T = unknown> = {
	keys: string[];
	result: Array<T | undefined>;
};

export const defaultStoreHashSize = 1; // Default is 1. One Map store needs no hash for a key.
export const maximumMapSize = 16_777_216; // Maximum size of a Map is 16,777,216 (2^24) due to the way JavaScript handles memory allocation

/** Shows that the caller omitted the ttl. This is different from an explicit `undefined`. */
const omittedTtl = Symbol("omittedTtl");

/** Shows that a write must delete the key. */
const deleteKey = Symbol("deleteKey");

export class CacheableMemory extends Hookified {
	private readonly _lru = new LruList();
	private _storeHashSize = defaultStoreHashSize;
	private _storeHashAlgorithm:
		| HashAlgorithm
		| ((key: string, storeHashSize: number) => number) = HashAlgorithm.DJB2; // Default is djb2Hash
	private _store: Array<Map<string, CacheableStoreItem>>;
	private _ttl: number | string | undefined; // Turned off by default
	private _maxTtl: number | string | undefined; // Turned off by default
	private _useClone = true; // Turned on by default
	private _lruSize = 0; // Turned off by default
	private _checkInterval = 0; // Turned off by default
	private _interval: number | NodeJS.Timeout = 0; // Turned off by default
	private readonly _stats = new Stats({ enabled: false }); // Turned off by default

	/**
	 * @constructor
	 * @param {CacheableMemoryOptions} [options] - The options for the CacheableMemory
	 */
	constructor(options?: CacheableMemoryOptions) {
		super({ throwOnEmptyListeners: false });

		if (options?.ttl !== undefined) {
			const warning = this.setTtl(options.ttl);
			if (warning) {
				// The caller can add a listener only after the constructor returns.
				queueMicrotask(() => this.emit("warn", warning));
			}
		}

		if (options?.maxTtl !== undefined) {
			this.setMaxTtl(options.maxTtl);
		}

		if (options?.useClone !== undefined) {
			this._useClone = options.useClone;
		}

		if (options?.stats) {
			this._stats.enabled = options.stats;
		}

		if (options?.storeHashSize && options.storeHashSize > 0) {
			this._storeHashSize = options.storeHashSize;
		}

		if (options?.lruSize) {
			if (options.lruSize > maximumMapSize) {
				this.emit(
					"error",
					new Error(
						`LRU size cannot be larger than ${maximumMapSize} due to Map limitations.`,
					),
				);
			} else {
				this._lruSize = options.lruSize;
			}
		}

		if (options?.checkInterval) {
			this._checkInterval = options.checkInterval;
		}

		if (options?.storeHashAlgorithm) {
			this._storeHashAlgorithm = options.storeHashAlgorithm;
		}

		this._store = this.createStore();

		this.startIntervalCheck();
	}

	/**
	 * Gets the time-to-live
	 * @returns {number|string|undefined} - The time-to-live in miliseconds or a human-readable format. If undefined, it will not have a time-to-live.
	 */
	public get ttl(): number | string | undefined {
		return this._ttl;
	}

	/**
	 * Sets the time-to-live
	 * @param {number|string|null|undefined} value - The time-to-live in miliseconds or a human-readable format (example '1s' = 1 second, '1h' = 1 hour).
	 * `undefined`, `null`, or `Infinity` clears the default. Zero, a negative number, or `NaN` does not change the default, and the cache emits `warn`.
	 */
	public set ttl(value: number | string | null | undefined) {
		const warning = this.setTtl(value);
		if (warning) {
			this.emit("warn", warning);
		}
	}

	/**
	 * Gets the maximum time-to-live. When set, any TTL that exceeds this value is capped to maxTtl.
	 * Entries with no TTL will also be capped to maxTtl. Default is `undefined` (no maximum).
	 * @returns {number|string|undefined} - The maximum TTL in milliseconds, human-readable format, or undefined.
	 */
	public get maxTtl(): number | string | undefined {
		return this._maxTtl;
	}

	/**
	 * Sets the maximum time-to-live. When set, any TTL that exceeds this value is capped to maxTtl.
	 * Entries with no TTL will also be capped to maxTtl.
	 * @param {number|string|undefined} value - The maximum TTL in milliseconds or human-readable format (e.g. '1s', '1h'). If undefined, no maximum is enforced.
	 */
	public set maxTtl(value: number | string | undefined) {
		this.setMaxTtl(value);
	}

	/**
	 * Gets whether to use clone
	 * @returns {boolean} - If true, it will clone the value before returning it. If false, it will return the value directly. Default is true.
	 */
	public get useClone(): boolean {
		return this._useClone;
	}

	/**
	 * Sets whether to use clone
	 * @param {boolean} value - If true, it will clone the value before returning it. If false, it will return the value directly. Default is true.
	 */
	public set useClone(value: boolean) {
		this._useClone = value;
	}

	/**
	 * Gets the size of the LRU cache
	 * @returns {number} - The size of the LRU cache. If set to 0, it will not use LRU cache. Default is 0. If you are using LRU then the limit is based on Map() size 17mm.
	 */
	public get lruSize(): number {
		return this._lruSize;
	}

	/**
	 * Sets the size of the LRU cache
	 * @param {number} value - The size of the LRU cache. If set to 0, it will not use LRU cache. Default is 0. If you are using LRU then the limit is based on Map() size 17mm.
	 */
	public set lruSize(value: number) {
		if (value > maximumMapSize) {
			this.emit(
				"error",
				new Error(
					`LRU size cannot be larger than ${maximumMapSize} due to Map limitations.`,
				),
			);
			return;
		}

		this._lruSize = value;

		if (this._lruSize === 0) {
			this._lru.clear(); // The items stay in the cache. The cache does not evict them.
			return;
		}

		this.lruResize();
	}

	/**
	 * Gets the check interval
	 * @returns {number} - The interval to check for expired items. If set to 0, it will not check for expired items. Default is 0.
	 */
	public get checkInterval(): number {
		return this._checkInterval;
	}

	/**
	 * Sets the check interval
	 * @param {number} value - The interval to check for expired items. If set to 0, it will not check for expired items. Default is 0.
	 */
	public set checkInterval(value: number) {
		this._checkInterval = value;
	}

	/**
	 * Gets the size of the cache
	 * @returns {number} - The size of the cache
	 */
	public get size(): number {
		let size = 0;
		for (const store of this._store) {
			size += store.size;
		}

		return size;
	}

	/**
	 * Gets the statistics of the cache. Statistics track aggregate counters such as `hits`, `misses`,
	 * `gets`, `sets`, `deletes`, `clears`, `count`, `ksize`, and `vsize`. They are disabled by default;
	 * enable them via the `stats` option or by setting `cache.stats.enabled = true`.
	 * @returns {Stats} - The statistics for this CacheableMemory instance
	 */
	public get stats(): Stats {
		return this._stats;
	}

	/**
	 * Gets the number of hash stores
	 * @returns {number} - The number of hash stores
	 */
	public get storeHashSize(): number {
		return this._storeHashSize;
	}

	/**
	 * Sets the number of hash stores. This will recreate the store and all data will be cleared.
	 * A value that is not more than 0 has no effect.
	 * @param {number} value - The number of hash stores
	 */
	public set storeHashSize(value: number) {
		if (value === this._storeHashSize || !(value > 0)) {
			return; // No need to recreate the store if the size is the same or not valid
		}

		this._storeHashSize = value;
		this.resetStore();
	}

	/**
	 * Gets the store hash algorithm
	 * @returns {HashAlgorithm | StoreHashAlgorithmFunction} - The store hash algorithm
	 */
	public get storeHashAlgorithm(): HashAlgorithm | StoreHashAlgorithmFunction {
		return this._storeHashAlgorithm;
	}

	/**
	 * Sets the store hash algorithm. This will recreate the store and all data will be cleared
	 * @param {HashAlgorithm | HashAlgorithmFunction} value - The store hash algorithm
	 */
	public set storeHashAlgorithm(value:
		| HashAlgorithm
		| StoreHashAlgorithmFunction) {
		if (value === this._storeHashAlgorithm) {
			return; // The keys stay in the same stores, so the data stays
		}

		this._storeHashAlgorithm = value;
		this.resetStore();
	}

	/**
	 * Gets the keys
	 * @returns {IterableIterator<string>} - The keys
	 */
	public get keys(): IterableIterator<string> {
		const keys: string[] = [];
		for (const store of this._store) {
			for (const [key, item] of store) {
				if (this.hasExpired(item)) {
					this.recordExpiration(item);
					store.delete(key);
					this._lru.remove(item);
					continue;
				}

				keys.push(key);
			}
		}

		return keys.values();
	}

	/**
	 * Gets the items
	 * @returns {IterableIterator<CacheableStoreItem>} - The items
	 */
	public get items(): IterableIterator<CacheableStoreItem> {
		const items: CacheableStoreItem[] = [];
		for (const store of this._store) {
			for (const item of store.values()) {
				if (this.hasExpired(item)) {
					this.recordExpiration(item);
					store.delete(item.key);
					this._lru.remove(item);
					continue;
				}

				items.push(item);
			}
		}

		return items.values();
	}

	/**
	 * Gets the store. A write to a `Map` of the store does not change the LRU list or the stats.
	 * @returns {Array<Map<string, CacheableStoreItem>>} - The store
	 */
	public get store(): Array<Map<string, CacheableStoreItem>> {
		return this._store;
	}

	/**
	 * Gets the value of the key
	 * @param {string} key - The key to get the value
	 * @returns {T | undefined} - The value of the key
	 */
	public get<T>(key: string): T | undefined {
		const hooked = this.hasHooks();
		if (hooked) {
			this.hookSync(CacheableMemoryHooks.BEFORE_GET, key);
		}

		const item = this.lookup(key);
		if (item === undefined) {
			this.recordRead(false);
			if (hooked) {
				this.hookSync(CacheableMemoryHooks.AFTER_GET, {
					key,
					result: undefined,
				});
			}

			return undefined;
		}

		const result: T = this._useClone ? this.clone(item.value) : item.value;

		this.recordRead(true);
		if (hooked) {
			this.hookSync(CacheableMemoryHooks.AFTER_GET, { key, result });
		}

		return result;
	}

	/**
	 * Gets the values of the keys
	 * @param {string[]} keys - The keys to get the values
	 * @returns {T[]} - The values of the keys
	 */
	public getMany<T>(keys: string[]): T[] {
		this.hookSync(CacheableMemoryHooks.BEFORE_GET_MANY, keys);
		const result: T[] = [];
		for (const key of keys) {
			result.push(this.get(key) as T);
		}

		this.hookSync(CacheableMemoryHooks.AFTER_GET_MANY, { keys, result });
		return result;
	}

	/**
	 * Gets the raw value of the key
	 * @param {string} key - The key to get the value
	 * @returns {CacheableStoreItem | undefined} - The raw value of the key
	 */
	public getRaw(key: string): CacheableStoreItem | undefined {
		const item = this.lookup(key);
		this.recordRead(item !== undefined);
		return item;
	}

	/**
	 * Gets the raw values of the keys
	 * @param {string[]} keys - The keys to get the values
	 * @returns {CacheableStoreItem[]} - The raw values of the keys
	 */
	public getManyRaw(keys: string[]): Array<CacheableStoreItem | undefined> {
		const result: (CacheableStoreItem | undefined)[] = [];
		for (const key of keys) {
			result.push(this.getRaw(key));
		}

		return result;
	}

	/**
	 * Sets the value of the key
	 * @param {string} key - The key to set the value
	 * @param {any} value - The value to set
	 * @param {number|string|SetOptions|null} [ttl] - Time to Live - If you set a number it is miliseconds, if you set a string it is a human-readable.
	 * If you want to set expire directly you can do that by setting the expire property in the SetOptions.
	 * If you omit it, the value gets the default time-to-live. If you set `undefined`, `null`, or `Infinity`, the value has no expiration time.
	 * If you set zero or a negative number, the cache deletes the key.
	 * @throws {TypeError} If the ttl is `NaN`. The cache does not change the key.
	 * @returns {void}
	 */
	public set(
		key: string,
		// biome-ignore lint/suspicious/noExplicitAny: type format
		value: any,
		// The length of a rest parameter shows if the caller omitted the ttl.
		...rest: [ttl?: CacheableMemoryTtl]
	): void {
		if (this.hasHooks()) {
			const hookItem: CacheableMemoryHookItem = { key, value };
			if (rest.length > 0) {
				hookItem.ttl = rest[0];
			}

			this.hookSync(CacheableMemoryHooks.BEFORE_SET, hookItem);
			this.write(
				hookItem.key,
				hookItem.value,
				"ttl" in hookItem ? hookItem.ttl : omittedTtl,
			);
			this.hookSync(CacheableMemoryHooks.AFTER_SET, hookItem);
			return;
		}

		this.write(key, value, rest.length > 0 ? rest[0] : omittedTtl);
	}

	/**
	 * Sets the values of the keys
	 * @param {Array<CacheableItem | CacheableMemoryHookItem>} items - The items to set. The `ttl` of an item
	 * has the same rules as in `set()`. An item with no `ttl` property gets the default ttl. If a key is in
	 * more than one item, the last item wins.
	 * @throws {TypeError} If the ttl of an item is `NaN`. The cache does not change any key. If a `BEFORE_SET`
	 * handler sets the ttl to `NaN`, the cache does not change the key of that item, but it keeps the items
	 * before it.
	 * @returns {void}
	 */
	public setMany(items: Array<CacheableItem | CacheableMemoryHookItem>): void {
		this.hookSync(CacheableMemoryHooks.BEFORE_SET_MANY, items);
		for (const item of items) {
			// Find an incorrect ttl before the first write.
			if (item.ttl !== undefined) {
				this.getExpires(item.ttl);
			}
		}

		for (const item of items) {
			if ("ttl" in item) {
				this.set(item.key, item.value, item.ttl);
			} else {
				this.set(item.key, item.value);
			}
		}

		this.hookSync(CacheableMemoryHooks.AFTER_SET_MANY, items);
	}

	/**
	 * Checks if the key exists
	 * @param {string} key - The key to check
	 * @returns {boolean} - If true, the key exists. If false, the key does not exist.
	 */
	public has(key: string): boolean {
		if (this.hasHooks()) {
			// The get hooks must see this read.
			return this.get(key) !== undefined;
		}

		// No hook is registered. Thus the cache does not need a clone of the value.
		const item = this.lookup(key);
		this.recordRead(item !== undefined);
		return item !== undefined && item.value !== undefined;
	}

	/**
	 * @function hasMany
	 * @param {string[]} keys - The keys to check
	 * @returns {boolean[]} - If true, the key exists. If false, the key does not exist.
	 */
	public hasMany(keys: string[]): boolean[] {
		const result: boolean[] = [];
		for (const key of keys) {
			result.push(this.has(key));
		}

		return result;
	}

	/**
	 * Take will get the key and delete the entry from cache
	 * @param {string} key - The key to take
	 * @returns {T | undefined} - The value of the key
	 */
	public take<T>(key: string): T | undefined {
		const item = this.get(key);
		if (item === undefined) {
			return undefined;
		}

		this.delete(key);
		return item as T;
	}

	/**
	 * TakeMany will get the keys and delete the entries from cache
	 * @param {string[]} keys - The keys to take
	 * @returns {T[]} - The values of the keys
	 */
	public takeMany<T>(keys: string[]): T[] {
		// biome-ignore lint/suspicious/noExplicitAny: type format
		const result: any[] = [];
		for (const key of keys) {
			result.push(this.take(key) as T);
		}

		return result as T[];
	}

	/**
	 * Delete the key
	 * @param {string} key - The key to delete
	 * @returns {void}
	 */
	public delete(key: string): void {
		const hooked = this.hasHooks();
		if (hooked) {
			this.hookSync(CacheableMemoryHooks.BEFORE_DELETE, key);
		}

		const store = this.getStore(key);
		if (this._lruSize > 0 || this._stats.enabled) {
			const item = store.get(key);
			if (item !== undefined) {
				this._lru.remove(item);
				if (this._stats.enabled) {
					this._stats.decreaseKSize(key);
					this._stats.decreaseVSize(item.value);
					this._stats.decreaseCount();
					this._stats.incrementDeletes();
				}
			}
		}

		store.delete(key);
		if (hooked) {
			this.hookSync(CacheableMemoryHooks.AFTER_DELETE, key);
		}
	}

	/**
	 * Delete the keys
	 * @param {string[]} keys - The keys to delete
	 * @returns {void}
	 */
	public deleteMany(keys: string[]): void {
		this.hookSync(CacheableMemoryHooks.BEFORE_DELETE_MANY, keys);
		for (const key of keys) {
			this.delete(key);
		}

		this.hookSync(CacheableMemoryHooks.AFTER_DELETE_MANY, keys);
	}

	/**
	 * Clear the cache
	 * @returns {void}
	 */
	public clear(): void {
		this.hookSync(CacheableMemoryHooks.BEFORE_CLEAR);
		this.resetStore();
		if (this._stats.enabled) {
			this._stats.incrementClears();
		}

		this.hookSync(CacheableMemoryHooks.AFTER_CLEAR);
	}

	/**
	 * Get the store based on the key (internal use). A write to this `Map` does not change the LRU list
	 * or the stats.
	 * @param {string} key - The key to get the store
	 * @returns {CacheableHashStore} - The store
	 */
	public getStore(key: string): Map<string, CacheableStoreItem> {
		const hash = this.getKeyStoreHash(key);
		this._store[hash] ||= new Map<string, CacheableStoreItem>();

		return this._store[hash];
	}

	/**
	 * Hash the key for which store to go to (internal use)
	 * @param {string} key - The key to hash
	 * Available algorithms are: SHA256, SHA1, MD5, and djb2Hash.
	 * @returns {number} - The hashed key as a number
	 */
	public getKeyStoreHash(key: string): number {
		if (this._store.length === 1) {
			return 0; // If we only have one store, we always return 0
		}

		// If we have a function, we call it with the store hash size
		if (typeof this._storeHashAlgorithm === "function") {
			return this._storeHashAlgorithm(key, this._storeHashSize);
		}

		// The default algorithm. This loop is much faster than a call to the hash library.
		if (this._storeHashAlgorithm === HashAlgorithm.DJB2) {
			let hash = 5381;
			for (let index = 0; index < key.length; index++) {
				hash = (Math.imul(hash, 33) + key.charCodeAt(index)) | 0;
			}

			return (hash >>> 0) % this._store.length;
		}

		const storeHashSize = this._storeHashSize - 1;

		const hash = hashToNumberSync(key, {
			min: 0,
			max: storeHashSize,
			algorithm: this._storeHashAlgorithm,
		});
		return hash;
	}

	/**
	 * Clone the value. This is for internal use
	 * @param {any} value - The value to clone
	 * @returns {any} - The cloned value
	 */
	// biome-ignore lint/suspicious/noExplicitAny: type format
	public clone(value: any): any {
		if (this.isPrimitive(value)) {
			return value;
		}

		return structuredClone(value);
	}

	/**
	 * Make the key the most recently used key of the LRU cache. If the LRU cache does not have the key,
	 * this function adds the key. A key that is not in the cache has no effect. This is for internal use
	 * @param {string} key - The key to add to the front
	 * @returns {void}
	 */
	public lruAddToFront(key: string): void {
		if (this._lruSize <= 0) {
			return;
		}

		const store = this.getStore(key);
		const existing = store.get(key);
		if (existing === undefined) {
			return;
		}

		this._lru.remove(existing);
		const item = new LruItem(existing.key, existing.value, existing.expires);
		this._lru.add(item);
		store.set(key, item);
		this.lruResize();
	}

	/**
	 * Move to the front of the LRU cache. This is for internal use
	 * @param {string} key - The key to move to the front
	 * @returns {void}
	 */
	public lruMoveToFront(key: string): void {
		const item = this.getStore(key).get(key);
		if (item !== undefined) {
			this._lru.touch(item);
		}
	}

	/**
	 * Remove a key from the LRU cache. The key stays in the cache, and the cache does not evict it.
	 * This is for internal use
	 * @param {string} key - The key to remove
	 * @returns {void}
	 */
	public lruRemove(key: string): void {
		const item = this.getStore(key).get(key);
		if (item !== undefined) {
			this._lru.remove(item);
		}
	}

	/**
	 * Resize the LRU cache. This is for internal use.
	 * @returns {void}
	 */
	public lruResize(): void {
		while (this._lru.size > Math.max(this._lruSize, 0)) {
			this.evictOldest();
		}
	}

	/**
	 * Makes the Map stores.
	 * @returns {Array<Map<string, CacheableStoreItem>>} - The empty stores
	 */
	private createStore(): Array<Map<string, CacheableStoreItem>> {
		return Array.from(
			{ length: this._storeHashSize },
			() => new Map<string, CacheableStoreItem>(),
		);
	}

	/**
	 * Removes all data. The stores, the LRU list, and the size stats must always agree.
	 * This function does not call the clear hooks and does not count a clear.
	 * @returns {void}
	 */
	private resetStore(): void {
		this._store = this.createStore();
		// Remove the links between the items. A caller can keep an item from `getRaw()` or `items`.
		// Without this step, that item keeps all the other items in memory.
		this._lru.clear();
		if (this._stats.enabled) {
			this._stats.resetStoreValues();
		}
	}

	/**
	 * Check for expiration. This is for internal use
	 * @returns {void}
	 */
	public checkExpiration() {
		for (const store of this._store) {
			for (const item of store.values()) {
				if (item.expires && Date.now() > item.expires) {
					this.recordExpiration(item);
					store.delete(item.key);
					this._lru.remove(item);
				}
			}
		}
	}

	/**
	 * Start the interval check. This is for internal use
	 * @returns {void}
	 */
	public startIntervalCheck() {
		if (this._checkInterval > 0) {
			/* v8 ignore next -- @preserve */
			if (this._interval) {
				// Be overly cautious and clear the interval as we've unref'd it and we don't want to leak it
				/* v8 ignore next -- @preserve */
				clearInterval(this._interval);
			}

			this._interval = setInterval(() => {
				this.checkExpiration();
			}, this._checkInterval).unref();
		}
	}

	/**
	 * Stop the interval check. This is for internal use
	 * @returns {void}
	 */
	public stopIntervalCheck() {
		/* v8 ignore next -- @preserve */
		if (this._interval) {
			clearInterval(this._interval);
		}

		this._interval = 0;
		this._checkInterval = 0;
	}

	/**
	 * Wrap the function for caching
	 * @param {Function} function_ - The function to wrap
	 * @param {Object} [options] - The options to wrap. If you omit `ttl`, each write uses the default ttl of that time.
	 * @returns {Function} - The wrapped function
	 */
	// biome-ignore lint/suspicious/noExplicitAny: type format
	public wrap<T, Arguments extends any[]>(
		function_: (...arguments_: Arguments) => T,
		options?: CacheableMemoryWrapOptions,
	): (...arguments_: Arguments) => T {
		const hasTtl = Boolean(options && "ttl" in options);
		const wrapOptions = {
			ttl: hasTtl ? (options?.ttl ?? undefined) : this._ttl,
			keyPrefix: options?.keyPrefix,
			createKey: options?.createKey,
			cache: hasTtl ? (this as CacheSyncInstance) : this.withDefaultTtl(),
		};

		return wrapSync<T>(function_, wrapOptions);
	}

	/**
	 * Gets the value of the key, or computes and stores it on a cache miss. This is the synchronous
	 * cache-aside helper: if the key is present its value is returned, otherwise `function_` is
	 * invoked, its result is stored, and that result is returned.
	 *
	 * The value is stored using `options.ttl`. If you omit it, the value gets the instance default
	 * `ttl`. The rules for `options.ttl` are the same as in `set()`. Because the
	 * cache is synchronous there is no request coalescing — concurrent callers cannot stampede the
	 * setter the way they can with an async cache.
	 * @param {GetOrSetSyncKey} key - The key to get or set. Can also be a function that returns the key.
	 * @param {() => T} function_ - The function that computes the value on a cache miss.
	 * @param {CacheableMemoryGetOrSetOptions} [options] - Options such as `ttl`, `cacheErrors`, and `throwErrors`.
	 * @returns {T | undefined} - The cached or freshly computed value
	 */
	public getOrSet<T>(
		key: GetOrSetSyncKey,
		function_: () => T,
		options?: CacheableMemoryGetOrSetOptions,
	): T | undefined {
		const hasTtl = Boolean(options && "ttl" in options);
		const getOrSetOptions: GetOrSetSyncOptions = {
			cache: hasTtl ? (this as CacheSyncInstance) : this.withDefaultTtl(),
			ttl: hasTtl ? (options?.ttl ?? undefined) : this._ttl,
			cacheErrors: options?.cacheErrors,
			throwErrors: options?.throwErrors,
		};

		return getOrSetSync<T>(key, function_, getOrSetOptions);
	}

	/**
	 * Makes a view of this cache for `wrapSync()` and `getOrSetSync()`. Those functions always give a ttl
	 * to `set()`. The view omits it, thus each write uses the default ttl of that time.
	 * @returns {CacheSyncInstance} - The view
	 */
	private withDefaultTtl(): CacheSyncInstance {
		return {
			get: (key) => this.get(key),
			has: this.has.bind(this),
			set: (key, value) => this.set(key, value),
			on: this.on.bind(this),
			emit: (event, ...arguments_) => this.emit(event, ...arguments_),
		};
	}

	/**
	 * Tells if a hook call can have an effect. A hook call has no effect when no handler is
	 * registered and no hook is deprecated. The cache then does not make the hook call.
	 * @returns {boolean} - `true` if the cache must make the hook calls
	 */
	private hasHooks(): boolean {
		return this.hooks.size > 0 || this.deprecatedHooks.size > 0;
	}

	/**
	 * Finds the item of a key for a read. This function removes an expired item.
	 * A read makes the item the most recently used item of the LRU cache.
	 * @param {string} key - The key to find
	 * @returns {CacheableStoreItem | undefined} - The item, or undefined if it is missing or expired
	 */
	private lookup(key: string): CacheableStoreItem | undefined {
		const store = this.getStore(key);
		const item = store.get(key);
		if (item === undefined) {
			return undefined;
		}

		if (item.expires && Date.now() > item.expires) {
			this.recordExpiration(item);
			store.delete(key);
			this._lru.remove(item);
			return undefined;
		}

		if (this._lruSize > 0) {
			this._lru.touch(item);
		}

		return item;
	}

	/**
	 * Writes a value to the store. This function does not call the set hooks.
	 * @param {string} key - The key to set the value
	 * @param {any} value - The value to set
	 * @param {CacheableMemoryTtl | symbol} ttl - The time-to-live of the value, or `omittedTtl`
	 * @returns {void}
	 */
	private write(
		key: string,
		// biome-ignore lint/suspicious/noExplicitAny: type format
		value: any,
		ttl: CacheableMemoryTtl | typeof omittedTtl,
	): void {
		const expires = this.getExpires(ttl);
		if (expires === deleteKey) {
			this.delete(key);
			return;
		}

		const store = this.getStore(key);
		const useLru = this._lruSize > 0;
		const existing = useLru || this._stats.enabled ? store.get(key) : undefined;

		let item: CacheableStoreItem;
		if (useLru) {
			const lruItem = new LruItem(key, value, expires);
			if (existing !== undefined) {
				this._lru.remove(existing);
			}

			this._lru.add(lruItem);
			if (this._lru.size > this._lruSize) {
				this.evictOldest();
			}

			item = lruItem;
		} else {
			item = { key, value, expires };
		}

		if (this._stats.enabled) {
			if (existing) {
				// Overwrite: the key is already counted, so only swap the value size
				this._stats.decreaseVSize(existing.value);
			} else {
				this._stats.incrementKSize(key);
				this._stats.incrementCount();
			}

			this._stats.incrementVSize(value);
			this._stats.incrementSets();
		}

		store.set(key, item);
	}

	/**
	 * Deletes the least recently used item. The LRU list must have an item.
	 * @returns {void}
	 */
	private evictOldest(): void {
		const oldest = this._lru.oldest as LruItem;
		// Remove the item from the list first. Then the list always becomes shorter.
		this._lru.remove(oldest);
		if (this.hasHooks() || this._stats.enabled) {
			this.delete(oldest.key);
			return;
		}

		// No hook and no stats need this delete. Thus the cache does not find the item again.
		this.getStore(oldest.key).delete(oldest.key);
	}

	/**
	 * Records a single read against the statistics counters. Each read increments `gets` and either
	 * `hits` or `misses`. No-op when statistics are disabled. This is for internal use.
	 * @param {boolean} hit - Whether the read found a (non-expired) value
	 * @returns {void}
	 */
	private recordRead(hit: boolean): void {
		if (!this._stats.enabled) {
			return;
		}

		if (hit) {
			this._stats.incrementHits();
		} else {
			this._stats.incrementMisses();
		}

		this._stats.incrementGets();
	}

	/**
	 * Decrements the size statistics (`count`, `ksize`, and `vsize`) for an entry that is being removed
	 * because it expired. Expirations are not counted as `deletes` since they are not user-initiated.
	 * No-op when statistics are disabled. This is for internal use.
	 * @param {CacheableStoreItem} item - The expired item being removed from the store
	 * @returns {void}
	 */
	private recordExpiration(item: CacheableStoreItem): void {
		if (!this._stats.enabled) {
			return;
		}

		this._stats.decreaseKSize(item.key);
		this._stats.decreaseVSize(item.value);
		this._stats.decreaseCount();
	}

	// biome-ignore lint/suspicious/noExplicitAny: type format
	private isPrimitive(value: any): boolean {
		const result = false;

		/* v8 ignore next -- @preserve */
		if (value === null || value === undefined) {
			return true;
		}

		if (
			typeof value === "string" ||
			typeof value === "number" ||
			typeof value === "boolean"
		) {
			return true;
		}

		return result;
	}

	/**
	 * Calculates the expiration time of a new item. The `maxTtl` option is the upper limit of the result.
	 * @param {CacheableMemoryTtl | symbol} ttl - The ttl of the item, or `omittedTtl` for the default ttl
	 * @returns {number|undefined|symbol} - The expiration time, `undefined` if the item does not expire, or
	 * `deleteKey` if the ttl is zero or negative
	 * @throws {TypeError} If the ttl is `NaN`
	 */
	private getExpires(
		ttl: CacheableMemoryTtl | typeof omittedTtl,
	): number | undefined | typeof deleteKey {
		let relativeTtl: number | string | null | undefined;
		let expires: number | undefined;
		if (ttl === omittedTtl) {
			relativeTtl = this._ttl;
		} else if (typeof ttl === "object" && ttl !== null) {
			if (ttl.ttl !== undefined && ttl.ttl !== null) {
				relativeTtl = ttl.ttl;
			} else if (ttl.expire) {
				expires =
					typeof ttl.expire === "number" ? ttl.expire : ttl.expire.getTime();
			} else if (!("ttl" in ttl) && !("expire" in ttl)) {
				relativeTtl = this._ttl;
			}
		} else {
			relativeTtl = ttl;
		}

		const milliseconds =
			relativeTtl === undefined || relativeTtl === null
				? Number.POSITIVE_INFINITY
				: timeToMilliseconds(relativeTtl);
		if (Number.isNaN(milliseconds)) {
			throw new TypeError("The ttl must not be NaN.");
		}

		if (milliseconds <= 0) {
			return deleteKey;
		}

		const hasTtl = milliseconds !== Number.POSITIVE_INFINITY;
		if (!hasTtl && this._maxTtl === undefined) {
			return expires;
		}

		// One clock read for each item. A clock read is slow.
		const now = Date.now();
		if (hasTtl) {
			expires = now + milliseconds;
		}

		if (this._maxTtl !== undefined) {
			const maxExpires = now + timeToMilliseconds(this._maxTtl);
			if (expires === undefined || expires > maxExpires) {
				expires = maxExpires;
			}
		}

		return expires;
	}

	/**
	 * Sets the default ttl. A default ttl that is not valid does not change the current default.
	 * @param {number|string|null|undefined} ttl - The default ttl
	 * @returns {CacheableMemoryWarning|undefined} - The warning to emit, if the ttl is not valid
	 */
	private setTtl(
		ttl: number | string | null | undefined,
	): CacheableMemoryWarning | undefined {
		if (ttl === undefined || ttl === null) {
			this._ttl = undefined;
			return undefined;
		}

		if (isInvalidDefaultTtl(ttl)) {
			return {
				message: `The default ttl must be more than zero. The cache ignored the value: ${ttl}`,
				ttl,
			};
		}

		this._ttl = Number(ttl) === Number.POSITIVE_INFINITY ? undefined : ttl;
		return undefined;
	}

	private setMaxTtl(maxTtl: number | string | undefined): void {
		if (typeof maxTtl === "string" || maxTtl === undefined) {
			this._maxTtl = maxTtl;
		} else if (maxTtl > 0) {
			this._maxTtl = maxTtl;
		} else {
			this._maxTtl = undefined;
		}
	}

	private hasExpired(item: CacheableStoreItem): boolean {
		if (item.expires && Date.now() > item.expires) {
			return true;
		}

		return false;
	}
}

export {
	type CacheableItem,
	type CacheableStoreItem,
	type GetOrSetFunctionOptions,
	type GetOrSetSyncKey,
	type GetOrSetSyncOptions,
	getOrSetSync,
	HashAlgorithm,
	hash,
	hashToNumber,
	Stats,
	type StatsOptions,
	type StatsSnapshot,
} from "@cacheable/utils";
export {
	createKeyv,
	KeyvCacheableMemory,
	type KeyvCacheableMemoryOptions,
} from "./keyv-memory.js";
