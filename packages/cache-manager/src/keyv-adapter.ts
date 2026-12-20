import { Hookified } from "hookified";
import {
	type KeyvStorageAdapter,
	type KeyvStorageCapability,
	type KeyvStorageEntry,
	type KeyvStorageGetResult,
	keyvStorageCapability,
} from "keyv";

export type CacheManagerStore = {
	name: string;
	isCacheable?: (value: unknown) => boolean;
	// biome-ignore lint/suspicious/noExplicitAny: type format
	get(key: string): Promise<any>;
	mget(...keys: string[]): Promise<unknown[]>;
	// biome-ignore lint/suspicious/noExplicitAny: type format
	set(key: string, value: any, ttl?: number): Promise<any>;
	// biome-ignore lint/suspicious/noExplicitAny: type format
	mset(data: Record<string, any>, ttl?: number): Promise<void>;
	del(key: string): Promise<void>;
	mdel(...keys: string[]): Promise<void>;
	ttl(key: string, ttl?: number): Promise<number>;
	keys(): Promise<string[]>;
	reset?(): Promise<void>;
	// biome-ignore lint/suspicious/noExplicitAny: type format
	on?(event: string, listener: (...arguments_: any[]) => void): void;
	disconnect?(): Promise<void>;
};

/**
 * A Keyv 6 storage adapter for a legacy `cache-manager` store.
 * Keyv gives the namespace to the adapter. The adapter adds it to each key as `namespace:key`.
 */
export class KeyvAdapter extends Hookified implements KeyvStorageAdapter {
	namespace?: string | undefined;
	private readonly _cache: CacheManagerStore;
	private readonly _forwardedEvents = new Set<string | symbol>();
	constructor(store: CacheManagerStore) {
		super();
		this._cache = store;
	}

	// This getter tells Keyv 6 that `set()` takes an absolute expiry time.
	get capabilities(): KeyvStorageCapability {
		return keyvStorageCapability(this);
	}

	async get<T>(key: string): Promise<KeyvStorageGetResult<T>> {
		const value = await this._cache.get(this.keyOf(key));
		if (value !== undefined && value !== null) {
			return value;
		}

		return undefined;
	}

	/**
	 * Sets a value in the legacy store.
	 * @param {string} key The key
	 * @param {unknown} value The value
	 * @param {number} [expires] The absolute expiry time in milliseconds since the Unix epoch.
	 * The adapter gives the time that remains to the legacy store as the TTL.
	 * @returns {Promise<boolean>} Always `true`
	 */
	async set(key: string, value: unknown, expires?: number): Promise<boolean> {
		if (expires === undefined) {
			await this._cache.set(this.keyOf(key), value);
			return true;
		}

		const ttl = expires - Date.now();
		if (ttl > 0) {
			await this._cache.set(this.keyOf(key), value, ttl);
		} else {
			// The entry is expired. A legacy store can read a TTL of zero or less as no expiry.
			await this._cache.del(this.keyOf(key));
		}

		return true;
	}

	async setMany<T>(values: Array<KeyvStorageEntry<T>>): Promise<boolean[]> {
		return Promise.all(
			values.map(async ({ key, value, expires }) =>
				this.set(key, value, expires),
			),
		);
	}

	async delete(key: string): Promise<boolean> {
		await this._cache.del(this.keyOf(key));
		return true;
	}

	async clear(): Promise<void> {
		return this._cache.reset?.();
	}

	async has(key: string): Promise<boolean> {
		const result = await this._cache.get(this.keyOf(key));
		if (result) {
			return true;
		}

		return false;
	}

	async hasMany(keys: string[]): Promise<boolean[]> {
		const values = await this._cache.mget(
			...keys.map((key) => this.keyOf(key)),
		);
		return values.map(Boolean);
	}

	async getMany<T>(
		keys: string[],
	): Promise<Array<KeyvStorageGetResult<T | undefined>>> {
		return this._cache
			.mget(...keys.map((key) => this.keyOf(key)))
			.then((values) =>
				values.map((value) => value as KeyvStorageGetResult<T | undefined>),
			);
	}

	async deleteMany(keys: string[]): Promise<boolean[]> {
		await this._cache.mdel(...keys.map((key) => this.keyOf(key)));
		return keys.map(() => true);
	}

	// Keyv adds its `error` listener with this function.
	// The adapter emits each event of the legacy store again, thus `off()` and `once()` operate.
	// biome-ignore lint/suspicious/noExplicitAny: type format
	on(event: string | symbol, listener: (...arguments_: any[]) => void): this {
		if (!this._forwardedEvents.has(event)) {
			this._forwardedEvents.add(event);
			this._cache.on?.(event as string, (...arguments_) => {
				this.emit(event, ...arguments_);
			});
		}

		super.on(event, listener);

		return this;
	}

	async disconnect(): Promise<void> {
		await this._cache.disconnect?.();
	}

	private keyOf(key: string): string {
		return this.namespace ? `${this.namespace}:${key}` : key;
	}
}
