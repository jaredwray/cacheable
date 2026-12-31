import { createKeyv } from "@cacheable/memory";
import {
	Stats as CacheableStats,
	type CacheInstance,
	CacheTags,
	type GetOrSetKey,
	type GetOrSetOptions,
	getAdapterDefaultTtl,
	getOrSet,
	HashAlgorithm,
	hash,
	hashSync,
	isKeyvInstance,
	wrap,
} from "@cacheable/utils";
import { type HookFn, Hookified, type IHook } from "hookified";
import { Keyv, type KeyvEntry } from "keyv";
import { CacheableEvents, CacheableHooks } from "./enums.js";
import { CacheableSync, CacheableSyncEvents } from "./sync.js";
import {
	isInvalidDefaultTtl,
	isPerStoreTtl,
	omittedTtl,
	resolveTtl,
	selectStoreTtl,
	type TtlInput,
	toKeyvTtl,
	toPublicTtl,
	withPerStoreTtl,
} from "./ttl.js";
import type {
	CacheableAfterGetItem,
	CacheableAfterGetManyItem,
	CacheableHookItem,
	CacheableOptions,
	CacheableSecondarySetsPrimaryItem,
	CacheableSetItem,
	CacheableStore,
	CacheableTtl,
	CacheableWarning,
	GetOptions,
	GetOrSetFunctionOptions,
	PerStoreTtl,
	SetOptions,
	StoredDataRaw,
	WrapFunctionOptions,
} from "./types.js";

/**
 * Maps each {@link CacheableHooks} name to the payload its handler receives, so `onHook` can be
 * strongly typed. Within `BEFORE_SET` you can reassign `item.ttl` (including to a per-store
 * `{ primary, secondary }` object); `BEFORE_SECONDARY_SETS_PRIMARY` only writes the primary store,
 * so its `ttl` is a single value.
 */
export type CacheableHookHandlerMap = {
	[CacheableHooks.BEFORE_SET]: (
		item: CacheableHookItem,
	) => void | Promise<void>;
	[CacheableHooks.AFTER_SET]: (item: CacheableHookItem) => void | Promise<void>;
	[CacheableHooks.BEFORE_SET_MANY]: (
		items: CacheableSetItem[],
	) => void | Promise<void>;
	[CacheableHooks.AFTER_SET_MANY]: (
		items: CacheableSetItem[],
	) => void | Promise<void>;
	[CacheableHooks.BEFORE_GET]: (key: string) => void | Promise<void>;
	[CacheableHooks.AFTER_GET]: (
		item: CacheableAfterGetItem,
	) => void | Promise<void>;
	[CacheableHooks.BEFORE_GET_MANY]: (keys: string[]) => void | Promise<void>;
	[CacheableHooks.AFTER_GET_MANY]: (
		item: CacheableAfterGetManyItem,
	) => void | Promise<void>;
	[CacheableHooks.BEFORE_SECONDARY_SETS_PRIMARY]: (
		item: CacheableSecondarySetsPrimaryItem,
	) => void | Promise<void>;
};

/**
 * Reads the raw entry of a key from a store. Keyv 6 types the result as an entry or a string.
 * Keyv gives an entry for each value that it wrote.
 */
const getStoreRaw = async <T>(
	store: Keyv,
	key: string,
): Promise<StoredDataRaw<T>> =>
	(await store.getRaw<T>(key)) as StoredDataRaw<T>;

/**
 * Reads the raw entries of many keys from a store. See {@link getStoreRaw}.
 */
const getStoreManyRaw = async <T>(
	store: Keyv,
	keys: string[],
): Promise<Array<StoredDataRaw<T>>> =>
	(await store.getManyRaw<T>(keys)) as Array<StoredDataRaw<T>>;

type PrimaryBackfillPhase = "pending" | "hook" | "writing" | "done";

type PrimaryBackfillController = {
	key: string;
	cancelled: boolean;
	phase: PrimaryBackfillPhase;
	done: Promise<void>;
	resolveDone: () => void;
};

/** The ttl of each store in milliseconds. `Infinity` is no expiration time. */
type StoreTtls = { primary: number; secondary?: number };

type StoreWrite = StoreTtls & { item: CacheableSetItem };

export class Cacheable extends Hookified {
	private static _instance?: Cacheable;
	private readonly _forwardedStores = new WeakSet<Keyv>();
	private _primary: Keyv = createKeyv();
	private _secondary: Keyv | undefined;
	private _nonBlocking = false;
	private _ttl?: number | string;
	private _maxTtl?: number | string;
	private readonly _stats = new CacheableStats({ enabled: false });
	private _namespace?: string | (() => string);
	private _cacheId: string = Math.random().toString(36).slice(2);
	private _sync?: CacheableSync;
	private _tags: CacheTags = this.createCacheTags();
	private readonly _primaryBackfills = new Map<
		string,
		Set<PrimaryBackfillController>
	>();
	private readonly _primaryBackfillHolds = new Map<string, number>();
	/**
	 * Creates a new cacheable instance
	 * @param {CacheableOptions} [options] The options for the cacheable instance
	 */
	constructor(options?: CacheableOptions) {
		super({ throwOnEmptyListeners: false });

		if (options?.primary) {
			this.setPrimary(options.primary);
		} else {
			this.forwardErrors(this._primary);
		}

		if (options?.secondary) {
			this.setSecondary(options.secondary);
		}

		if (options?.nonBlocking) {
			this._nonBlocking = options.nonBlocking;
		}

		if (options?.stats) {
			this._stats.enabled = options.stats;
		}

		if (options?.ttl !== undefined) {
			const warning = this.setTtl(options.ttl);
			if (warning) {
				// The caller can add a listener only after the constructor returns.
				queueMicrotask(() => this.emit(CacheableEvents.WARN, warning));
			}
		}

		if (options?.maxTtl !== undefined) {
			this.setMaxTtl(options.maxTtl);
		}

		if (options?.cacheId) {
			this._cacheId = options.cacheId;
		}

		if (options?.namespace) {
			this._namespace = options.namespace;
			this._primary.namespace = this.getNameSpace();
			if (this._secondary) {
				this._secondary.namespace = this.getNameSpace();
			}
		}

		if (options?.tags) {
			this._tags.enabled = true;
		}

		if (options?.sync) {
			this._sync =
				options.sync instanceof CacheableSync
					? options.sync
					: new CacheableSync({
							...options.sync,
							namespace: options.namespace,
						});

			// Subscribe to sync events to update local cache
			this._sync.subscribe(this._primary, this._cacheId);
		}
	}

	/**
	 * Gets a shared static (singleton) instance of {@link Cacheable}. The first call creates the
	 * instance using the provided options; every later call returns that same instance. Passing
	 * `options` again after the instance already exists does NOT reconfigure it — the options are
	 * ignored and a {@link CacheableEvents.ERROR} event is emitted on the instance to surface the
	 * conflict (listen with `instance.on("error", ...)`). To reconfigure, replace it via
	 * {@link Cacheable.setStaticInstance} (clear with `undefined`, then call this again).
	 *
	 * Note: this package ships separate CommonJS and ESM builds, so an app that loads both formats
	 * gets one shared instance per build. For a single shared cache, use one module format or share
	 * an explicit instance via {@link Cacheable.setStaticInstance}.
	 * @param {CacheableOptions} [options] Options applied only when the instance is first created
	 * @returns {Cacheable} The shared static instance
	 * @example
	 * ```ts
	 * const cache = Cacheable.getStaticInstance({ ttl: "1h" });
	 * await cache.set("key", "value");
	 * ```
	 */
	public static getStaticInstance(options?: CacheableOptions): Cacheable {
		if (options && Cacheable._instance) {
			Cacheable._instance.emit(
				CacheableEvents.ERROR,
				new Error(
					"Cacheable static instance is already initialized; the options passed were ignored. To reconfigure, use Cacheable.setStaticInstance().",
				),
			);
			return Cacheable._instance;
		}
		Cacheable._instance ??= new Cacheable(options);
		return Cacheable._instance;
	}

	/**
	 * Sets or clears the shared static instance returned by {@link Cacheable.getStaticInstance}.
	 * Pass a {@link Cacheable} instance to make it the shared instance, or `undefined` to clear it
	 * so the next {@link Cacheable.getStaticInstance} call creates a fresh one. Clearing only drops
	 * the reference — it does not `disconnect()` or `clear()` the previous instance, so disconnect
	 * it first if it holds open connections.
	 * @param {Cacheable} [instance] The instance to share, or `undefined` to clear it
	 */
	public static setStaticInstance(instance?: Cacheable): void {
		Cacheable._instance = instance;
	}

