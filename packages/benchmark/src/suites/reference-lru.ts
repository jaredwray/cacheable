import { defineAdapter } from "../adapter.js";
import type { CacheAdapter } from "../types.js";

type Node = {
	key: string;
	value: unknown;
	/** The next node in the direction of the most recently used node. */
	newer: Node | undefined;
	/** The next node in the direction of the least recently used node. */
	older: Node | undefined;
};

/**
 * An exact least-recently-used cache: a `Map` with a doubly linked list.
 * The LRU suite compares each cache library with this cache.
 */
export class ReferenceLru {
	private readonly _maxSize: number;
	private readonly _nodes = new Map<string, Node>();
	private _newest: Node | undefined;
	private _oldest: Node | undefined;

	/**
	 * @param maxSize The maximum number of items. Default: no limit.
	 */
	constructor(maxSize: number = Number.POSITIVE_INFINITY) {
		this._maxSize = maxSize;
	}

	public get size(): number {
		return this._nodes.size;
	}

	public get(key: string): unknown {
		const node = this._nodes.get(key);
		if (node === undefined) {
			return undefined;
		}

		this.moveToNewest(node);
		return node.value;
	}

	public set(key: string, value: unknown): void {
		const existing = this._nodes.get(key);
		if (existing !== undefined) {
			existing.value = value;
			this.moveToNewest(existing);
			return;
		}

		if (this._nodes.size >= this._maxSize && this._oldest !== undefined) {
			this.delete(this._oldest.key);
		}

		const node: Node = { key, value, newer: undefined, older: this._newest };
		if (this._newest !== undefined) {
			this._newest.newer = node;
		}

		this._newest = node;
		this._oldest ??= node;
		this._nodes.set(key, node);
	}

	public has(key: string): boolean {
		return this._nodes.has(key);
	}

	public delete(key: string): boolean {
		const node = this._nodes.get(key);
		if (node === undefined) {
			return false;
		}

		this.unlink(node);
		this._nodes.delete(key);
		return true;
	}

	public clear(): void {
		this._nodes.clear();
		this._newest = undefined;
		this._oldest = undefined;
	}

	private unlink(node: Node): void {
		if (node.newer === undefined) {
			this._newest = node.older;
		} else {
			node.newer.older = node.older;
		}

		if (node.older === undefined) {
			this._oldest = node.newer;
		} else {
			node.older.newer = node.newer;
		}
	}

	private moveToNewest(node: Node): void {
		if (node === this._newest) {
			return;
		}

		this.unlink(node);
		node.newer = undefined;
		node.older = this._newest;
		// The list has two or more nodes here. Thus a newest node exists.
		(this._newest as Node).newer = node;
		this._newest = node;
	}
}

/**
 * An adapter for the exact LRU cache of this package. Use it as the baseline of an LRU comparison.
 */
export const referenceLruAdapter: CacheAdapter = defineAdapter({
	name: "reference LRU (baseline)",
	create: ({ maxSize }) => new ReferenceLru(maxSize),
});
