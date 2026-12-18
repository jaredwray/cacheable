import type { CacheInstance } from "./types.js";

/**
 * The type of the values that the workload stores.
 * - `string`: a string of 100 characters.
 * - `number`: an integer.
 * - `object`: a record with nested data.
 */
export type ValueKind = "string" | "number" | "object";

/**
 * A function that makes the value for one position of the value pool.
 */
export type ValueFactory = (index: number) => unknown;

export type WorkloadOptions = {
	/** The number of keys. Default: 10000. */
	keys?: number;
	/** The type of the values, or a function that makes the values. Default: `string`. */
	value?: ValueKind | ValueFactory;
	/** The seed of the random number generator. Default: 42. */
	seed?: number;
	/** The skew of the Zipf distribution. A larger value makes fewer keys popular. Default: 0.99. */
	zipfSkew?: number;
};

const SEQUENCE_LENGTH = 65_536;
const SEQUENCE_MASK = SEQUENCE_LENGTH - 1;
const VALUE_POOL_SIZE = 256;
const VALUE_POOL_MASK = VALUE_POOL_SIZE - 1;
const STRING_VALUE_LENGTH = 100;
const CHARACTERS =
	"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/**
 * Make a random number generator that gives the same sequence for the same seed.
 * The algorithm is mulberry32.
 * @param seed The seed of the sequence.
 * @returns A function that returns a number from 0 (inclusive) to 1 (exclusive).
 */
export function createRandom(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d_2b_79_f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
}

function randomString(random: () => number, length: number): string {
	let result = "";
	for (let i = 0; i < length; i++) {
		result += CHARACTERS[Math.floor(random() * CHARACTERS.length)];
	}

	return result;
}

function createValue(kind: ValueKind, random: () => number): unknown {
	switch (kind) {
		case "number": {
			return Math.floor(random() * 100_000_000);
		}

		case "object": {
			return {
				id: randomString(random, 16),
				name: randomString(random, 12),
				email: `${randomString(random, 8)}@example.com`,
				active: random() < 0.5,
				score: Math.floor(random() * 1000),
				tags: [randomString(random, 6), randomString(random, 6)],
				address: {
					city: randomString(random, 10),
					postalCode: randomString(random, 5),
				},
				createdAt: 1_700_000_000_000 + Math.floor(random() * 1_000_000_000),
			};
		}

		default: {
			return randomString(random, STRING_VALUE_LENGTH);
		}
	}
}

function describeValue(value: ValueKind | ValueFactory): string {
	if (typeof value === "function") {
		return "custom";
	}

	return value === "string"
		? `string (${STRING_VALUE_LENGTH} characters)`
		: value;
}

/**
 * The keys, the values, and the access sequences of a benchmark.
 * The benchmark makes all data before the measurement starts.
 * The same options always give the same data.
 */
export class Workload {
	/** The number of keys. */
	public readonly size: number;
	/** The keys that the scenarios store. */
	public readonly keys: readonly string[];
	/** The keys that the scenarios never store. */
	public readonly missKeys: readonly string[];
	/** The seed of the random number generator. */
	public readonly seed: number;
	/** The skew of the Zipf distribution. */
	public readonly zipfSkew: number;

	private readonly _values: unknown[];
	private readonly _valueDescription: string;
	private readonly _uniformSequence: Uint32Array;
	private readonly _zipfSequence: Uint32Array;
	private readonly _chanceSequence: Float64Array;
	private readonly _zipfDistribution: Float64Array;
	private readonly _zipfOrder: Uint32Array;