	/**
	 * Registers a handler for a hook. Built-in {@link CacheableHooks} names get a strongly-typed
	 * payload (e.g. `BEFORE_SET` receives a {@link CacheableHookItem} whose `ttl` you can reassign);
	 * any other event name falls back to the loose Hookified signature.
	 * @param hook The hook to register the handler for
	 * @param handler The handler to call when the hook is triggered
	 */
	public onHook<K extends CacheableHooks>(
		hook: K,
		handler: CacheableHookHandlerMap[K],
	): IHook | undefined;
	public onHook(event: string, handler: HookFn): IHook | undefined;
	public onHook(event: string, handler: HookFn): IHook | undefined {
		return super.onHook(event, handler);
	}

	/**
	 * The namespace for the cacheable instance
	 * @returns {string | (() => string) | undefined} The namespace for the cacheable instance
	 */
	public get namespace(): string | (() => string) | undefined {
		return this._namespace;
	}

	/**
	 * Sets the namespace for the cacheable instance
	 * @param {string | (() => string) | undefined} namespace The namespace for the cacheable instance
	 * @returns {void}
	 */
	public set namespace(namespace: string | (() => string) | undefined) {
		this._namespace = namespace;
		this._primary.namespace = this.getNameSpace();
		if (this._secondary) {
			this._secondary.namespace = this.getNameSpace();
		}

		if (this._sync) {
			this._sync.namespace = namespace;
		}
	}

	/**
	 * The statistics for the cacheable instance
	 * @returns {CacheableStats} The statistics for the cacheable instance
	 */
	public get stats(): CacheableStats {
		return this._stats;
	}

	/**
	 * The primary store for the cacheable instance
	 * @returns {Keyv} The primary store for the cacheable instance
	 */
	public get primary(): Keyv {
		return this._primary;
	}

	/**
	 * Sets the primary store for the cacheable instance
	 * @param {Keyv} primary The primary store for the cacheable instance
	 */
	public set primary(primary: Keyv) {
		this._primary = this.createStore(primary);
		this._tags = this.createCacheTags();
	}

	/**
	 * The secondary store for the cacheable instance
	 * @returns {Keyv | undefined} The secondary store for the cacheable instance
	 */
	public get secondary(): Keyv | undefined {
		return this._secondary;
	}

	/**
	 * Sets the secondary store for the cacheable instance. If it is set to undefined then the secondary store is disabled.
	 * @param {Keyv | undefined} secondary The secondary store for the cacheable instance
	 * @returns {void}
	 */
	public set secondary(secondary: Keyv | undefined) {
		this._secondary = secondary ? this.createStore(secondary) : undefined;
		this._tags = this.createCacheTags();
	}

	/**
	 * Gets whether the secondary store is non-blocking mode. It is set to false by default.
	 * If it is set to true then the secondary store will not block the primary store.
	 *
	 * [Learn more about non-blocking mode](https://cacheable.org/docs/cacheable/#non-blocking-operations).
	 *
	 * @returns {boolean} Whether the cacheable instance is non-blocking
	 */
	public get nonBlocking(): boolean {
		return this._nonBlocking;
	}

	/**
	 * Sets whether the secondary store is non-blocking mode. It is set to false by default.
	 * If it is set to true then the secondary store will not block the primary store.
	 *
	 * [Learn more about non-blocking mode](https://cacheable.org/docs/cacheable/#non-blocking-operations).
	 *
	 * @param {boolean} nonBlocking Whether the cacheable instance is non-blocking
	 * @returns {void}
	 */
	public set nonBlocking(nonBlocking: boolean) {
		this._nonBlocking = nonBlocking;
	}

	/**
	 * The time-to-live for the cacheable instance and will be used as the default value.
	 * can be a number in milliseconds or a human-readable format such as `1s` for 1 second or `1h` for 1 hour
	 * or undefined if there is no time-to-live.
	 *
	 * [Learn more about time-to-live](https://cacheable.org/docs/cacheable/#shorthand-for-time-to-live-ttl).
	 *
	 * @returns {number | string | undefined} The time-to-live for the cacheable instance in milliseconds, human-readable format or undefined
	 * @example
	 * ```typescript
	 * const cacheable = new Cacheable({ ttl: '1h' });
	 * console.log(cacheable.ttl); // 1h
	 * ```
	 */
	public get ttl(): number | string | undefined {
		return this._ttl;
	}

	/**
	 * Sets the time-to-live for the cacheable instance and will be used as the default value.
	 * If you set a number it is miliseconds, if you set a string it is a human-readable
	 * format such as `1s` for 1 second or `1h` for 1 hour. `undefined`, `null`, or `Infinity`
	 * clears the default. Zero, a negative number, or `NaN` does not change the default, and the
	 * instance emits `warn`.
	 *
	 * [Learn more about time-to-live](https://cacheable.org/docs/cacheable/#shorthand-for-time-to-live-ttl).
	 *
	 * @param {number | string | null | undefined} ttl The time-to-live for the cacheable instance
	 * @example
	 * ```typescript
	 * const cacheable = new Cacheable();
	 * cacheable.ttl = '1h'; // Set the time-to-live to 1 hour
	 * ```
	 * or setting the time-to-live in milliseconds
	 * ```typescript
	 * const cacheable = new Cacheable();
	 * cacheable.ttl = 3600000; // Set the time-to-live to 1 hour
	 * ```
	 */
	public set ttl(ttl: CacheableTtl) {
		const warning = this.setTtl(ttl);
		if (warning) {
			this.emit(CacheableEvents.WARN, warning);
		}
	}

	/**
	 * Gets the maximum time-to-live for the cacheable instance. When set, any TTL that exceeds this
	 * value is capped to maxTtl. Entries with no TTL will also be capped to maxTtl.
	 * Can be a number in milliseconds or a human-readable format such as `1s`, `1m`, `1h`, `1d`.
	 * Default is `undefined` (no maximum).
	 *
	 * @returns {number | string | undefined} The maximum time-to-live or undefined if not set
	 * @example
	 * ```typescript
	 * const cacheable = new Cacheable({ maxTtl: '1h' });
	 * console.log(cacheable.maxTtl); // '1h'
	 * ```
	 */
	public get maxTtl(): number | string | undefined {
		return this._maxTtl;
	}

	/**
	 * Sets the maximum time-to-live for the cacheable instance. When set, any TTL that exceeds this
	 * value is capped to maxTtl. Entries with no TTL will also be capped to maxTtl.
	 * If you set a number it is milliseconds, if you set a string it is a human-readable
	 * format such as `1s` for 1 second or `1h` for 1 hour. Setting undefined disables the maximum.
	 *
	 * @param {number | string | undefined} maxTtl The maximum time-to-live
	 * @example
	 * ```typescript
	 * const cacheable = new Cacheable();
	 * cacheable.maxTtl = '1h'; // Set the max TTL to 1 hour
	 * ```
	 */
	public set maxTtl(maxTtl: number | string | undefined) {
		this.setMaxTtl(maxTtl);
	}

	/**
	 * The cacheId for the cacheable instance. This is primarily used for the wrap function to not have conflicts.
	 * If it is not set then it will be a random string that is generated
	 * @returns {string} The cacheId for the cacheable instance
	 */
	public get cacheId(): string {
		return this._cacheId;
	}

	/**
	 * Sets the cacheId for the cacheable instance. This is primarily used for the wrap function to not have conflicts.
	 * If it is not set then it will be a random string that is generated
	 * @param {string} cacheId The cacheId for the cacheable instance
	 */
	public set cacheId(cacheId: string) {
		this._cacheId = cacheId;
	}

	/**
	 * Gets the sync instance for the cacheable instance
	 * @returns {CacheableSync | undefined} The sync instance for the cacheable instance
	 */
	public get sync(): CacheableSync | undefined {
		return this._sync;
	}

	/**
	 * Sets the sync instance for the cacheable instance
	 * @param {CacheableSync | undefined} sync The sync instance for the cacheable instance
	 */
	public set sync(sync: CacheableSync | undefined) {
		this._sync = sync;

		if (this._sync) {
			// Subscribe to sync events to update local cache
			this._sync.subscribe(this._primary, this._cacheId);
		}
	}

	/**
	 * The tag service for the cacheable instance, used for tag-based invalidation. It is created
	 * by default in the constructor and persists tag metadata in the secondary store when one is
	 * configured (so invalidations are shared across instances), otherwise the primary store.
	 *
	 * The service starts disabled so untagged workloads pay no extra store reads, and must be
	 * explicitly enabled to use tags — via the `tags: true` option or the `tags.enabled`
	 * property. While disabled, all tag operations are no-ops. Enable it on every instance that
	 * shares the store so behavior is consistent across distributed instances. While enabled,
	 * `get` / `getMany` perform tag freshness checks and remove stale entries.
	 *
	 * [Learn more about tag-based invalidation](https://cacheable.org/docs/cacheable/#tag-based-invalidation).
	 *
	 * @returns {CacheTags} The tag service for the cacheable instance
	 * @example
	 * ```typescript
	 * const cache = new Cacheable({ tags: true });
	 * await cache.set('page:/products', html, { tags: ['entity:42'] });
	 * await cache.tags.invalidateTag('entity:42');
	 * await cache.get('page:/products'); // undefined
	 * ```
	 */
	public get tags(): CacheTags {
		return this._tags;
	}

