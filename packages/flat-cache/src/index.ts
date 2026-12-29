import fs from "node:fs";
import path from "node:path";
import { CacheableMemory, shorthandToMilliseconds } from "cacheable";
import { parse, stringify } from "flatted";
import { Hookified } from "hookified";

export type FlatCacheOptions = {
	ttl?: number | string;
	useClone?: boolean;
	lruSize?: number;
	expirationInterval?: number;
	persistInterval?: number;
	cacheDir?: string;
	cacheId?: string;
	// biome-ignore lint/suspicious/noExplicitAny: type format
	deserialize?: (data: string) => any;
	// biome-ignore lint/suspicious/noExplicitAny: type format
	serialize?: (data: any) => string;
};

export enum FlatCacheEvents {
	SAVE = "save",
	LOAD = "load",
	DELETE = "delete",
	CLEAR = "clear",
	DESTROY = "destroy",
	ERROR = "error",
	EXPIRED = "expired",
}

/**
 * Make the ttl that tells CacheableMemory to keep an item with no expiration time, also when the cache
 * has a default ttl. The `ttl` property must be present: a missing property can select the default ttl.
 * Each write gets a new object, because a hook can change it.
 */
const noExpiry = () => ({ ttl: undefined });

/**
 * Get the default ttl for CacheableMemory. In flat-cache, a default ttl of zero is the same as no
 * default ttl, thus this function does not send the zero.
 * @param {number|string} [ttl] - The ttl from the options
 * @returns {number|string|undefined} - The default ttl, or undefined for a ttl of zero
 */
function getDefaultTtl(ttl?: number | string): number | string | undefined {
	try {
		return shorthandToMilliseconds(ttl) ? ttl : undefined;
	} catch {
		// The constructor does not throw for an incorrect string. The first write that uses it throws.
		return ttl;
	}
}

export class FlatCache extends Hookified {
	private readonly _cache = new CacheableMemory();
	private _cacheDir = ".cache";
	private _cacheId = "cache1";
	private _persistInterval = 0;
	private _persistTimer: NodeJS.Timeout | undefined;
	private _changesSinceLastSave = false;
	private readonly _parse = parse;
	private readonly _stringify = stringify;
	// The items that the user set with a ttl of 0. save() writes them with `expires: 0`.
	private readonly _noTtlItems = new WeakSet<object>();
	constructor(options?: FlatCacheOptions) {
		super({ throwOnEmptyListeners: false });
		if (options) {
			this._cache = new CacheableMemory({
				ttl: getDefaultTtl(options.ttl),
				useClone: options.useClone,
				lruSize: options.lruSize,
				checkInterval: options.expirationInterval,
			});
		}

		if (options?.cacheDir) {
			this._cacheDir = options.cacheDir;
		}

		if (options?.cacheId) {
			this._cacheId = options.cacheId;
		}

		if (options?.persistInterval) {
			this._persistInterval = options.persistInterval;
			this.startAutoPersist();
		}

		if (options?.deserialize) {
			this._parse = options.deserialize;
		}

		if (options?.serialize) {
			this._stringify = options.serialize;
		}
	}

	/**
	 * The cache object
	 * @property cache
	 * @type {CacheableMemory}
	 */
	public get cache() {
		return this._cache;
	}

	/**
	 * The cache directory
	 * @property cacheDir
	 * @type {String}
	 * @default '.cache'
	 */
	public get cacheDir() {
		return this._cacheDir;
	}

	/**
	 * Set the cache directory
	 * @property cacheDir
	 * @type {String}
	 * @default '.cache'
	 */
	public set cacheDir(value: string) {
		this._cacheDir = value;
	}

	/**
	 * The cache id
	 * @property cacheId
	 * @type {String}
	 * @default 'cache1'
	 */
	public get cacheId() {
		return this._cacheId;
	}

	/**
	 * Set the cache id
	 * @property cacheId
	 * @type {String}
	 * @default 'cache1'
	 */
	public set cacheId(value: string) {
		this._cacheId = value;
	}

	/**
	 * The flag to indicate if there are changes since the last save
	 * @property changesSinceLastSave
	 * @type {Boolean}
	 * @default false
	 */
	public get changesSinceLastSave() {
		return this._changesSinceLastSave;
	}

	/**
	 * The interval to persist the cache to disk. 0 means no timed persistence
	 * @property persistInterval
	 * @type {Number}
	 * @default 0
	 */
	public get persistInterval() {
		return this._persistInterval;
	}

