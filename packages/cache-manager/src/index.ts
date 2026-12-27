import EventEmitter from "node:events";
import {
	coalesceAsync,
	isObject,
	lessThan as lt,
	runIfFn,
} from "@cacheable/utils";
import { Keyv, type KeyvValue } from "keyv";
import { type WrapScope, WrapWrites } from "./wrap-writes.js";

type StoredDataRaw<T> = KeyvValue<T> | undefined;

// Keyv before version 5.5.0 has no `getRaw()`. It reads the stored entry with the `raw` option.
type LegacyKeyv = {
	get: <T>(key: string, options: { raw: true }) => Promise<StoredDataRaw<T>>;
};

// The user makes each store, so its Keyv version can be different from the version here.
const getRaw = async <T>(
	store: Keyv,
	key: string,
): Promise<StoredDataRaw<T>> =>
	typeof store.getRaw === "function"
		? (store.getRaw<T>(key) as Promise<StoredDataRaw<T>>)
		: (store as unknown as LegacyKeyv).get<T>(key, { raw: true });

const _storeLabel = (i: number) => (i === 0 ? "primary" : `secondary:${i - 1}`);

// Keyv 6 throws the error of a store operation when the Keyv instance has no `error` listener.
// This listener keeps a store failure away from the caller, as in version 7.
const storesWithListener = new WeakSet<Keyv>();
const addErrorListener = (store: Keyv) => {
	if (storesWithListener.has(store)) {
		return;
	}

	storesWithListener.add(store);
	store.on("error", () => {});
};

// Keyv 6 gives no expiry to an entry that has a TTL below zero.
// Version 7 expired such an entry immediately. The cache deletes the key to keep that result.
const isExpiredTtl = (ttl?: number) => typeof ttl === "number" && ttl < 0;

// With `nonBlocking`, the caller does not wait for the store writes.
// `allSettled()` never rejects, so a write that fails cannot stop the process.
const settle = (operations: Array<Promise<unknown>>) => {
	void Promise.allSettled(operations);
};

export type CreateCacheOptions = {
	stores?: Keyv[];
	ttl?: number;
	refreshThreshold?: number;
	refreshAllStores?: boolean;
	preventStaleWrapWrites?: boolean;
	nonBlocking?: boolean;
	cacheId?: string;
};

type WrapOptions<T> = {
	ttl?: number | ((value: T) => number);
	refreshThreshold?: number | ((value: T) => number);
};

type WrapOptionsRaw<T> = WrapOptions<T> & {
	raw: true;
};

export type Cache = {
	get: <T>(key: string) => Promise<T | undefined>;
	mget: <T>(keys: string[]) => Promise<Array<T | undefined>>;
	ttl: (key: string) => Promise<number | undefined>;
	set: <T>(key: string, value: T, ttl?: number) => Promise<T>;
	mset: <T>(
		list: Array<{
			key: string;
			value: T;
			ttl?: number;
		}>,
	) => Promise<
		Array<{
			key: string;
			value: T;
			ttl?: number;
		}>
	>;
	del: (key: string) => Promise<boolean>;
	mdel: (keys: string[]) => Promise<boolean>;
	clear: () => Promise<boolean>;
	on: <E extends keyof Events>(event: E, listener: Events[E]) => EventEmitter;
	off: <E extends keyof Events>(event: E, listener: Events[E]) => EventEmitter;
	disconnect: () => Promise<undefined>;
	cacheId: () => string;
	stores: Keyv[];
	wrap<T>(
		key: string,
		fnc: () => T | Promise<T>,
		ttl?: number | ((value: T) => number),
		refreshThreshold?: number | ((value: T) => number),
	): Promise<T>;
	wrap<T>(
		key: string,
		fnc: () => T | Promise<T>,
		options: WrapOptions<T>,
	): Promise<T>;
	wrap<T>(
		key: string,
		fnc: () => T | Promise<T>,
		options: WrapOptionsRaw<T>,
	): Promise<StoredDataRaw<T>>;
};