	/**
	 * Gives the Keyv instance for a store. If the store is a storage adapter, this makes a Keyv
	 * instance for it. The `error` event of the Keyv instance goes to this instance.
	 * @param {CacheableStore} store A Keyv instance or a storage adapter
	 * @returns {Keyv} The Keyv instance
	 * @throws {TypeError} If the store is a Keyv instance of a version before 6
	 */
	private createStore(store: CacheableStore): Keyv {
		// A Keyv instance of a version before 6 has this method. Keyv 6 uses such an instance as
		// a storage adapter and encodes each value two times.
		if (
			typeof (store as { generateIterator?: unknown }).generateIterator ===
			"function"
		) {
			throw new TypeError(
				"The store is a Keyv instance of a version before 6. Use a Keyv 6 instance or a Keyv storage adapter.",
			);
		}

		const keyv = isKeyvInstance(store) ? (store as Keyv) : new Keyv(store);
		this.forwardErrors(keyv);
		return keyv;
	}

	/**
	 * Sends the `error` event of a Keyv instance to this instance. Keyv 6 throws the error when it
	 * emits `error` and no listener exists. This adds only one listener for each Keyv instance.
	 * @param {Keyv} keyv The Keyv instance
	 * @returns {void}
	 */
	private forwardErrors(keyv: Keyv): void {
		if (this._forwardedStores.has(keyv)) {
			return;
		}

		this._forwardedStores.add(keyv);
		keyv.on("error", (error: unknown) => {
			this.emit(CacheableEvents.ERROR, error);
		});
	}

	/**
	 * Creates the tag service backed by the secondary store when one is configured, otherwise the
	 * primary store, preserving the enabled state of any previous service and reporting
	 * non-blocking failures as error events.
	 */
	private createCacheTags(): CacheTags {
		return new CacheTags({
			store: this._secondary ?? this._primary,
			enabled: this._tags?.enabled ?? false,
			onError: (error: unknown) => {
				this.emit(CacheableEvents.ERROR, error);
			},
		});
	}

	/**
	 * Sets the primary store for the cacheable instance
	 * @param {CacheableStore} primary The primary store for the cacheable instance
	 * @returns {void}
	 */
	public setPrimary(primary: CacheableStore): void {
		this._primary = this.createStore(primary);

		this._tags = this.createCacheTags();
	}

	/**
	 * Sets the secondary store for the cacheable instance. If it is set to undefined then the secondary store is disabled.
	 * @param {CacheableStore} secondary The secondary store for the cacheable instance
	 * @returns {void}
	 */
	public setSecondary(secondary: CacheableStore): void {
		this._secondary = this.createStore(secondary);

		this._tags = this.createCacheTags();
	}

	public getNameSpace(): string | undefined {
		if (typeof this._namespace === "function") {
			return this._namespace();
		}

		return this._namespace;
	}

	/**
	 * Retrieves an entry from the cache.
	 *
	 * Checks the primary store first; if not found and a secondary store is configured,
	 * it will fetch from the secondary, repopulate the primary, and return the result.
	 *
	 * @typeParam T - The expected type of the stored value.
	 * @param {string} key - The cache key to retrieve.
	 * @param {GetOptions} - options such as to bypass `nonBlocking` for this call
	 * @returns {Promise<T | undefined>}
	 *   A promise that resolves to the cached value if found, or `undefined`.
	 */
	public async get<T>(
		key: string,
		options?: GetOptions,
	): Promise<T | undefined> {
		const result = await this.getRaw<T>(key, options);
		return result?.value;
	}

	/**
	 * Retrieves the raw entry from the cache including metadata like expiration.
	 *
	 * Checks the primary store first; if not found and a secondary store is configured,
	 * it will fetch from the secondary, repopulate the primary, and return the result.
	 *
	 * @typeParam T - The expected type of the stored value.
	 * @param {string} key - The cache key to retrieve.
	 * @param {GetOptions} - options such as to bypass `nonBlocking` for this call
	 * @returns {Promise<StoredDataRaw<T>>}
	 *   A promise that resolves to the full raw data object if found, or undefined.
	 */
	public async getRaw<T>(
		key: string,
		options?: GetOptions,
	): Promise<StoredDataRaw<T>> {
		let result: StoredDataRaw<T>;
		let primaryBackfill:
			| { backfill: () => void; discard: () => void }
			| undefined;

		try {
			await this.hook(CacheableHooks.BEFORE_GET, key);
			result = await getStoreRaw<T>(this._primary, key);
			// biome-ignore lint/suspicious/noImplicitAnyLet: allowed
			let ttl;
			// Emit cache hit or miss for primary store
			if (result) {
				this.emit(CacheableEvents.CACHE_HIT, {
					key,
					value: result.value,
					store: "primary",
				});
			} else {
				this.emit(CacheableEvents.CACHE_MISS, { key, store: "primary" });
			}

			const nonBlocking = options?.nonBlocking ?? this._nonBlocking;

			if (!result && this._secondary) {
				let secondaryProcessResult:
					| {
							result: StoredDataRaw<T>;
							ttl?: number | string;
							backfill?: () => void;
							discard?: () => void;
					  }
					| undefined;
				if (nonBlocking) {
					secondaryProcessResult =
						await this.processSecondaryForGetRawNonBlocking<T>(
							this._primary,
							this._secondary,
							key,
						);
				} else {
					secondaryProcessResult = await this.processSecondaryForGetRaw<T>(
						this._primary,
						this._secondary,
						key,
					);
				}
				if (secondaryProcessResult) {
					result = secondaryProcessResult.result;
					ttl = secondaryProcessResult.ttl;
					if (
						secondaryProcessResult.backfill &&
						secondaryProcessResult.discard
					) {
						primaryBackfill = {
							backfill: secondaryProcessResult.backfill,
							discard: secondaryProcessResult.discard,
						};
					}
				}
			}

			if (result && this._tags.enabled && (await this._tags.isKeyStale(key))) {
				primaryBackfill?.discard();
				primaryBackfill = undefined;
				await this.deleteInternal(key, false);
				result = undefined;
			} else {
				// A secondary value must be known fresh before its fire-and-forget primary
				// backfill starts. Otherwise a delayed stale write can race with deletion and
				// overwrite a value recomputed by getOrSet.
				primaryBackfill?.backfill();
				primaryBackfill = undefined;
			}

			await this.hook(CacheableHooks.AFTER_GET, { key, result, ttl });
		} catch (error: unknown) {
			primaryBackfill?.discard();
			this.emit(CacheableEvents.ERROR, error);
		}

		if (this.stats.enabled) {
			if (result) {
				this._stats.incrementHits();
			} else {
				this._stats.incrementMisses();
			}

			this.stats.incrementGets();
		}

		return result;
	}

	/**
	 * Retrieves multiple raw entries from the cache including metadata like expiration.
	 *
	 * Checks the primary store for each key; if a key is missing and a secondary store is configured,
	 * it will fetch from the secondary store, repopulate the primary store, and return the results.
	 *
	 * @typeParam T - The expected type of the stored values.
	 * @param {string[]} keys - The cache keys to retrieve.
	 * @param {GetOptions} - options such as to bypass `nonBlocking` on this call
	 * @returns {Promise<Array<StoredDataRaw<T>>>}
	 *   A promise that resolves to an array of raw data objects.
	 */
	public async getManyRaw<T>(
		keys: string[],
		options?: GetOptions,
	): Promise<Array<StoredDataRaw<T>>> {
		let result: Array<StoredDataRaw<T>> = [];
		let primaryBackfills: Array<{
			index: number;
			backfill: () => void;
			discard: () => void;
		}> = [];

		try {
			await this.hook(CacheableHooks.BEFORE_GET_MANY, keys);
			result = await getStoreManyRaw<T>(this._primary, keys);
			// Emit cache hits and misses for primary store
			for (const [i, key] of keys.entries()) {
				if (result[i]) {
					this.emit(CacheableEvents.CACHE_HIT, {
						key,
						value: result[i].value,
						store: "primary",
					});
				} else {
					this.emit(CacheableEvents.CACHE_MISS, { key, store: "primary" });
				}
			}

			const nonBlocking = options?.nonBlocking ?? this._nonBlocking;

			if (this._secondary) {
				if (nonBlocking) {
					primaryBackfills =
						await this.processSecondaryForGetManyRawNonBlocking(
							this._primary,
							this._secondary,
							keys,
							result,
						);
				} else {
					await this.processSecondaryForGetManyRaw(
						this._primary,
						this._secondary,
						keys,
						result,
					);
				}
			}

			if (this._tags.enabled) {
				const presentKeys = keys.filter((_, i) => result[i] !== undefined);
				const staleKeys = await this._tags.getStaleKeys(presentKeys);
				if (staleKeys.length > 0) {
					const staleSet = new Set(staleKeys);
					for (const [i, key] of keys.entries()) {
						if (staleSet.has(key)) {
							result[i] = undefined;
						}
					}

					await this.deleteManyInternal(staleKeys, false);
				}
			}

			// Start only backfills whose secondary values survived the tag freshness check.
			for (const { index, backfill, discard } of primaryBackfills) {
				if (result[index] !== undefined) {
					backfill();
				} else {
					discard();
				}
			}
			primaryBackfills = [];

			await this.hook(CacheableHooks.AFTER_GET_MANY, { keys, result });
		} catch (error: unknown) {
			for (const { discard } of primaryBackfills) {
				discard();
			}
			this.emit(CacheableEvents.ERROR, error);
		}

		if (this.stats.enabled) {
			for (const item of result) {
				if (item) {
					this._stats.incrementHits();
				} else {
					this._stats.incrementMisses();
				}
			}

			this.stats.incrementGets();
		}

		return result;
	}