	/**
	 * Set the interval to persist the cache to disk. 0 means no timed persistence
	 * @property persistInterval
	 * @type {Number}
	 * @default 0
	 */
	public set persistInterval(value: number) {
		this._persistInterval = value;
	}

	/**
	 * Load a cache identified by the given Id. If the element does not exists, then initialize an empty
	 * cache storage. If specified `cacheDir` will be used as the directory to persist the data to. If omitted
	 * then the cache module directory `.cacheDir` will be used instead
	 *
	 * @method load
	 * @param cacheId {String} the id of the cache, would also be used as the name of the file cache
	 * @param cacheDir {String} directory for the cache entry
	 */

	public load(cacheId?: string, cacheDir?: string) {
		try {
			const filePath = path.resolve(
				`${cacheDir ?? this._cacheDir}/${cacheId ?? this._cacheId}`,
			);
			this.loadFile(filePath);
			this.emit(FlatCacheEvents.LOAD);
			/* v8 ignore next -- @preserve */
		} catch (error) {
			/* v8 ignore next -- @preserve */
			this.emit(FlatCacheEvents.ERROR, error);
		}
	}

	/**
	 * Load the cache from the provided file
	 * @method loadFile
	 * @param  {String} pathToFile the path to the file containing the info for the cache
	 */
	public loadFile(pathToFile: string) {
		if (fs.existsSync(pathToFile)) {
			const data = fs.readFileSync(pathToFile, "utf8");
			// biome-ignore lint/suspicious/noExplicitAny: legacy format
			const items = this._parse(data) as any;
			// legacy array
			if (Array.isArray(items)) {
				for (const item of items) {
					if (item && typeof item === "object" && "key" in item) {
						if (item.expires) {
							this._cache.set(item.key, item.value, { expire: item.expires });
						} else if (item.expires === 0) {
							// The item was set with a ttl of 0, so do not apply the default ttl
							this.set(item.key, item.value, 0);
						} else if (item.timestamp) {
							/* v8 ignore next -- @preserve */
							this._cache.set(item.key, item.value, { expire: item.timestamp });
						} else {
							this._cache.set(item.key, item.value);
						}
					}
				}
			} else {
				// legacy object format - check if items have "key" property or are direct key-value pairs
				for (const key of Object.keys(items)) {
					const item = items[key];
					// Check if this is the new format with key/value/expires properties
					/* v8 ignore next -- @preserve */
					if (item && typeof item === "object" && "key" in item) {
						this.restoreItem(item.key, item.value, item.expires);
					} else {
						// Old legacy format - key is the cache key, value is the cache value
						if (item && typeof item === "object" && item.timestamp) {
							/* v8 ignore next -- @preserve */
							this._cache.set(key, item, { expire: item.timestamp });
						} else {
							this._cache.set(key, item);
						}
					}
				}
			}

			this._changesSinceLastSave = true;
		}
	}

	public loadFileStream(
		pathToFile: string,
		onProgress: (progress: number, total: number) => void,
		onEnd: () => void,
		onError?: (error: Error) => void,
	) {
		if (fs.existsSync(pathToFile)) {
			const stats = fs.statSync(pathToFile);
			const total = stats.size;
			let loaded = 0;
			let streamData = "";
			const readStream = fs.createReadStream(pathToFile, { encoding: "utf8" });
			readStream.on("data", (chunk) => {
				loaded += chunk.length;
				streamData += chunk as string;
				onProgress(loaded, total);
			});

			readStream.on("end", () => {
				const items = this._parse(streamData);
				for (const key of Object.keys(items)) {
					this.restoreItem(
						items[key].key,
						items[key].value,
						items[key].expires,
					);
				}

				this._changesSinceLastSave = true;
				onEnd();
			});
			/* v8 ignore next -- @preserve */
			readStream.on("error", (error) => {
				this.emit(FlatCacheEvents.ERROR, error);
				if (onError) {
					onError(error);
				}
			});
		} else {
			const error = new Error(`Cache file ${pathToFile} does not exist`);
			this.emit(FlatCacheEvents.ERROR, error);
			/* v8 ignore next -- @preserve */
			if (onError) {
				onError(error);
			}
		}
	}

	/**
	 * Returns the entire persisted object
	 * @method all
	 * @returns {*}
	 */
	public all() {
		// biome-ignore lint/suspicious/noExplicitAny: type format
		const result: Record<string, any> = {};
		const items = [...this._cache.items];
		for (const item of items) {
			result[item.key] = item.value;
		}

		return result;
	}

	/**
	 * Returns an array with all the items in the cache { key, value, expires }
	 * @method items
	 * @returns {Array}
	 */
	// biome-ignore lint/suspicious/noExplicitAny: cache items can store any value
	public get items(): Array<{ key: string; value: any; expires?: number }> {
		return [...this._cache.items];
	}

