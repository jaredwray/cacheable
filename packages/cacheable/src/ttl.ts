import { shorthandToMilliseconds } from "@cacheable/utils";
import type { Keyv } from "keyv";
import type { CacheableTtl, PerStoreTtl } from "./types.js";

/** Shows that the caller omitted the ttl. This is different from an explicit `undefined`. */
export const omittedTtl = Symbol("omittedTtl");

export type TtlInput = CacheableTtl | PerStoreTtl | typeof omittedTtl;

/**
 * Converts the ttl of a write to milliseconds. The functions of this file use `Infinity` for no
 * expiration time. A result of zero or less means that the write must delete the key.
 * @param {CacheableTtl} ttl - The ttl
 * @returns {number} The ttl in milliseconds
 * @throws {TypeError} If the ttl is `NaN`
 */
export function resolveTtl(ttl: CacheableTtl): number {
	const milliseconds =
		shorthandToMilliseconds(ttl ?? undefined) ?? Number.POSITIVE_INFINITY;
	if (Number.isNaN(milliseconds)) {
		throw new TypeError("The ttl must not be NaN.");
	}

	return milliseconds;
}

/**
 * Tells if a default ttl is zero, negative, or `NaN`. A string that is not a time is not in this
 * group: the first write that uses it fails.
 * @param {number | string} ttl - The default ttl
 * @returns {boolean} `true` if the cache must ignore the default ttl
 */
export function isInvalidDefaultTtl(ttl: number | string): boolean {
	try {
		return !((shorthandToMilliseconds(ttl) as number) > 0);
	} catch {
		return false;
	}
}

/**
 * Tells if a ttl from a caller is a per-store object.
 * @param {TtlInput} ttl - The ttl
 * @returns {boolean} `true` for a per-store object
 */
export function isPerStoreTtl(ttl: TtlInput): ttl is PerStoreTtl {
	return typeof ttl === "object" && ttl !== null;
}

/**
 * Selects the ttl of one store. A scalar applies to each store.
 * @param {TtlInput} ttl - The ttl from the caller
 * @param {"primary" | "secondary"} store - The store
 * @returns {CacheableTtl | symbol} The ttl of the store, or `omittedTtl`
 */
export function selectStoreTtl(
	ttl: TtlInput,
	store: "primary" | "secondary",
): CacheableTtl | typeof omittedTtl {
	if (isPerStoreTtl(ttl)) {
		return store in ttl ? ttl[store] : omittedTtl;
	}

	return ttl;
}

/**
 * Gives the ttl argument for a Keyv instance. Keyv uses its own default for `undefined`, thus a value
 * with no expiration time needs `Infinity` when the Keyv instance has a default.
 * @param {number} ttl - The ttl in milliseconds, more than zero
 * @param {Keyv} keyv - The Keyv instance that gets the value
 * @returns {number | undefined} The ttl argument
 */
export function toKeyvTtl(ttl: number, keyv: Keyv): number | undefined {
	return ttl === Number.POSITIVE_INFINITY && keyv.ttl === undefined
		? undefined
		: ttl;
}

/**
 * Gives the ttl for hooks and sync events, which use `undefined` for no expiration time.
 * @param {number} ttl - The ttl in milliseconds
 * @returns {number | undefined} The ttl, or `undefined` for `Infinity`
 */
export function toPublicTtl(ttl: number): number | undefined {
	return ttl === Number.POSITIVE_INFINITY ? undefined : ttl;
}

/**
 * Applies the per-store object of a hook. A field that the object omits keeps the ttl of the caller.
 * @param {TtlInput} ttl - The ttl from the caller
 * @param {PerStoreTtl} override - The per-store object from the hook
 * @returns {PerStoreTtl} The per-store object. A field that both omit is not in the object.
 */
export function withPerStoreTtl(
	ttl: TtlInput,
	override: PerStoreTtl,
): PerStoreTtl {
	const result: PerStoreTtl = {};
	for (const store of ["primary", "secondary"] as const) {
		const base = selectStoreTtl(ttl, store);
		if (store in override) {
			result[store] = override[store];
		} else if (base !== omittedTtl) {
			result[store] = base;
		}
	}

	return result;
}