	/**
	 * Retrieves multiple entries from the cache.
	 * Checks the primary store for each key; if a key is missing and a secondary store is configured,
	 * it will fetch from the secondary store, repopulate the primary store, and return the results.
	 *
	 * @typeParam T - The expected type of the stored values.
	 * @param {string[]} keys - The cache keys to retrieve.
	 * @param {GetOptions} - options such as to bypass `nonBlocking` on this call
	 * @returns {Promise<Array<T | undefined>>}
	 *   A promise that resolves to an array of cached values or `undefined` for misses.
	 */
	public async getMany<T>(
		keys: string[],
		options?: GetOptions,
	): Promise<Array<T | undefined>> {
		const result = await this.getManyRaw<T>(keys, options);
		return result.map((item) => item?.value);
	}

	/**
	 * Sets the value of the key. If the secondary store is set then it will also set the value in the secondary store.
	 * @param {string} key the key to set the value of
	 * @param {T} value The value to set
	 * @param {number | string | null | SetOptions} [ttlOrOptions] set a number it is miliseconds, set a string it is a human-readable
	 * format such as `1s` for 1 second or `1h` for 1 hour. If you omit it, the value gets the default time-to-live. `undefined`,
	 * `null`, or `Infinity` gives no expiration time. Zero or a negative number deletes the key.
	 * You can also pass a {@link SetOptions} object such as `{ ttl: '1h', tags: ['user:42'] }` to associate the entry with
	 * tags for tag-based invalidation. To give each store its own TTL for this operation, pass a per-store object as the
	 * `ttl`, such as `{ ttl: { primary: '10s', secondary: '5m' } }`.
	 * @returns {boolean} Whether the value was set, or the key was deleted because of the ttl
	 * @throws {TypeError} If the ttl is `NaN`. The stores do not change.
	 */
	public async set<T>(
		key: string,
		value: T,
		// The length of a rest parameter shows if the caller omitted the ttl.
		...rest: [ttlOrOptions?: CacheableTtl | SetOptions]
	): Promise<boolean> {
		const [ttlOrOptions] = rest;
		const hasOptions =
			typeof ttlOrOptions === "object" && ttlOrOptions !== null;
		const options: SetOptions = hasOptions ? ttlOrOptions : {};
		let ttlInput: TtlInput = omittedTtl;
		if (hasOptions) {
			ttlInput = "ttl" in ttlOrOptions ? ttlOrOptions.ttl : omittedTtl;
		} else if (rest.length > 0) {
			ttlInput = ttlOrOptions as CacheableTtl;
		}

		// An incorrect ttl must fail before the first change.
		this.assertTtl(ttlInput);
		const primaryBackfillBarrier = this.cancelPrimaryBackfills([key]);
		let result = false;
		const nonBlocking = options.nonBlocking ?? this._nonBlocking;
		const releaseBackfills = this.holdPrimaryBackfills([key]);
		const promises: Array<Promise<boolean>> = [];
		let expired = false;
		try {
			await primaryBackfillBarrier;
			let ttls = this.resolveTtls(ttlInput);
			// Build the hook item with a tracked `ttl` accessor so we can tell whether the
			// BEFORE_SET handler explicitly assigned a ttl — assigning the same value still counts
			// as an override. The handler may assign a number, a shorthand string, or a per-store
			// object (`{ primary, secondary }`) to give each store its own expiration.
			let hookTtl: CacheableTtl | PerStoreTtl = toPublicTtl(ttls.primary);
			let ttlOverridden = false;
			const item = {
				key,
				value,
				tags: options.tags,
				get ttl(): CacheableTtl | PerStoreTtl {
					return hookTtl;
				},
				set ttl(value: CacheableTtl | PerStoreTtl) {
					hookTtl = value;
					ttlOverridden = true;
				},
			};
			await this.hook(CacheableHooks.BEFORE_SET, item);

			// When the hook did not touch the ttl, each store keeps its own ttl. When the hook set a
			// per-store object, a field that the object omits keeps the ttl from the caller. A scalar
			// applies to every store.
			if (ttlOverridden) {
				ttls = this.resolveTtls(
					isPerStoreTtl(hookTtl) ? withPerStoreTtl(ttlInput, hookTtl) : hookTtl,
				);
			}

			// Normalize the hook item's ttl to the effective primary number so AFTER_SET handlers
			// observe a number, never the per-store object.
			hookTtl = toPublicTtl(ttls.primary);

			// The tag snapshot must outlive the longest-lived copy of the value across the stores;
			// otherwise the snapshot could expire while a copy is still cached, and a later
			// invalidation would no longer be able to mark that copy as stale.
			const tagTtl = Math.max(ttls.primary, ttls.secondary ?? 0);
			expired = tagTtl <= 0;
			if (expired) {
				result = await this.deleteInternal(item.key, nonBlocking, true);
			} else {
				promises.push(
					this.writeStore(this._primary, item.key, item.value, ttls.primary),
				);
				if (this._secondary) {
					promises.push(
						this.writeStore(
							this._secondary,
							item.key,
							item.value,
							ttls.secondary as number,
						),
					);
				}

				if (nonBlocking) {
					result = await Promise.race(promises);
					// Catch any rejected promises to avoid unhandled rejections
					for (const promise of promises) {
						promise.catch((error) => {
							this.emit(CacheableEvents.ERROR, error);
						});
					}
				} else {
					[result] = await Promise.all(promises);
					releaseBackfills();
				}
			}

			if (this._tags.enabled && !expired) {
				if (item.tags && item.tags.length > 0) {
					await this._tags.setKeyTags(item.key, item.tags, {
						ttl: toKeyvTtl(tagTtl, this._tags.store),
						nonBlocking,
					});
				} else {
					// Remove any previous tag snapshot so a stale one cannot invalidate this fresh value
					await this._tags.removeKeys([item.key], { nonBlocking });
				}
			}

			await this.hook(CacheableHooks.AFTER_SET, item);

			// Publish to sync if enabled
			if (this._sync && result && !expired) {
				await this.publishWrite(item.key, item.value, ttls.primary);
			}
		} catch (error: unknown) {
			this.emit(CacheableEvents.ERROR, error);
		} finally {
			void Promise.allSettled(promises).then(releaseBackfills);
		}

		if (this.stats.enabled && !expired) {
			this.stats.incrementKSize(key);
			this.stats.incrementCount();
			this.stats.incrementVSize(value);
			this.stats.incrementSets();
		}

		return result;
	}

