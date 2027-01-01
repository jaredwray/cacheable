import { coalesceAsync } from "@cacheable/utils";

export type CoalesceOptions = {
	/**
	 * When `true`, concurrent identical lookups share one upstream request. When
	 * `false`, each lookup sends its own request and still uses the cache. Use
	 * `false` on Cloudflare Workers. There, a request cannot wait for the I/O of a
	 * different request. @default true
	 */
	coalesce?: boolean;
};

/**
 * Runs a lookup. Concurrent lookups with the same key share one run, unless the
 * options disable it.
 */
export async function runLookup<T>(
	key: string,
	options: CoalesceOptions,
	lookup: () => Promise<T>,
): Promise<T> {
	return options.coalesce === false ? lookup() : coalesceAsync(key, lookup);
}
