import { Hookified } from "hookified";
import {
	Keyv,
	type KeyvStorageAdapter,
	type KeyvStorageCapability,
	type KeyvStorageEntry,
	type KeyvStorageGetResult,
	keyvStorageCapability,
} from "keyv";
import {
	CacheableMemory,
	type CacheableMemoryHookItem,
	type CacheableMemoryOptions,
} from "./index.js";
import { isInvalidDefaultTtl } from "./memory-ttl.js";

export type KeyvCacheableMemoryOptions = CacheableMemoryOptions & {
	namespace?: string;
};

export class KeyvCacheableMemory
	extends Hookified
	implements KeyvStorageAdapter
{
	opts: CacheableMemoryOptions = {
		useClone: true,
		lruSize: 0,
		checkInterval: 0,
	};

	private readonly _defaultCache: CacheableMemory;
	private readonly _nCache = new Map<string, CacheableMemory>();
	private _namespace?: string;

	constructor(options?: KeyvCacheableMemoryOptions) {
		super({ throwOnEmptyListeners: false });
		if (options) {
			this.opts = options;
		}

		this._defaultCache = this.createCache(options);
		if (options?.namespace) {
			this._namespace = options.namespace;
			this._nCache.set(this._namespace, this.createNamespaceCache(options));
		}
	}

	/**
	 * Keyv 6 reads this property. The `expires` capability tells Keyv to use this adapter
	 * directly and to give an absolute expiry time to `set()` and `setMany()`.
	 */
	public get capabilities(): KeyvStorageCapability {
		return keyvStorageCapability(this);
	}

	get namespace(): string | undefined {
		return this._namespace;
	}

	set namespace(value: string | undefined) {
		this._namespace = value;
	}

	public get store(): CacheableMemory {
		return this.getStore(this._namespace);
	}

	async get<Value>(key: string): Promise<KeyvStorageGetResult<Value>> {
		return this.getStore(this._namespace).get<KeyvStorageGetResult<Value>>(key);
	}

	async getMany<Value>(
		keys: string[],
	): Promise<Array<KeyvStorageGetResult<Value | undefined>>> {
		return this.getStore(this._namespace).getMany<
			KeyvStorageGetResult<Value | undefined>
		>(keys);
	}

	/**
	 * Sets a value in the store of the current namespace.
	 * @param {string} key The key
	 * @param {unknown} value The value
	 * @param {number} [expires] The absolute expiry time in milliseconds since the Unix epoch.
	 * If it is `undefined`, the store uses its default `ttl`.
	 * @returns {Promise<boolean>} Always `true`
	 */
	async set(key: string, value: unknown, expires?: number): Promise<boolean> {
		const store = this.getStore(this._namespace);
		if (expires === undefined) {
			store.set(key, value);
		} else {
			store.set(key, value, { expire: expires });
		}

		return true;
	}

	async setMany<Value>(values: KeyvStorageEntry<Value>[]): Promise<boolean[]> {
		this.getStore(this._namespace).setMany(
			values.map(
				({ key, value, expires }): CacheableMemoryHookItem =>
					expires === undefined
						? { key, value }
						: { key, value, ttl: { expire: expires } },
			),
		);
		return values.map(() => true);
	}

	/**
	 * Deletes a key from the store of the current namespace.
	 * @param {string} key The key
	 * @returns {Promise<boolean>} Always `true`. The result does not show if the key was in the store.
	 */
	async delete(key: string): Promise<boolean> {
		this.getStore(this._namespace).delete(key);
		return true;
	}

	/**
	 * Deletes many keys from the store of the current namespace.
	 * @param {string[]} keys The keys
	 * @returns {Promise<boolean[]>} `true` for each key. The result does not show if a key was in the store.
	 */
	async deleteMany(keys: string[]): Promise<boolean[]> {
		this.getStore(this._namespace).deleteMany(keys);
		return keys.map(() => true);
	}

	async clear(): Promise<void> {
		this.getStore(this._namespace).clear();
	}

	async has(key: string): Promise<boolean> {
		return this.getStore(this._namespace).has(key);
	}

	async hasMany(keys: string[]): Promise<boolean[]> {
		return this.getStore(this._namespace).hasMany(keys);
	}

	public getStore(namespace?: string): CacheableMemory {
		if (!namespace) {
			return this._defaultCache;
		}

		let cache = this._nCache.get(namespace);
		if (!cache) {
			cache = this.createNamespaceCache(this.opts);
			this._nCache.set(namespace, cache);
		}

		return cache;
	}

	/**
	 * Makes the `CacheableMemory` of a namespace. The constructor of this adapter gave the options to the
	 * default cache first, and that cache emits the `warn` event for a `ttl` that is not valid. This
	 * function removes that `ttl`, thus the adapter does not emit the event again.
	 */
	private createNamespaceCache(options: CacheableMemoryOptions) {
		const { ttl } = options;
		return this.createCache(
			ttl !== undefined && ttl !== null && isInvalidDefaultTtl(ttl)
				? { ...options, ttl: undefined }
				: options,
		);
	}

	/**
	 * Makes one `CacheableMemory` and sends its `error` and `warn` events to the listeners of this adapter.
	 */
	private createCache(options?: CacheableMemoryOptions): CacheableMemory {
		const cache = new CacheableMemory(options);
		cache.on("error", (error) => {
			this.emit("error", error);
		});
		cache.on("warn", (warning) => {
			this.emit("warn", warning);
		});
		return cache;
	}
}

/**
 * Creates a new Keyv instance with a new KeyvCacheableMemory store. This also sets `serialization` to `false` on the Keyv instance for optimization.
 * The Keyv instance emits the `warn` event of the store.
 * @param options
 * @returns
 */
export function createKeyv(options?: KeyvCacheableMemoryOptions): Keyv {
	const store = new KeyvCacheableMemory(options);
	const namespace = options?.namespace;

	let ttl: number | undefined;
	if (
		typeof options?.ttl === "number" &&
		Number.isInteger(options.ttl) &&
		options.ttl > 0
	) {
		ttl = options.ttl;
	}

	// The store is in memory. Thus Keyv does not need to serialize the values.
	const keyv = new Keyv({ store, namespace, ttl, serialization: false });
	store.on("warn", (warning) => {
		keyv.emit("warn", warning);
	});
	return keyv;
}