	/**
	 * Sets the values of the keys. If the secondary store is set then it will also set the values in the secondary store.
	 * Items can include `tags` to associate the entry with tags for tag-based invalidation.
	 * The `ttl` of an item has the same rules as in `set()`. If a key is in more than one item, the last item wins.
	 * @param {CacheableSetItem[]} items The items to set
	 * @returns {boolean} Whether the values were set
	 * @throws {TypeError} If the ttl of an item is `NaN`. The stores do not change.
	 */
	public async setMany(items: CacheableSetItem[]): Promise<boolean> {
		// An incorrect ttl must fail before the first change.
		for (const item of items) {
			try {
				this.assertTtl(item.ttl);
			} catch (error: unknown) {
				// The `error` event reports a string that is not a time.
				if (error instanceof TypeError) {
					throw error;
				}
			}
		}

		const primaryBackfillBarrier = this.cancelPrimaryBackfills(
			items.map((item) => item.key),
		);
		let result = false;
		let writes: StoreWrite[] = [];
		const releaseBackfills = this.holdPrimaryBackfills(
			items.map((item) => item.key),
		);
		let secondaryPromise: Promise<void> | undefined;
		try {
			await primaryBackfillBarrier;
			await this.hook(CacheableHooks.BEFORE_SET_MANY, items);
			// Resolve each ttl before the first change. The last item for a key wins.
			const lastWrites = new Map<string, StoreWrite>();
			for (const item of items) {
				const ttls = this.resolveTtls("ttl" in item ? item.ttl : omittedTtl);
				lastWrites.set(item.key, { item, ...ttls });
			}

			const isExpired = (write: StoreWrite) =>
				Math.max(write.primary, write.secondary ?? 0) <= 0;
			const allWrites = [...lastWrites.values()];
			const expiredKeys = allWrites
				.filter((write) => isExpired(write))
				.map((write) => write.item.key);
			writes = allWrites.filter((write) => !isExpired(write));
			await this.writeManyStore(this._primary, writes, "primary");
			if (this._secondary) {
				secondaryPromise = this.writeManyStore(
					this._secondary,
					writes,
					"secondary",
				);
				if (this._nonBlocking) {
					// Catch any errors to avoid unhandled promise rejections
					/* v8 ignore next -- @preserve */
					secondaryPromise.catch((error) => {
						/* v8 ignore next -- @preserve */
						this.emit(CacheableEvents.ERROR, error);
					});
				} else {
					await secondaryPromise;
					releaseBackfills();
				}
			}

			result = true;
			if (expiredKeys.length > 0) {
				result = await this.deleteManyInternal(
					expiredKeys,
					this._nonBlocking,
					true,
				);
			}

			if (this._tags.enabled) {
				await this.setManyKeyTags(writes);
			}

			await this.hook(CacheableHooks.AFTER_SET_MANY, items);

			// Publish to sync if enabled. The deletion published the other keys.
			if (this._sync) {
				for (const { item, primary } of writes) {
					// Replicate the effective primary ttl actually written (cascade + maxTtl),
					// not just the explicit per-store field, so subscribers stay in sync.
					await this.publishWrite(item.key, item.value, primary);
				}
			}
		} catch (error: unknown) {
			this.emit(CacheableEvents.ERROR, error);
		} finally {
			void Promise.allSettled([secondaryPromise]).then(releaseBackfills);
		}

		if (this.stats.enabled) {
			for (const { item } of writes) {
				this.stats.incrementKSize(item.key);
				this.stats.incrementCount();
				this.stats.incrementVSize(item.value);
			}
		}

		return result;
	}

	/**
	 * Takes the value of the key and deletes the key. If the key does not exist then it will return undefined.
	 * @param {string} key The key to take the value of
	 * @returns {Promise<T | undefined>} The value of the key or undefined if the key does not exist
	 */
	public async take<T>(key: string): Promise<T | undefined> {
		const result = await this.get<T>(key);
		await this.delete(key);

		return result;
	}

	/**
	 * Takes the values of the keys and deletes the keys. If the key does not exist then it will return undefined.
	 * @param {string[]} keys The keys to take the values of
	 * @returns {Promise<Array<T | undefined>>} The values of the keys or undefined if the key does not exist
	 */
	public async takeMany<T>(keys: string[]): Promise<Array<T | undefined>> {
		const result = await this.getMany<T>(keys);
		await this.deleteMany(keys);

		return result;
	}

	/**
	 * Checks if the key exists in the primary store. If it does not exist then it will check the secondary store.
	 * @param {string} key The key to check
	 * @returns {Promise<boolean>} Whether the key exists
	 */
	public async has(key: string): Promise<boolean> {
		const promises = [];
		promises.push(this._primary.has(key));
		if (this._secondary) {
			promises.push(this._secondary.has(key));
		}

		const resultAll = await Promise.all(promises);
		for (const result of resultAll) {
			if (result) {
				return true;
			}
		}

		return false;
	}

	/**
	 * Checks if the keys exist in the primary store. If it does not exist then it will check the secondary store.
	 * @param {string[]} keys The keys to check
	 * @returns {Promise<boolean[]>} Whether the keys exist
	 */
	public async hasMany(keys: string[]): Promise<boolean[]> {
		const result = await this._primary.hasMany(keys);
		const missingKeys = [];
		for (const [i, key] of keys.entries()) {
			if (!result[i] && this._secondary) {
				missingKeys.push(key);
			}
		}

		if (missingKeys.length > 0 && this._secondary) {
			const secondary = await this._secondary.hasMany(keys);
			for (const [i, _key] of keys.entries()) {
				if (!result[i] && secondary[i]) {
					result[i] = secondary[i];
				}
			}
		}

		return result;
	}

	/**
	 * Deletes the key from the primary store. If the secondary store is set then it will also delete the key from the secondary store.
	 * @param {string} key The key to delete
	 * @returns {Promise<boolean>} Whether the key was deleted
	 */
	public async delete(key: string): Promise<boolean> {
		return this.deleteInternal(key, this.nonBlocking);
	}

	/**
	 * Deletes a key from each store.
	 * @param {string} key The key to delete
	 * @param {boolean} nonBlocking Whether to continue before each store is ready
	 * @param {boolean} [expiredWrite] Whether a write with a ttl of zero or less causes the deletion. A key
	 * that is not in the primary store is then a success, and the other instances must also delete the key.
	 * @returns {Promise<boolean>} Whether the key was deleted
	 */
	private async deleteInternal(
		key: string,
		nonBlocking: boolean,
		expiredWrite = false,
	): Promise<boolean> {
		const primaryBackfillBarrier = this.cancelPrimaryBackfills([key]);
		const releaseBackfills = this.holdPrimaryBackfills([key]);
		let result = false;
		const promises: Array<Promise<boolean>> = [];
		try {
			await primaryBackfillBarrier;
			if (this.stats.enabled) {
				// Use the raw entry, because a cached value can be falsy or undefined.
				const statResult = await getStoreRaw<unknown>(this._primary, key);
				if (statResult !== undefined) {
					this.stats.decreaseKSize(key);
					this.stats.decreaseVSize(statResult.value);
					this.stats.decreaseCount();
					this.stats.incrementDeletes();
				}
			}

			promises.push(this._primary.delete(key));
			if (this._secondary) {
				promises.push(this._secondary.delete(key));
			}

			if (nonBlocking) {
				result = await Promise.race(promises);
				// Catch any rejected promises to avoid unhandled rejections
				for (const promise of promises) {
					promise.catch((error) => {
						this.emit(CacheableEvents.ERROR, error);
					});
				}
			} else {
				const resultAll = await Promise.all(promises);
				result = resultAll[0];
				releaseBackfills();
			}
		} finally {
			void Promise.allSettled(promises).then(releaseBackfills);
		}

		if (expiredWrite && !result) {
			result = !(await this._primary.has(key));
		}

		if (this._tags.enabled) {
			await this._tags.removeKeys([key], { nonBlocking });
		}

		// Publish to sync if enabled
		if (this._sync && result) {
			await this._sync.publish(CacheableSyncEvents.DELETE, {
				cacheId: this._cacheId,
				key,
			});
		}

		return result;
	}

	/**
	 * Deletes the keys from the primary store. If the secondary store is set then it will also delete the keys from the secondary store.
	 * @param {string[]} keys The keys to delete
	 * @returns {Promise<boolean>} Whether the keys were deleted
	 */
	public async deleteMany(keys: string[]): Promise<boolean> {
		return this.deleteManyInternal(keys, this._nonBlocking);
	}

	private async deleteManyInternal(
		keys: string[],
		nonBlocking: boolean,
		expiredWrite = false,
	): Promise<boolean> {
		const primaryBackfillBarrier = this.cancelPrimaryBackfills(keys);
		const releaseBackfills = this.holdPrimaryBackfills(keys);
		let secondaryPromise: Promise<boolean[]> | undefined;
		let result: boolean;
		try {
			await primaryBackfillBarrier;
			if (this.stats.enabled) {
				// Use the raw entries, because a cached value can be undefined.
				const statResults = await getStoreManyRaw<unknown>(this._primary, keys);
				for (const [index, key] of keys.entries()) {
					// Skip a key that is not in the cache. Size only the value of this key.
					const statResult = statResults[index];
					if (statResult === undefined) {
						continue;
					}

					this.stats.decreaseKSize(key);
					this.stats.decreaseVSize(statResult.value);
					this.stats.decreaseCount();
					this.stats.incrementDeletes();
				}
			}

			// The result is `true` only if the primary store gives `true` for each key.
			const results = await this._primary.deleteMany(keys);
			result = results.every(Boolean);
			secondaryPromise = this._secondary?.deleteMany(keys);
			if (nonBlocking) {
				// Catch any errors to avoid unhandled promise rejections
				secondaryPromise?.catch((error) => {
					this.emit(CacheableEvents.ERROR, error);
				});
			} else {
				await secondaryPromise;
				releaseBackfills();
			}
		} finally {
			void Promise.allSettled([secondaryPromise]).then(releaseBackfills);
		}

		if (expiredWrite && !result) {
			const present = await this._primary.hasMany(keys);
			result = !present.some(Boolean);
		}

		if (this._tags.enabled) {
			await this._tags.removeKeys(keys, { nonBlocking });
		}

		// Publish to sync if enabled
		if (this._sync && result) {
			for (const key of keys) {
				await this._sync.publish(CacheableSyncEvents.DELETE, {
					cacheId: this._cacheId,
					key,
				});
			}
		}

		return result;
	}