export type Events = {
	get: <T>(data: { key: string; value?: T; error?: unknown }) => void;
	mget: <T>(data: { keys: string[]; value?: T[]; error?: unknown }) => void;
	set: <T>(data: { key: string; value: T; error?: unknown }) => void;
	mset: <T>(data: {
		list: Array<{ key: string; value: T; ttl?: number }>;
		error?: unknown;
	}) => void;
	del: (data: { key: string; error?: unknown }) => void;
	mdel: (data: { keys: string[]; error?: unknown }) => void;
	clear: (error?: unknown) => void;
	refresh: <T>(data: { key: string; value: T; error?: unknown }) => void;
};

export const createCache = (options?: CreateCacheOptions): Cache => {
	const eventEmitter = new EventEmitter();
	const keyv = new Keyv({ serialization: false });
	const stores = options?.stores?.length ? options.stores : [keyv];
	for (const store of stores) {
		addErrorListener(store);
	}

	const nonBlocking = options?.nonBlocking ?? false;
	const _cacheId = options?.cacheId ?? Math.random().toString(36).slice(2);
	const writes = options?.preventStaleWrapWrites
		? new Map<string, WrapWrites>()
		: undefined;

	const writesFor = (key: string) => {
		if (!writes) return undefined;
		let state = writes.get(key);
		if (!state) {
			state = new WrapWrites(() => writes.delete(key));
			writes.set(key, state);
		}
		return state;
	};

	const mutate = <T>(key: string, value: T, operation: () => Promise<T>) => {
		const state = writesFor(key);
		if (!state) return operation();
		const done = state.mutate(operation);
		return nonBlocking ? Promise.resolve(value) : done;
	};

	const waitForWrites = async (operations: Array<Promise<unknown>>) => {
		if (!writes) {
			await Promise.all(operations);
			return;
		}

		// Another tier can still write after the first store fails.
		const results = await Promise.allSettled(operations);
		for (const result of results) {
			if (result.status === "rejected") throw result.reason;
		}
	};

	const get = async <T>(key: string): Promise<T | undefined> => {
		// biome-ignore lint/suspicious/noImplicitAnyLet: need to fix
		let result;

		if (nonBlocking) {
			try {
				result = await Promise.race(
					stores.map(async (store) => store.get<T>(key)),
				);
				if (result === undefined) {
					return undefined;
				}
			} catch (error) {
				eventEmitter.emit("get", { key, error });
			}
		} else {
			for (let i = 0; i < stores.length; i++) {
				const store = stores[i];
				try {
					const cacheValue = await store.get<T>(key);
					if (cacheValue !== undefined) {
						result = cacheValue;
						eventEmitter.emit("get", {
							key,
							value: result,
							store: _storeLabel(i),
						});
						break;
					}
				} catch (error) {
					eventEmitter.emit("get", { key, error, store: _storeLabel(i) });
				}
			}
		}

		return result as T;
	};

	const mget = async <T>(keys: string[]): Promise<Array<T | undefined>> => {
		let result: Array<T | undefined> = keys.map(() => undefined);

		if (nonBlocking) {
			try {
				result = await Promise.race(
					stores.map(async (store) => store.getMany(keys)),
				);
			} catch (error) {
				eventEmitter.emit("mget", { keys, error });
			}
		} else {
			for (const store of stores) {
				try {
					const missingValues = result
						.map((value, index) =>
							value === undefined
								? { originalIndex: index, key: keys[index] }
								: undefined,
						)
						.filter((v) => v !== undefined);
					if (missingValues.length === 0) {
						break;
					}

					const missingKeys = missingValues.map((v) => v.key);
					const cacheValue = await store.getMany<T>(missingKeys);
					for (const [index, value] of cacheValue.entries()) {
						if (value === undefined) {
							continue;
						}

						const { originalIndex } = missingValues[index];
						result[originalIndex] = value;
					}
				} catch (error) {
					eventEmitter.emit("mget", { keys, error });
				}
			}
		}

		eventEmitter.emit("mget", { keys, values: result });

		return result;
	};

	const ttl = async (key: string): Promise<number | undefined> => {
		// biome-ignore lint/suspicious/noImplicitAnyLet: need to fix
		let result;

		if (nonBlocking) {
			try {
				result = await Promise.race(
					stores.map(async (store) => getRaw(store, key)),
				);
				if (result === undefined) {
					return undefined;
				}
			} catch (error) {
				eventEmitter.emit("ttl", { key, error });
			}
		} else {
			for (const store of stores) {
				try {
					const cacheValue = await getRaw(store, key);
					if (cacheValue !== undefined) {
						result = cacheValue;
						eventEmitter.emit("ttl", { key, value: result });
						break;
					}
				} catch (error) {
					eventEmitter.emit("ttl", { key, error });
				}
			}
		}

		if (result?.expires) {
			return result.expires;
		}

		return undefined;
	};

	const set = async <T>(
		stores: Keyv[],
		key: string,
		value: T,
		ttl?: number,
	): Promise<T> => {
		try {
			const storeTtl = ttl ?? options?.ttl;
			const promises = stores.map(async (store, i) => {
				await (isExpiredTtl(storeTtl)
					? store.delete(key)
					: store.set(key, value, storeTtl));
				eventEmitter.emit("set", { key, value, store: _storeLabel(i) });
			});

			if (nonBlocking && !writes) {
				settle(promises);
				eventEmitter.emit("set", { key, value });
				return value;
			}

			await waitForWrites(promises);
			eventEmitter.emit("set", { key, value });
			return value;
		} catch (error) {
			eventEmitter.emit("set", { key, value, error });
			return Promise.reject(error);
		}
	};

	const mset = async <T>(
		stores: Keyv[],
		rawList: Array<{ key: string; value: T; ttl?: number }>,
	) => {
		const list = rawList.map(({ key, value, ttl }) => ({
			key,
			value,
			ttl: ttl ?? options?.ttl,
		}));
		const liveList = list.filter(({ ttl }) => !isExpiredTtl(ttl));
		// The last entry of a key gives the result for that key.
		const lastTtls = new Map(list.map(({ key, ttl }) => [key, ttl]));
		const expiredKeys = [...lastTtls.keys()].filter((key) =>
			isExpiredTtl(lastTtls.get(key)),
		);
		try {
			const promises = stores.map(async (store) => {
				await store.setMany(liveList);
				if (expiredKeys.length > 0) {
					await store.deleteMany(expiredKeys);
				}
			});

			if (nonBlocking) {
				settle(promises);
				eventEmitter.emit("mset", { list });
				return list;
			}

			await Promise.all(promises);
			eventEmitter.emit("mset", { list });
			return list;
		} catch (error) {
			/* v8 ignore next -- @preserve */
			eventEmitter.emit("mset", { list, error });
			/* v8 ignore next -- @preserve */
			return Promise.reject(error);
		}
	};

	const del = async (key: string) => {
		try {
			const operations = stores.map(async (store) => store.delete(key));
			if (nonBlocking && !writes) {
				settle(operations);
				eventEmitter.emit("del", { key });
				return true;
			}

			await waitForWrites(operations);
			eventEmitter.emit("del", { key });
			return true;
		} catch (error) {
			eventEmitter.emit("del", { key, error });
			return Promise.reject(error);
		}
	};

	const mdel = async (keys: string[]) => {
		try {
			if (keys.length === 0) {
				eventEmitter.emit("mdel", { keys });
				return true;
			}

			const promises = stores.map(async (store) => store.deleteMany(keys));

			if (nonBlocking) {
				settle(promises);
				eventEmitter.emit("mdel", { keys });
				return true;
			}

			await Promise.all(promises);
			eventEmitter.emit("mdel", { keys });
			return true;
		} catch (error) {
			/* v8 ignore next -- @preserve */
			eventEmitter.emit("mdel", { keys, error });
			/* v8 ignore next -- @preserve */
			return Promise.reject(error);
		}
	};

	const clear = async () => {
		try {
			if (nonBlocking) {
				settle(stores.map(async (store) => store.clear()));
				eventEmitter.emit("clear");
				return true;
			}

			await Promise.all(stores.map(async (store) => store.clear()));
			eventEmitter.emit("clear");
			return true;
		} catch (error) {
			eventEmitter.emit("clear", error);
			return Promise.reject(error);
		}
	};

	const wrap = async <T>(
		key: string,
		fnc: () => T | Promise<T>,
		ttlOrOptions?: number | ((value: T) => number) | Partial<WrapOptionsRaw<T>>,
		refreshThresholdParameter?: number | ((value: T) => number),
	): Promise<T | StoredDataRaw<T>> => {
		const { ttl, refreshThreshold, raw } = isObject(ttlOrOptions)
			? ttlOrOptions
			: { ttl: ttlOrOptions, refreshThreshold: refreshThresholdParameter };

		// Concurrent callers share this operation, so it always gives the full entry.
		const read = async (scope?: WrapScope): Promise<KeyvValue<T>> => {
			let value: T | undefined;
			let rawData: StoredDataRaw<T> | undefined;
			let i = 0;
			let remainingTtl: number | undefined;
			const resolveTtl = (result: T) => runIfFn(ttl, result) ?? options?.ttl;
			const fill = (targets: Keyv[], value: T, ttl?: number) => {
				const write = () => set(targets, key, value, ttl);
				return scope ? scope.write(write) : write().then(() => true);
			};

			for (; i < stores.length; i++) {
				try {
					const data = await getRaw<T>(stores[i], key);
					if (data !== undefined) {
						value = data.value;
						rawData = data;
						if (typeof data.expires === "number") {
							remainingTtl = Math.max(0, data.expires - Date.now());
						}

						break;
					}
				} catch {
					//
				}
			}

			if (value === undefined) {
				const result = await fnc();
				// biome-ignore lint/style/noNonNullAssertion: need to fix
				const ttl = resolveTtl(result)!;
				const done = fill(stores, result, ttl);
				if (!scope || !nonBlocking) await done;
				return { value: result, expires: Date.now() + ttl };
			}

			const shouldRefresh = lt(
				remainingTtl,
				runIfFn(refreshThreshold, value) ?? options?.refreshThreshold,
			);

			if (shouldRefresh) {
				const refresh = async () => {
					try {
						const result = scope
							? await fnc()
							: await coalesceAsync(`+++${_cacheId}__${key}`, fnc);
						const saved = await fill(
							options?.refreshAllStores ? stores : stores.slice(0, i + 1),
							result,
							resolveTtl(result),
						);
						if (saved) eventEmitter.emit("refresh", { key, value: result });
					} catch (error) {
						eventEmitter.emit("refresh", { key, value, error });
					}
				};
				if (scope) void scope.refresh(refresh);
				else void refresh();
			}

			if (!shouldRefresh && i > 0) {
				const done = fill(stores.slice(0, i), value, resolveTtl(value));
				if (!scope || !nonBlocking) await done;
			}

			return rawData as KeyvValue<T>;
		};
		const state = writesFor(key);
		const entry = await (state
			? state.wrap(read)
			: coalesceAsync(`${_cacheId}::${key}`, read));
		return raw ? entry : entry.value;
	};

	const on = <E extends keyof Events>(event: E, listener: Events[E]) =>
		eventEmitter.addListener(event, listener);

	/* v8 ignore next -- @preserve */
	const off = <E extends keyof Events>(event: E, listener: Events[E]) =>
		eventEmitter.removeListener(event, listener);

	const disconnect = async () => {
		try {
			await Promise.all(stores.map(async (store) => store.disconnect()));
		} catch (error) {
			return Promise.reject(error);
		}
	};

	const cacheId = () => _cacheId;

	return {
		get,
		mget,
		ttl,
		set: async <T>(key: string, value: T, ttl?: number) =>
			mutate(key, value, () => set(stores, key, value, ttl)),
		mset: async <T>(list: Array<{ key: string; value: T; ttl?: number }>) =>
			mset(stores, list),
		del: (key) => mutate(key, true, () => del(key)),
		mdel,
		clear,
		wrap,
		on,
		off,
		disconnect,
		cacheId,
		stores,
	};
};

export { type CacheManagerStore, KeyvAdapter } from "./keyv-adapter.js";