	/**
	 * Returns the path to the file where the cache is persisted
	 * @method cacheFilePath
	 * @returns {String}
	 */
	public get cacheFilePath() {
		return path.resolve(`${this._cacheDir}/${this._cacheId}`);
	}

	/**
	 * Returns the path to the cache directory
	 * @method cacheDirPath
	 * @returns {String}
	 */
	public get cacheDirPath() {
		return path.resolve(this._cacheDir);
	}

	/**
	 * Returns an array with all the keys in the cache
	 * @method keys
	 * @returns {Array}
	 */
	public keys() {
		return [...this._cache.keys];
	}

	/**
	 * (Legacy) set key method. This method will be deprecated in the future
	 * @method setKey
	 * @param key {string} the key to set
	 * @param value {object} the value of the key. Could be any object that can be serialized with JSON.stringify
	 */
	// biome-ignore lint/suspicious/noExplicitAny: type format
	public setKey(key: string, value: any, ttl?: number | string) {
		this.set(key, value, ttl);
	}

	/**
	 * Sets a key to a given value
	 * @method set
	 * @param key {string} the key to set
	 * @param value {object} the value of the key. Could be any object that can be serialized with JSON.stringify
	 * @param [ttl] {number} the time to live in milliseconds. If you set 0, the item has no time to live, also after a reload
	 */
	// biome-ignore lint/suspicious/noExplicitAny: type format
	public set(key: string, value: any, ttl?: number | string) {
		const milliseconds = shorthandToMilliseconds(ttl);
		if ((ttl ?? undefined) === undefined) {
			// Do not send `undefined`, because CacheableMemory can read it as "no expiration time"
			this._cache.set(key, value);
		} else if (Number.isNaN(milliseconds)) {
			this._cache.set(key, value, noExpiry());
		} else if (milliseconds === 0) {
			this._cache.set(key, value, noExpiry());
			const item = this._cache.getRaw(key);
			// A hook or a maxTtl on the memory cache can give the item an expiration time
			if (item && !item.expires) {
				this._noTtlItems.add(item);
			}
		} else {
			this._cache.set(key, value, ttl);
		}

		this._changesSinceLastSave = true;
	}

	/**
	 * Sets an item from a cache file. The default ttl does not apply to the item.
	 * @param key {string} the key to set
	 * @param value {object} the value of the key
	 * @param [expires] {number} the saved expiration time. 0 shows that the user set a ttl of 0
	 */
	// biome-ignore lint/suspicious/noExplicitAny: type format
	private restoreItem(key: string, value: any, expires?: number) {
		if (expires === 0) {
			this.set(key, value, 0);
		} else {
			this._cache.set(key, value, expires ? { expire: expires } : noExpiry());
		}
	}

	/**
	 * (Legacy) Remove a given key from the cache. This method will be deprecated in the future
	 * @method removeKey
	 * @param key {String} the key to remove from the object
	 */
	public removeKey(key: string) {
		this.delete(key);
	}

	/**
	 * Remove a given key from the cache
	 * @method delete
	 * @param key {String} the key to remove from the object
	 */
	public delete(key: string) {
		this._cache.delete(key);
		this._changesSinceLastSave = true;
		this.emit(FlatCacheEvents.DELETE, key);
	}

	/**
	 * (Legacy) Return the value of the provided key. This method will be deprecated in the future
	 * @method getKey<T>
	 * @param key {String} the name of the key to retrieve
	 * @returns {*} at T the value from the key
	 */
	public getKey<T>(key: string) {
		return this.get<T>(key);
	}

	/**
	 * Return the value of the provided key
	 * @method get<T>
	 * @param key {String} the name of the key to retrieve
	 * @returns {*} at T the value from the key
	 */
	public get<T>(key: string) {
		return this._cache.get(key) as T;
	}

	/**
	 * Clear the cache and save the state to disk
	 * @method clear
	 */
	public clear() {
		try {
			this._cache.clear();
			this._changesSinceLastSave = true;
			this.save();
			this.emit(FlatCacheEvents.CLEAR);
			/* v8 ignore next -- @preserve */
		} catch (error) {
			/* v8 ignore next -- @preserve */
			this.emit(FlatCacheEvents.ERROR, error);
		}
	}