	/**
	 * Clears the primary store. If the secondary store is set then it will also clear the secondary store.
	 * @returns {Promise<void>}
	 */
	public async clear(): Promise<void> {
		const promises = [];
		promises.push(this._primary.clear());
		if (this._secondary) {
			promises.push(this._secondary.clear());
		}

		await (this._nonBlocking ? Promise.race(promises) : Promise.all(promises));

		if (this.stats.enabled) {
			this._stats.resetStoreValues();
			this._stats.incrementClears();
		}
	}

	/**
	 * Disconnects the primary store. If the secondary store is set then it will also disconnect the secondary store.
	 * @returns {Promise<void>}
	 */
	public async disconnect(): Promise<void> {
		const promises = [];
		promises.push(this._primary.disconnect());
		/* v8 ignore next -- @preserve */
		if (this._secondary) {
			promises.push(this._secondary.disconnect());
		}

		promises.push(this._sync?.qified.disconnect());

		await (this._nonBlocking ? Promise.race(promises) : Promise.all(promises));
	}

	/**
	 * Wraps a function with caching
	 *
	 * [Learn more about wrapping functions](https://cacheable.org/docs/cacheable/#wrap--memoization-for-sync-and-async-functions).
	 * @param {Function} function_ The function to wrap
	 * @param {WrapOptions} [options] The options for the wrap function
	 * @returns {Function} The wrapped function
	 */
	// biome-ignore lint/suspicious/noExplicitAny: type format
	public wrap<T, Arguments extends any[]>(
		function_: (...arguments_: Arguments) => T,
		options?: WrapFunctionOptions,
	): (...arguments_: Arguments) => T {
		const hasTtl = Boolean(options && "ttl" in options);
		// Create an adapter that converts Cacheable to CacheInstance
		const cacheAdapter: CacheInstance = {
			get: async (key: string) => this.get(key),
			/* v8 ignore next -- @preserve */
			has: async (key: string) => this.has(key),

			set: async (
				key: string,
				value: unknown,
				ttl?: CacheableTtl | PerStoreTtl,
			) => {
				await this.set(key, value, hasTtl ? { ttl } : {});
			},
			/* v8 ignore next -- @preserve */
			on: (event: string, listener: (...args: unknown[]) => void) => {
				this.on(event, listener);
			},
			/* v8 ignore next -- @preserve */
			emit: (event: string, ...args: unknown[]) => this.emit(event, ...args),
		};

		const wrapOptions = {
			ttl: (hasTtl
				? (options?.ttl ?? undefined)
				: this._ttl) as GetOrSetOptions["ttl"],
			keyPrefix: options?.keyPrefix,
			createKey: options?.createKey,
			cacheErrors: options?.cacheErrors,
			cache: cacheAdapter,
			cacheId: this._cacheId,
			serialize: options?.serialize,
		};

		return wrap<T>(function_, wrapOptions);
	}

	/**
	 * Retrieves the value associated with the given key from the cache. If the key is not found,
	 * invokes the provided function to calculate the value, stores it in the cache, and then returns it.
	 *
	 * @param {GetOrSetKey} key - The key to retrieve or set in the cache. This can also be a function that returns a string key.
	 * If a function is provided, it will be called with the cache options to generate the key.
	 * @param {() => Promise<T>} function_ - The asynchronous function that computes the value to be cached if the key does not exist.
	 * @param {GetOrSetFunctionOptions} [options] - Optional settings for caching, such as the time to live (TTL), tags, or whether to cache errors.
	 * @return {Promise<T | undefined>} - A promise that resolves to the cached or newly computed value, or undefined if an error occurs and caching is not configured for errors.
	 */
	public async getOrSet<T>(
		key: GetOrSetKey,
		function_: () => Promise<T>,
		options?: GetOrSetFunctionOptions,
	): Promise<T | undefined> {
		const hasTtl = Boolean(options && "ttl" in options);
		// Create an adapter that converts Cacheable to CacheInstance
		const getOptions =
			options?.nonBlocking === undefined
				? undefined
				: { nonBlocking: options.nonBlocking };
		const cacheAdapter: CacheInstance = {
			get: async (key: string) => this.get(key, getOptions),
			/* v8 ignore next -- @preserve */
			has: async (key: string) => this.has(key),
			set: async (
				key: string,
				value: unknown,
				ttl?: CacheableTtl | PerStoreTtl,
			) => {
				const tags = options?.tags;
				await this.set(key, value, hasTtl ? { ttl, tags } : { tags });
			},
			/* v8 ignore next -- @preserve */
			on: (event: string, listener: (...args: unknown[]) => void) => {
				/* v8 ignore next -- @preserve */
				this.on(event, listener);
			},
			emit: (event: string, ...args: unknown[]) => this.emit(event, ...args),
		};

		const getOrSetOptions: GetOrSetOptions = {
			cache: cacheAdapter,
			cacheId: this._cacheId,
			ttl: (hasTtl
				? (options?.ttl ?? undefined)
				: this._ttl) as GetOrSetOptions["ttl"],
			cacheErrors: options?.cacheErrors,
			throwErrors: options?.throwErrors,
			nonBlocking: options?.nonBlocking,
		};
		return getOrSet(key, function_, getOrSetOptions);
	}

	/**
	 * Will hash an object asynchronously using the specified cryptographic algorithm.
	 * Use this for cryptographic algorithms (SHA-256, SHA-384, SHA-512).
	 * For non-cryptographic algorithms, use hashSync() for better performance.
	 * @param {any} object the object to hash
	 * @param {string} algorithm the hash algorithm to use. The default is 'SHA-256'
	 * @returns {Promise<string>} the hash of the object
	 */
	public async hash(
		// biome-ignore lint/suspicious/noExplicitAny: type format
		object: any,
		algorithm: HashAlgorithm = HashAlgorithm.SHA256,
	): Promise<string> {
		return hash(object, { algorithm });
	}

	/**
	 * Will hash an object synchronously using the specified non-cryptographic algorithm.
	 * Use this for non-cryptographic algorithms (DJB2, FNV1, MURMER, CRC32).
	 * For cryptographic algorithms, use hash() instead.
	 * @param {any} object the object to hash
	 * @param {string} algorithm the hash algorithm to use. The default is 'djb2'
	 * @returns {string} the hash of the object
	 */
	public hashSync(
		// biome-ignore lint/suspicious/noExplicitAny: type format
		object: any,
		algorithm: HashAlgorithm = HashAlgorithm.DJB2,
	): string {
		return hashSync(object, { algorithm });
	}

	/**
	 * Writes a value to one store. A ttl of zero or less deletes the key.
	 */
	private async writeStore(
		keyv: Keyv,
		key: string,
		value: unknown,
		ttl: number,
	): Promise<boolean> {
		if (ttl <= 0) {
			await keyv.delete(key);
			return true;
		}

		return keyv.set(key, value, toKeyvTtl(ttl, keyv));
	}

	/**
	 * Writes many values to one store. A ttl of zero or less deletes the key.
	 */
	private async writeManyStore(
		keyv: Keyv,
		writes: StoreWrite[],
		store: "primary" | "secondary",
	): Promise<void> {
		const entries: KeyvEntry[] = [];
		const expiredKeys: string[] = [];
		for (const write of writes) {
			const { key, value } = write.item;
			const ttl = write[store] as number;
			if (ttl <= 0) {
				expiredKeys.push(key);
			} else {
				entries.push({ key, value, ttl: toKeyvTtl(ttl, keyv) });
			}
		}

		if (entries.length > 0) {
			await keyv.setMany(entries);
		}

		if (expiredKeys.length > 0) {
			await keyv.deleteMany(expiredKeys);
		}
	}

	/**
	 * Sends a write to the other instances. If the ttl deletes the primary value, the other instances
	 * delete the key.
	 */
	private async publishWrite(
		key: string,
		value: unknown,
		ttl: number,
	): Promise<void> {
		if (ttl <= 0) {
			await this._sync?.publish(CacheableSyncEvents.DELETE, {
				cacheId: this._cacheId,
				key,
			});
			return;
		}

		await this._sync?.publish(CacheableSyncEvents.SET, {
			cacheId: this._cacheId,
			key,
			value,
			ttl: toPublicTtl(ttl),
		});
	}

	/**
	 * Writes tag snapshots for `setMany` items that carry tags and removes any previous snapshots
	 * for items that do not.
	 */
	private async setManyKeyTags(writes: StoreWrite[]): Promise<void> {
		const promises = [];
		const untaggedKeys: string[] = [];
		for (const { item, primary, secondary } of writes) {
			if (!item.tags || item.tags.length === 0) {
				untaggedKeys.push(item.key);
				continue;
			}

			// The tag snapshot must outlive the longest-lived copy of the value across the stores,
			// so it uses the maximum ttl of the stores (matching `set`).
			promises.push(
				this._tags.setKeyTags(item.key, item.tags, {
					ttl: toKeyvTtl(Math.max(primary, secondary ?? 0), this._tags.store),
					nonBlocking: this._nonBlocking,
				}),
			);
		}

		if (untaggedKeys.length > 0) {
			promises.push(
				this._tags.removeKeys(untaggedKeys, {
					nonBlocking: this._nonBlocking,
				}),
			);
		}

		await Promise.all(promises);
	}