	constructor(options: WorkloadOptions = {}) {
		const size = options.keys ?? 10_000;
		if (!Number.isInteger(size) || size < 1) {
			throw new Error("The number of keys must be an integer of 1 or more.");
		}

		const value = options.value ?? "string";
		this.size = size;
		this.seed = options.seed ?? 42;
		this.zipfSkew = options.zipfSkew ?? 0.99;
		this._valueDescription = describeValue(value);

		const random = createRandom(this.seed);

		const keys: string[] = [];
		const missKeys: string[] = [];
		for (let i = 0; i < size; i++) {
			const id = i.toString(36).padStart(8, "0");
			keys.push(`key:${id}`);
			missKeys.push(`miss:${id}`);
		}

		this.keys = keys;
		this.missKeys = missKeys;

		this._values = [];
		for (let i = 0; i < VALUE_POOL_SIZE; i++) {
			this._values.push(
				typeof value === "function" ? value(i) : createValue(value, random),
			);
		}

		// The popularity rank of a key must not follow its insert sequence.
		// Thus the workload shuffles the keys for the Zipf distribution.
		this._zipfOrder = new Uint32Array(size);
		for (let i = 0; i < size; i++) {
			this._zipfOrder[i] = i;
		}

		for (let i = size - 1; i > 0; i--) {
			const j = Math.floor(random() * (i + 1));
			const swap = this._zipfOrder[i];
			this._zipfOrder[i] = this._zipfOrder[j];
			this._zipfOrder[j] = swap;
		}

		this._zipfDistribution = new Float64Array(size);
		let total = 0;
		for (let rank = 0; rank < size; rank++) {
			total += 1 / (rank + 1) ** this.zipfSkew;
			this._zipfDistribution[rank] = total;
		}

		for (let rank = 0; rank < size; rank++) {
			this._zipfDistribution[rank] /= total;
		}

		this._uniformSequence = new Uint32Array(SEQUENCE_LENGTH);
		this._chanceSequence = new Float64Array(SEQUENCE_LENGTH);
		for (let i = 0; i < SEQUENCE_LENGTH; i++) {
			this._uniformSequence[i] = Math.floor(random() * size);
			this._chanceSequence[i] = random();
		}

		this._zipfSequence = this.zipfTrace(SEQUENCE_LENGTH);
	}

	/**
	 * Get a key in insert sequence.
	 * @param index The index of the operation.
	 */
	public key(index: number): string {
		return this.keys[index % this.size];
	}

	/**
	 * Get a key that the scenarios never store.
	 * @param index The index of the operation.
	 */
	public missKey(index: number): string {
		return this.missKeys[index % this.size];
	}

	/**
	 * Get a key from a uniform random sequence. Each key has the same probability.
	 * @param index The index of the operation.
	 */
	public randomKey(index: number): string {
		return this.keys[this._uniformSequence[index & SEQUENCE_MASK]];
	}

	/**
	 * Get a key from a Zipf sequence. A small number of keys are very popular.
	 * @param index The index of the operation.
	 */
	public zipfKey(index: number): string {
		return this.keys[this._zipfSequence[index & SEQUENCE_MASK]];
	}

	/**
	 * Get a random number from 0 (inclusive) to 1 (exclusive).
	 * Use it to select the type of an operation in a mixed scenario.
	 * @param index The index of the operation.
	 */
	public chance(index: number): number {
		return this._chanceSequence[index & SEQUENCE_MASK];
	}

	/**
	 * Get a value.
	 * @param index The index of the operation.
	 */
	public value(index: number): unknown {
		return this._values[index & VALUE_POOL_MASK];
	}

	/**
	 * Make a sequence of key indexes that follows the Zipf distribution.
	 * The same length always gives the same sequence.
	 * @param length The number of key indexes.
	 */
	public zipfTrace(length: number): Uint32Array {
		const random = createRandom(this.seed ^ 0x9e_37_79_b9);
		const trace = new Uint32Array(length);
		for (let i = 0; i < length; i++) {
			const target = random();
			let low = 0;
			let high = this.size - 1;
			while (low < high) {
				const middle = (low + high) >>> 1;
				if (this._zipfDistribution[middle] < target) {
					low = middle + 1;
				} else {
					high = middle;
				}
			}

			trace[i] = this._zipfOrder[low];
		}

		return trace;
	}

	/**
	 * Store the first keys of the workload in a cache.
	 * @param cache The cache to fill.
	 * @param count The number of keys to store. Default: all keys.
	 */
	public async fill(
		cache: CacheInstance,
		count: number = this.size,
	): Promise<void> {
		const limit = Math.min(count, this.size);
		for (let i = 0; i < limit; i++) {
			await cache.set(this.keys[i], this.value(i));
		}
	}

	/**
	 * Get the workload parameters for the reports.
	 */
	public describe(): Record<string, string | number> {
		return {
			keys: this.size,
			value: this._valueDescription,
			seed: this.seed,
		};
	}
}
