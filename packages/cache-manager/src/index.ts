import EventEmitter from "node:events";
import {
	coalesceAsync,
	isObject,
	lessThan as lt,
	runIfFn,
} from "@cacheable/utils";
import { Keyv, type KeyvValue } from "keyv";
import {
	type CacheTtl,
	isExpiredTtl,
	omittedTtl,
	resolveTtl,
	type TtlInput,
	toCopyTtl,
	toExpires,
	toStoreTtl,
} from "./ttl.js";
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

// With `nonBlocking`, the caller does not wait for the store writes.
// `allSettled()` never rejects, so a write that fails cannot stop the process.
const settle = (operations: Array<Promise<unknown>>) => {
	void Promise.allSettled(operations);
};

export type CreateCacheOptions = {
	stores?: Keyv[];
	ttl?: number | null;
	refreshThreshold?: number;
	refreshAllStores?: boolean;
	preventStaleWrapWrites?: boolean;
	nonBlocking?: boolean;
	cacheId?: string;
};

type WrapOptions<T> = {
	ttl?: CacheTtl | ((value: T) => CacheTtl);
	refreshThreshold?: number | ((value: T) => number);
};

type WrapOptionsRaw<T> = WrapOptions<T> & {
	raw: true;
};

type CacheEntry<T> = { key: string; value: T; ttl?: CacheTtl };

export type Cache = {
	get: <T>(key: string) => Promise<T | undefined>;
	mget: <T>(keys: string[]) => Promise<Array<T | undefined>>;
	ttl: (key: string) => Promise<number | undefined>;
	set: <T>(key: string, value: T, ttl?: CacheTtl) => Promise<T>;
	mset: <T>(list: Array<CacheEntry<T>>) => Promise<Array<CacheEntry<T>>>;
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
		ttl?: CacheTtl | ((value: T) => CacheTtl),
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
	mset: <T>(data: { list: Array<CacheEntry<T>>; error?: unknown }) => void;
	del: (data: { key: string; error?: unknown }) => void;
	mdel: (data: { keys: string[]; error?: unknown }) => void;
	clear: (error?: unknown) => void;
	refresh: <T>(data: { key: string; value: T; error?: unknown }) => void;
	/** The cache ignored a default ttl that is not valid. */
	warn: (data: { message: string; ttl: unknown }) => void;
};