	private createPrimaryBackfill(key: string): PrimaryBackfillController {
		let resolveDone!: () => void;
		const done = new Promise<void>((resolve) => {
			resolveDone = resolve;
		});
		const controller: PrimaryBackfillController = {
			key,
			cancelled: this._primaryBackfillHolds.has(key),
			phase: "pending",
			done,
			resolveDone,
		};
		const controllers =
			this._primaryBackfills.get(key) ?? new Set<PrimaryBackfillController>();
		controllers.add(controller);
		this._primaryBackfills.set(key, controllers);
		return controller;
	}

	private finishPrimaryBackfill(controller: PrimaryBackfillController): void {
		if (controller.phase === "done") {
			return;
		}

		controller.phase = "done";
		controller.resolveDone();
		const controllers = this._primaryBackfills.get(controller.key);
		controllers?.delete(controller);
		if (controllers?.size === 0) {
			this._primaryBackfills.delete(controller.key);
		}
	}

	private discardPrimaryBackfill(controller: PrimaryBackfillController): void {
		controller.cancelled = true;
		/* v8 ignore next -- @preserve */
		if (controller.phase !== "writing") {
			this.finishPrimaryBackfill(controller);
		}
	}

	/**
	 * Prevents new primary backfills for the keys while a write or a deletion of the keys is not
	 * complete. During this time the secondary store can give an old value, and a copy of that value
	 * must not go into the primary store.
	 * @param {string[]} keys The keys to hold
	 * @returns {() => void} Releases the keys. A second call has no effect.
	 */
	private holdPrimaryBackfills(keys: string[]): () => void {
		// Only a secondary store causes primary backfills.
		const heldKeys = new Set(this._secondary ? keys : []);
		for (const key of heldKeys) {
			this._primaryBackfillHolds.set(
				key,
				(this._primaryBackfillHolds.get(key) ?? 0) + 1,
			);
		}

		return () => {
			for (const key of heldKeys) {
				const holds = (this._primaryBackfillHolds.get(key) as number) - 1;
				if (holds > 0) {
					this._primaryBackfillHolds.set(key, holds);
				} else {
					this._primaryBackfillHolds.delete(key);
				}
			}

			heldKeys.clear();
		};
	}

	private cancelPrimaryBackfills(keys: string[]): Promise<void> {
		const writing: Promise<void>[] = [];
		for (const key of new Set(keys)) {
			const controllers = this._primaryBackfills.get(key);
			if (!controllers) {
				continue;
			}

			for (const controller of [...controllers]) {
				controller.cancelled = true;
				if (controller.phase === "writing") {
					writing.push(controller.done);
				} else {
					this.finishPrimaryBackfill(controller);
				}
			}
		}

		return Promise.all(writing).then(() => undefined);
	}

	/**
	 * Copies a secondary value to the primary store. A `set()` or a deletion of the key cancels the copy.
	 * @returns {Promise<void>} Resolves when the copy is complete or cancelled. An error rejects.
	 */
	private async runPrimaryBackfill(
		controller: PrimaryBackfillController,
		primary: Keyv,
		setItem: CacheableSecondarySetsPrimaryItem,
	): Promise<void> {
		if (controller.cancelled || controller.phase === "done") {
			this.finishPrimaryBackfill(controller);
			return;
		}

		controller.phase = "hook";
		try {
			await this.hook(CacheableHooks.BEFORE_SECONDARY_SETS_PRIMARY, setItem);
			if (controller.cancelled) {
				return;
			}

			controller.phase = "writing";
			await this.writeStore(
				primary,
				setItem.key,
				setItem.value,
				// A hook can set a ttl that is more than `maxTtl`.
				Math.min(
					this.resolveStoreTtl(setItem.ttl, primary, "primary"),
					resolveTtl(this._maxTtl),
				),
			);
		} finally {
			this.finishPrimaryBackfill(controller);
		}
	}

	private startPrimaryBackfill(
		controller: PrimaryBackfillController,
		primary: Keyv,
		setItem: CacheableSecondarySetsPrimaryItem,
	): void {
		this.runPrimaryBackfill(controller, primary, setItem).catch(
			(error: unknown) => {
				this.emit(CacheableEvents.ERROR, error);
			},
		);
	}

	/**
	 * Gives the ttl for the copy of a secondary value in the primary store: the shortest of the default
	 * ttl, the time that the secondary value has left, and `maxTtl`.
	 * @param expires - The expiration time of the secondary value
	 * @returns The ttl in milliseconds. Zero or less means that the secondary value expired after the read.
	 */
	private getBackfillTtl(expires: number | null | undefined): number {
		const remaining =
			expires === undefined || expires === null
				? Number.POSITIVE_INFINITY
				: expires - Date.now();
		const defaultTtl = this.resolveDefaultTtl(this._primary);
		const ttl = Math.min(defaultTtl, remaining, resolveTtl(this._maxTtl));
		if (
			defaultTtl !== Number.POSITIVE_INFINITY ||
			ttl === Number.POSITIVE_INFINITY
		) {
			return ttl;
		}

		// The storage adapter applies its own default only if the write has no ttl. This write has a
		// ttl, thus it must not be longer than that default.
		return Math.min(ttl, getAdapterDefaultTtl(this._primary) ?? ttl);
	}

	/**
	 * Processes a single key from secondary store for getRaw operation
	 * @param primary - the primary store to use
	 * @param secondary - the secondary store to use
	 * @param key - The key to retrieve from secondary store
	 * @returns Promise containing the result and TTL information
	 */
	private async processSecondaryForGetRaw<T>(
		primary: Keyv,
		secondary: Keyv,
		key: string,
	): Promise<
		| {
				result: StoredDataRaw<T>;
				ttl?: number | string;
		  }
		| undefined
	> {
		const controller = this.createPrimaryBackfill(key);
		let secondaryResult: StoredDataRaw<T>;
		try {
			secondaryResult = await getStoreRaw<T>(secondary, key);
		} catch (error: unknown) {
			this.discardPrimaryBackfill(controller);
			throw error;
		}

		if (secondaryResult && secondaryResult.value !== undefined) {
			// Emit cache hit for secondary store
			this.emit(CacheableEvents.CACHE_HIT, {
				key,
				value: secondaryResult.value,
				store: "secondary",
			});
			const ttl = toPublicTtl(this.getBackfillTtl(secondaryResult.expires));
			const setItem = { key, value: secondaryResult.value, ttl };
			await this.runPrimaryBackfill(controller, primary, setItem);

			return { result: secondaryResult, ttl };
		} else {
			this.discardPrimaryBackfill(controller);
			// Emit cache miss for secondary store
			this.emit(CacheableEvents.CACHE_MISS, { key, store: "secondary" });
			return undefined;
		}
	}

	/**
	 * Processes a single key from secondary store for getRaw operation in non-blocking mode
	 * Non-blocking mode means we don't wait for secondary operations that update primary store
	 * @param primary - the primary store to use
	 * @param secondary - the secondary store to use
	 * @param key - The key to retrieve from secondary store
	 * @returns Promise containing the result and TTL information
	 */
	private async processSecondaryForGetRawNonBlocking<T>(
		primary: Keyv,
		secondary: Keyv,
		key: string,
	): Promise<
		| {
				result: StoredDataRaw<T>;
				ttl?: number | string;
				backfill: () => void;
				discard: () => void;
		  }
		| undefined
	> {
		const controller = this.createPrimaryBackfill(key);
		let secondaryResult: StoredDataRaw<T> | undefined;
		try {
			secondaryResult = await getStoreRaw<T>(secondary, key);
		} catch (error: unknown) {
			this.discardPrimaryBackfill(controller);
			throw error;
		}

		if (secondaryResult && secondaryResult.value !== undefined) {
			this.emit(CacheableEvents.CACHE_HIT, {
				key,
				value: secondaryResult.value,
				store: "secondary",
			});
			const ttl = toPublicTtl(this.getBackfillTtl(secondaryResult.expires));
			const setItem = { key, value: secondaryResult.value, ttl };
			const backfill = () => {
				this.startPrimaryBackfill(controller, primary, setItem);
			};
			const discard = () => {
				this.discardPrimaryBackfill(controller);
			};

			return { result: secondaryResult, ttl, backfill, discard };
		}

		this.discardPrimaryBackfill(controller);
		this.emit(CacheableEvents.CACHE_MISS, { key, store: "secondary" });
		return undefined;
	}

