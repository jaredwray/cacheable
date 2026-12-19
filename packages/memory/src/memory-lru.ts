import type { CacheableStoreItem } from "@cacheable/utils";

/**
 * A store item that is also a node of an LRU list.
 *
 * The links are private fields. Thus `JSON.stringify`, `structuredClone`, and an equality test
 * see only `key`, `value`, and `expires`. The cache then needs one `Map` lookup to find the item
 * and its position in the list.
 *
 * The list is a ring with a root item. An item that is in a list always has two links.
 * An item that is not in a list has no links.
 */
export class LruItem implements CacheableStoreItem {
	public key: string;
	// biome-ignore lint/suspicious/noExplicitAny: type format
	public value: any;
	public expires: number | undefined;
	/** The next item in the direction of the most recently used item. */
	#newer: LruItem | undefined = undefined;
	/** The next item in the direction of the least recently used item. */
	#older: LruItem | undefined = undefined;

	// biome-ignore lint/suspicious/noExplicitAny: type format
	constructor(key: string, value: any, expires?: number) {
		this.key = key;
		this.value = value;
		this.expires = expires;
	}

	/**
	 * Make the root item of an empty list.
	 * @returns {LruItem} - The root item
	 */
	static createRoot(): LruItem {
		const root = new LruItem("", undefined);
		root.#newer = root;
		root.#older = root;
		return root;
	}

	/**
	 * Add an item to a list as the most recently used item. The item must not be in a list.
	 * @param {LruItem} root - The root item of the list
	 * @param {LruItem} item - The item to add
	 * @returns {void}
	 */
	static link(root: LruItem, item: LruItem): void {
		const newest = root.#older as LruItem;
		item.#older = newest;
		item.#newer = root;
		newest.#newer = item;
		root.#older = item;
	}

	/**
	 * Remove an item from its list.
	 * @param {CacheableStoreItem} item - The item to remove
	 * @returns {boolean} - `true` if the item was in a list
	 */
	static unlink(item: CacheableStoreItem): boolean {
		if (!(#newer in item) || item.#newer === undefined) {
			return false;
		}

		const newer = item.#newer;
		const older = item.#older as LruItem;
		older.#newer = newer;
		newer.#older = older;
		item.#newer = undefined;
		item.#older = undefined;
		return true;
	}

	/**
	 * Make an item the most recently used item of its list.
	 * @param {LruItem} root - The root item of the list
	 * @param {CacheableStoreItem} item - The item to move
	 * @returns {void}
	 */
	static moveToNewest(root: LruItem, item: CacheableStoreItem): void {
		if (!(#newer in item)) {
			return;
		}

		const newer = item.#newer;
		// The item is not in a list, or it is already the most recently used item.
		if (newer === undefined || newer === root) {
			return;
		}

		const older = item.#older as LruItem;
		older.#newer = newer;
		newer.#older = older;

		const newest = root.#older as LruItem;
		item.#older = newest;
		item.#newer = root;
		newest.#newer = item;
		root.#older = item;
	}

	/**
	 * Get the least recently used item of a list.
	 * @param {LruItem} root - The root item of the list
	 * @returns {LruItem | undefined} - The item, or `undefined` if the list is empty
	 */
	static oldest(root: LruItem): LruItem | undefined {
		const oldest = root.#newer as LruItem;
		return oldest === root ? undefined : oldest;
	}
}

/**
 * The LRU list of a cache. It holds the store items in the sequence of their last use.
 */
export class LruList {
	private readonly _root = LruItem.createRoot();
	private _size = 0;

	/**
	 * Gets the number of items in the list
	 * @returns {number} - The number of items
	 */
	public get size(): number {
		return this._size;
	}

	/**
	 * Gets the least recently used item
	 * @returns {LruItem | undefined} - The item, or `undefined` if the list is empty
	 */
	public get oldest(): LruItem | undefined {
		return LruItem.oldest(this._root);
	}

	/**
	 * Add an item as the most recently used item. The item must not be in a list.
	 * @param {LruItem} item - The item to add
	 * @returns {void}
	 */
	public add(item: LruItem): void {
		LruItem.link(this._root, item);
		this._size++;
	}

	/**
	 * Make an item the most recently used item. An item that is not in the list stays as it is.
	 * @param {CacheableStoreItem} item - The item that the cache used
	 * @returns {void}
	 */
	public touch(item: CacheableStoreItem): void {
		LruItem.moveToNewest(this._root, item);
	}

	/**
	 * Remove an item from the list. An item that is not in the list stays as it is.
	 * @param {CacheableStoreItem} item - The item to remove
	 * @returns {boolean} - `true` if the item was in the list
	 */
	public remove(item: CacheableStoreItem): boolean {
		if (LruItem.unlink(item)) {
			this._size--;
			return true;
		}

		return false;
	}

	/**
	 * Remove all items from the list. The items keep no links to other items.
	 * @returns {void}
	 */
	public clear(): void {
		let item = this.oldest;
		while (item !== undefined) {
			LruItem.unlink(item);
			item = this.oldest;
		}

		this._size = 0;
	}
}