export const createCache = (options?: CreateCacheOptions): Cache => {
	const eventEmitter = new EventEmitter();
	const keyv = new Keyv({ serialization: false });
	const stores = options?.stores?.length ? options.stores : [keyv];
	for (const store of stores) {
		addErrorListener(store);
	}

	let defaultTtl = options?.ttl ?? undefined;
	if (defaultTtl !== undefined && !(defaultTtl > 0)) {
		const warning = {
			message: `The default ttl must be more than zero. The cache ignored the value ${defaultTtl}.`,
			ttl: defaultTtl,
		};
		defaultTtl = undefined;
		// The caller can add a listener only after this function returns.
		queueMicrotask(() => eventEmitter.emit("warn", warning));
	} else if (defaultTtl === Number.POSITIVE_INFINITY) {
		defaultTtl = undefined;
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
		ttl: number | undefined,
		remainingTtl?: number,
	): Promise<T> => {
		try {
			const promises = stores.map(async (store, i) => {
				// Only a copy from a lower store has `remainingTtl`.
				const storeTtl =
					remainingTtl === undefined
						? ttl
						: toCopyTtl(ttl, remainingTtl, store);
				await (isExpiredTtl(storeTtl)
					? store.delete(key)
					: store.set(key, value, toStoreTtl(storeTtl, store)));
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

	const mset = async <T>(stores: Keyv[], rawList: Array<CacheEntry<T>>) => {
		// A ttl that is `NaN` must fail before the first change. The last entry of a key wins.
		const entries = new Map(
			rawList.map((entry) => {
				const { key, value } = entry;
				const input = "ttl" in entry ? entry.ttl : omittedTtl;
				return [key, { key, value, ttl: resolveTtl(input, defaultTtl) }];
			}),
		);
		// `ttl` is not in an entry when no ttl applies. An explicit `undefined` or `null` stays.
		const inherited = defaultTtl === undefined ? {} : { ttl: defaultTtl };
		const list = rawList.map((entry): CacheEntry<T> => {
			const { key, value } = entry;
			return {
				key,
				value,
				...("ttl" in entry ? { ttl: entry.ttl } : inherited),
			};
		});
		const liveEntries = [...entries.values()].filter(
			({ ttl }) => !isExpiredTtl(ttl),
		);
		const expiredKeys = [...entries.values()]
			.filter(({ ttl }) => isExpiredTtl(ttl))
			.map(({ key }) => key);
		try {
			const promises = stores.map(async (store) => {
				await store.setMany(
					liveEntries.map((entry) => ({
						...entry,
						ttl: toStoreTtl(entry.ttl, store),
					})),
				);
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
		// The length of a rest parameter shows if the caller omitted the ttl.
		...rest: [
			ttlOrOptions?:
				| CacheTtl
				| ((value: T) => CacheTtl)
				| Partial<WrapOptionsRaw<T>>,
			refreshThreshold?: number | ((value: T) => number),
		]
	): Promise<T | StoredDataRaw<T>> => {
		const [ttlOrOptions, refreshThresholdParameter] = rest;
		const { ttl, refreshThreshold, raw } = isObject(ttlOrOptions)
			? ttlOrOptions
			: { ttl: ttlOrOptions, refreshThreshold: refreshThresholdParameter };
		const hasTtl = isObject(ttlOrOptions)
			? "ttl" in ttlOrOptions
			: rest.length > 0;
		const resolveWrapTtl = (value: T) =>
			resolveTtl(hasTtl ? runIfFn(ttl, value) : omittedTtl, defaultTtl);
		if (typeof ttl !== "function") {
			// An incorrect ttl must fail before the cache calls the function.
			resolveTtl(ttl, defaultTtl);
		}

		// Concurrent callers share this operation, so it always gives the full entry.
		const read = async (scope?: WrapScope): Promise<KeyvValue<T>> => {
			let value: T | undefined;
			let rawData: StoredDataRaw<T> | undefined;
			let i = 0;
			let remainingTtl: number | undefined;
			const fill = (
				targets: Keyv[],
				value: T,
				ttl: number | undefined,
				remainingTtl?: number,
			) => {
				const write = () => set(targets, key, value, ttl, remainingTtl);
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
				const ttl = resolveWrapTtl(result);
				const done = fill(stores, result, ttl);
				if (!scope || !nonBlocking) await done;
				return {
					value: result,
					expires: toExpires(ttl ?? (stores[0].ttl || undefined)),
				};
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
						const ttl = resolveWrapTtl(result);
						// A deletion must reach each store. If not, a lower store gives the old value again.
						const allStores = options?.refreshAllStores || isExpiredTtl(ttl);
						const saved = await fill(
							allStores ? stores : stores.slice(0, i + 1),
							result,
							ttl,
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
				const done = fill(
					stores.slice(0, i),
					value,
					resolveWrapTtl(value),
					remainingTtl,
				);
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
		// The length of a rest parameter shows if the caller omitted the ttl.
		set: async <T>(key: string, value: T, ...rest: [ttl?: CacheTtl]) => {
			const input: TtlInput = rest.length > 0 ? rest[0] : omittedTtl;
			// A ttl that is `NaN` must fail before the first change.
			const ttl = resolveTtl(input, defaultTtl);
			return mutate(key, value, () => set(stores, key, value, ttl));
		},
		mset: async <T>(list: Array<CacheEntry<T>>) => mset(stores, list),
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
export type { CacheTtl } from "./ttl.js";