	/**
	 * Save the state of the cache identified by the docId to disk
	 * as a JSON structure
	 * @method save
	 */
	public save(force = false) {
		try {
			/* v8 ignore next -- @preserve */
			if (this._changesSinceLastSave || force) {
				const filePath = this.cacheFilePath;
				const items = [...this._cache.items].map((item) =>
					this._noTtlItems.has(item) ? { ...item, expires: 0 } : item,
				);
				const data = this._stringify(items);

				// Ensure the directory exists
				if (!fs.existsSync(this._cacheDir)) {
					fs.mkdirSync(this._cacheDir, { recursive: true });
				}

				fs.writeFileSync(filePath, data);
				this._changesSinceLastSave = false;
				this.emit(FlatCacheEvents.SAVE);
			}
			/* v8 ignore next -- @preserve */
		} catch (error) {
			/* v8 ignore next -- @preserve */
			this.emit(FlatCacheEvents.ERROR, error);
		}
	}

	/**
	 * Remove the file where the cache is persisted
	 * @method removeCacheFile
	 * @return {Boolean} true or false if the file was successfully deleted
	 */
	public removeCacheFile() {
		try {
			if (fs.existsSync(this.cacheFilePath)) {
				fs.rmSync(this.cacheFilePath);
				return true;
			}
			/* v8 ignore next -- @preserve */
		} catch (error) {
			/* v8 ignore next -- @preserve */
			this.emit(FlatCacheEvents.ERROR, error);
		}

		return false;
	}

	/**
	 * Destroy the cache. This will remove the directory, file, and memory cache
	 * @method destroy
	 * @param [includeCacheDir=false] {Boolean} if true, the cache directory will be removed
	 * @return {undefined}
	 */
	public destroy(includeCacheDirectory = false) {
		try {
			this._cache.clear();
			this.stopAutoPersist();
			if (includeCacheDirectory) {
				fs.rmSync(this.cacheDirPath, { recursive: true, force: true });
			} else {
				fs.rmSync(this.cacheFilePath, { recursive: true, force: true });
			}

			this._changesSinceLastSave = false;
			this.emit(FlatCacheEvents.DESTROY);
			/* v8 ignore next -- @preserve */
		} catch (error) {
			/* v8 ignore next -- @preserve */
			this.emit(FlatCacheEvents.ERROR, error);
		}
	}

	/**
	 * Start the auto persist interval
	 * @method startAutoPersist
	 */
	public startAutoPersist() {
		/* v8 ignore next -- @preserve */
		if (this._persistInterval > 0) {
			if (this._persistTimer) {
				clearInterval(this._persistTimer);
				this._persistTimer = undefined;
			}

			this._persistTimer = setInterval(() => {
				this.save();
			}, this._persistInterval);
		}
	}

	/**
	 * Stop the auto persist interval
	 * @method stopAutoPersist
	 */
	public stopAutoPersist() {
		if (this._persistTimer) {
			clearInterval(this._persistTimer);
			this._persistTimer = undefined;
		}
	}
}

// biome-ignore lint/complexity/noStaticOnlyClass: legacy
export default class FlatCacheDefault {
	static create = create;
	static createFromFile = createFromFile;
	static clearCacheById = clearCacheById;
	static clearAll = clearAll;
}

/**
 * Load a cache identified by the given Id. If the element does not exists, then initialize an empty
 * cache storage.
 *
 * @method create
 * @param docId {String} the id of the cache, would also be used as the name of the file cache
 * @param cacheDirectory {String} directory for the cache entry
 * @param options {FlatCacheOptions} options for the cache
 * @returns {cache} cache instance
 */
export function create(options?: FlatCacheOptions) {
	const cache = new FlatCache(options);
	cache.load();
	return cache;
}

/**
 * Load a cache from the provided file
 * @method createFromFile
 * @param  {String} filePath the path to the file containing the info for the cache
 * @param options {FlatCacheOptions} options for the cache
 * @returns {cache} cache instance
 */
export function createFromFile(filePath: string, options?: FlatCacheOptions) {
	const cache = new FlatCache(options);
	cache.loadFile(filePath);
	return cache;
}

/**
 * Clear the cache identified by the given Id. This will only remove the cache from disk.
 * @method clearCacheById
 * @param cacheId {String} the id of the cache
 * @param cacheDirectory {String} directory for the cache entry
 */
export function clearCacheById(cacheId: string, cacheDirectory?: string) {
	const cache = new FlatCache({ cacheId, cacheDir: cacheDirectory });
	cache.destroy();
}

/**
 * Clear the cache directory
 * @method clearAll
 * @param cacheDir {String} directory for the cache entry
 */
export function clearAll(cacheDirectory?: string) {
	fs.rmSync(cacheDirectory ?? ".cache", { recursive: true, force: true });
}
