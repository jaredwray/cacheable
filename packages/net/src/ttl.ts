import { shorthandToMilliseconds } from "@cacheable/utils";
import type { Cacheable, CacheableTtl } from "cacheable";

type TtlOptions = { ttl?: CacheableTtl };

/**
 * Makes sure that a cache can use the ttl. Call this before a lookup, so that an incorrect ttl fails
 * before the network request.
 * @throws {TypeError} If the ttl is `NaN`
 */
export function assertTtl({ ttl }: TtlOptions): void {
	if (Number.isNaN(shorthandToMilliseconds(ttl ?? undefined))) {
		throw new TypeError("The ttl must not be NaN.");
	}
}

/**
 * Stores a result with the ttl of the options. If the options have no `ttl` property, the default ttl
 * of the cache applies. This is different from an explicit `undefined`, which gives no expiry time.
 */
export async function setWithTtl(
	cache: Cacheable,
	key: string,
	value: unknown,
	options: TtlOptions,
): Promise<void> {
	await ("ttl" in options
		? cache.set(key, value, options.ttl)
		: cache.set(key, value));
}