	/**
	 * Processes missing keys from secondary store for getManyRaw operation
	 * @param primary - the primary store to use
	 * @param secondary - the secondary store to use
	 * @param keys - The original array of keys requested
	 * @param result - The result array from primary store (will be modified)
	 * @returns Promise<void>
	 */
	private async processSecondaryForGetManyRaw<T>(
		primary: Keyv,
		secondary: Keyv,
		keys: string[],
		result: Array<StoredDataRaw<T>>,
	): Promise<void> {
		const missingItems: Array<{
			index: number;
			key: string;
			controller: PrimaryBackfillController;
		}> = [];
		for (const [index, key] of keys.entries()) {
			if (!result[index]) {
				missingItems.push({
					index,
					key,
					controller: this.createPrimaryBackfill(key),
				});
			}
		}

		try {
			const secondaryResults = await getStoreManyRaw<T>(
				secondary,
				missingItems.map((item) => item.key),
			);
			for (const [secondaryIndex, item] of missingItems.entries()) {
				const { index, key, controller } = item;
				const secondaryResult = secondaryResults[secondaryIndex];
				if (secondaryResult && secondaryResult.value !== undefined) {
					result[index] = secondaryResult;
					// Emit cache hit for secondary store
					this.emit(CacheableEvents.CACHE_HIT, {
						key,
						value: secondaryResult.value,
						store: "secondary",
					});

					const ttl = toPublicTtl(this.getBackfillTtl(secondaryResult.expires));
					const setItem = { key, value: secondaryResult.value, ttl };
					await this.runPrimaryBackfill(controller, primary, setItem);
				} else {
					// Emit cache miss for secondary store
					this.emit(CacheableEvents.CACHE_MISS, {
						key,
						store: "secondary",
					});
				}
			}
		} finally {
			for (const { controller } of missingItems) {
				this.discardPrimaryBackfill(controller);
			}
		}
	}

	/**
	 * Processes missing keys from secondary store for getManyRaw operation in non-blocking mode
	 * Non-blocking mode means we don't wait for secondary operations that update primary store
	 * @param secondary - the secondary store to use
	 * @param keys - The original array of keys requested
	 * @param result - The result array from primary store (will be modified)
	 * @returns Deferred primary backfills, keyed by their result index
	 */
	private async processSecondaryForGetManyRawNonBlocking<T>(
		primary: Keyv,
		secondary: Keyv,
		keys: string[],
		result: Array<StoredDataRaw<T>>,
	): Promise<
		Array<{
			index: number;
			backfill: () => void;
			discard: () => void;
		}>
	> {
		const missingItems: Array<{
			index: number;
			key: string;
			controller: PrimaryBackfillController;
		}> = [];
		for (const [index, key] of keys.entries()) {
			if (!result[index]) {
				missingItems.push({
					index,
					key,
					controller: this.createPrimaryBackfill(key),
				});
			}
		}

		let secondaryResults: Array<StoredDataRaw<T>>;
		try {
			secondaryResults = await getStoreManyRaw<T>(
				secondary,
				missingItems.map((item) => item.key),
			);
		} catch (error: unknown) {
			for (const { controller } of missingItems) {
				this.discardPrimaryBackfill(controller);
			}
			throw error;
		}

		const primaryBackfills: Array<{
			index: number;
			backfill: () => void;
			discard: () => void;
		}> = [];
		for (const [secondaryIndex, item] of missingItems.entries()) {
			const { index, key, controller } = item;
			const secondaryResult = secondaryResults[secondaryIndex];
			if (secondaryResult && secondaryResult.value !== undefined) {
				result[index] = secondaryResult;
				this.emit(CacheableEvents.CACHE_HIT, {
					key,
					value: secondaryResult.value,
					store: "secondary",
				});

				const ttl = toPublicTtl(this.getBackfillTtl(secondaryResult.expires));
				const setItem = { key, value: secondaryResult.value, ttl };
				const backfill = () => {
					this.startPrimaryBackfill(controller, primary, setItem);
				};
				const discard = () => {
					this.discardPrimaryBackfill(controller);
				};
				primaryBackfills.push({ index, backfill, discard });
			} else {
				this.discardPrimaryBackfill(controller);
				this.emit(CacheableEvents.CACHE_MISS, {
					key,
					store: "secondary",
				});
			}
		}

		return primaryBackfills;
	}

	/**
	 * Sets the default ttl. A ttl of zero or less, or `NaN`, does not change the default.
	 * @param {CacheableTtl} ttl The default ttl
	 * @returns {CacheableWarning | undefined} The warning for the `warn` event, if the ttl is not correct
	 */
	private setTtl(ttl: CacheableTtl): CacheableWarning | undefined {
		if (ttl === undefined || ttl === null || ttl === Number.POSITIVE_INFINITY) {
			this._ttl = undefined;
			return undefined;
		}

		if (isInvalidDefaultTtl(ttl)) {
			return {
				message: `The default ttl must be more than zero. The cache ignored the value ${ttl}.`,
				ttl,
			};
		}

		this._ttl = ttl;
		return undefined;
	}

	private setMaxTtl(maxTtl: number | string | undefined): void {
		this._maxTtl =
			maxTtl === undefined || isInvalidDefaultTtl(maxTtl) ? undefined : maxTtl;
	}

	/**
	 * Fails if a ttl from the caller is not correct. A ttl that the caller omitted is correct.
	 * @param {TtlInput} ttl The ttl from the caller
	 * @throws {TypeError} If the ttl of a store is `NaN`
	 */
	private assertTtl(ttl: TtlInput): void {
		for (const store of ["primary", "secondary"] as const) {
			const storeTtl = selectStoreTtl(ttl, store);
			if (storeTtl !== omittedTtl) {
				resolveTtl(storeTtl);
			}
		}
	}

	/**
	 * Gives the ttl of a value when the caller omits it: the default of the store, or the default of
	 * this instance.
	 * @param {Keyv} keyv The store
	 * @returns {number} The ttl in milliseconds, or `Infinity` for no expiration time
	 */
	private resolveDefaultTtl(keyv: Keyv): number {
		const storeTtl = keyv.ttl as number;
		return storeTtl > 0 ? storeTtl : resolveTtl(this._ttl);
	}

	/**
	 * Resolves the ttl of one store: the ttl from the caller, or the default if the caller omits it.
	 * @param {TtlInput} ttl The ttl from the caller
	 * @param {Keyv} keyv The store
	 * @param {"primary" | "secondary"} store The field of a per-store object
	 * @returns {number} The ttl in milliseconds, or `Infinity` for no expiration time
	 */
	private resolveStoreTtl(
		ttl: TtlInput,
		keyv: Keyv,
		store: "primary" | "secondary",
	): number {
		const storeTtl = selectStoreTtl(ttl, store);
		return storeTtl === omittedTtl
			? this.resolveDefaultTtl(keyv)
			: resolveTtl(storeTtl);
	}

	/**
	 * Resolves the ttl of each store: the ttl from the caller, or the default if the caller omits it.
	 * `maxTtl` limits the result.
	 * @param {TtlInput} ttl The ttl from the caller. A scalar applies to each store.
	 * @returns {StoreTtls} The ttl of each store. `secondary` is `undefined` without a secondary store.
	 */
	private resolveTtls(ttl: TtlInput): StoreTtls {
		const maxTtl = resolveTtl(this._maxTtl);
		const resolveStore = (keyv: Keyv, store: "primary" | "secondary") =>
			Math.min(this.resolveStoreTtl(ttl, keyv, store), maxTtl);

		return {
			primary: resolveStore(this._primary, "primary"),
			secondary: this._secondary
				? resolveStore(this._secondary, "secondary")
				: undefined,
		};
	}
}

export {
	CacheableMemory,
	type CacheableMemoryOptions,
	createKeyv,
	KeyvCacheableMemory,
	type KeyvCacheableMemoryOptions,
} from "@cacheable/memory";
export {
	type CacheableItem,
	CacheTags,
	type CacheTagsOptions,
	calculateTtlFromExpiration,
	type GetOrSetKey,
	type GetOrSetOptions,
	getCascadingTtl,
	getOrSet,
	HashAlgorithm,
	hash,
	type KeyTagEntry,
	type SetKeyTagsOptions,
	Stats as CacheableStats,
	shorthandToMilliseconds,
	shorthandToTime,
	type WrapOptions,
	type WrapSyncOptions,
	wrap,
	wrapSync,
} from "@cacheable/utils";
export {
	Keyv,
	type KeyvBridgeStore,
	KeyvHooks,
	type KeyvOptions,
	type KeyvStorageAdapter,
	type KeyvStoreAdapter,
} from "keyv";
export { CacheableEvents, CacheableHooks } from "./enums.js";
export {
	CacheableSync,
	CacheableSyncEvents,
	type CacheableSyncItem,
	type CacheableSyncOptions,
} from "./sync.js";
export type {
	CacheableAfterGetItem,
	CacheableAfterGetManyItem,
	CacheableHookItem,
	CacheableOptions,
	CacheableSecondarySetsPrimaryItem,
	CacheableSetItem,
	CacheableStore,
	CacheableTtl,
	CacheableWarning,
	GetOptions,
	GetOrSetFunctionOptions,
	PerStoreTtl,
	SetOptions,
	StoredDataRaw,
	WrapFunctionOptions,
} from "./types.js";
