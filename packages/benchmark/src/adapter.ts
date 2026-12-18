import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type {
	AdapterInfo,
	CacheAdapter,
	CacheCreateOptions,
	CacheInstance,
	Capability,
} from "./types.js";

/**
 * Define an adapter with full type checks. The function returns the same object.
 * @param adapter The adapter.
 */
export function defineAdapter(adapter: CacheAdapter): CacheAdapter {
	return adapter;
}

/**
 * An adapter for the JavaScript `Map`. Use it as the baseline of a comparison.
 * A `Map` has no expiry and no eviction.
 */
export const mapAdapter: CacheAdapter = defineAdapter({
	name: "Map (baseline)",
	create: () => new Map<string, unknown>(),
});

/**
 * Find the installed version of a package.
 * The function looks in each `node_modules` directory from `cwd` up to the file system root.
 * @param packageName The npm package name.
 * @param cwd The directory where the search starts.
 * @returns The version, or `undefined` when the package is not installed.
 */
export function resolvePackageVersion(
	packageName: string,
	cwd: string,
): string | undefined {
	let directory = path.resolve(cwd);
	for (;;) {
		const manifestPath = path.join(
			directory,
			"node_modules",
			packageName,
			"package.json",
		);
		if (existsSync(manifestPath)) {
			try {
				const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
					version?: unknown;
				};
				if (typeof manifest.version === "string") {
					return manifest.version;
				}
			} catch {
				// The manifest is not valid JSON. Continue with the parent directory.
			}
		}

		const parent = path.dirname(directory);
		if (parent === directory) {
			return undefined;
		}

		directory = parent;
	}
}

/**
 * Make the report data of an adapter.
 * @param adapter The adapter.
 * @param cwd The directory from which to find the installed package version.
 * @param async `true` when the benchmark awaits the cache calls.
 */
export function describeAdapter(
	adapter: CacheAdapter,
	cwd: string,
	async: boolean,
): AdapterInfo {
	const version =
		adapter.version ??
		(adapter.package ? resolvePackageVersion(adapter.package, cwd) : undefined);
	return {
		name: adapter.name,
		...(version ? { version } : {}),
		label: version ? `${adapter.name} ${version}` : adapter.name,
		async,
	};
}

/**
 * Find the optional methods that a cache does not have.
 * @param cache The cache.
 * @param requires The methods that a scenario needs.
 */
export function missingCapabilities(
	cache: CacheInstance,
	requires: Capability[] = [],
): Capability[] {
	return requires.filter(
		(capability) => typeof cache[capability] !== "function",
	);
}

function isThenable(value: unknown): boolean {
	return (
		typeof value === "object" &&
		value !== null &&
		typeof (value as { then?: unknown }).then === "function"
	);
}

const PROBE_KEY = "@cacheable/benchmark:probe";
const PROBE_VALUE = "probe-value";
const PROBE_TTL = 60_000;

/**
 * Make sure that a cache stores and returns a value, and find if it returns promises.
 * The function calls each timed method one time on a new cache.
 * @param adapter The adapter to examine.
 * @param options The options for the new cache. They are the options that the suite uses.
 * @returns `true` when one or more methods returned a promise.
 * @throws When `get` does not return the value that `set` stored.
 */
export async function probeAdapter(
	adapter: CacheAdapter,
	options: CacheCreateOptions,
): Promise<boolean> {
	const cache = await adapter.create(options);
	try {
		if (typeof cache?.get !== "function" || typeof cache.set !== "function") {
			throw new TypeError(
				"create() must return an object with get() and set() methods.",
			);
		}

		const results: unknown[] = [];
		const call = (result: unknown): unknown => {
			results.push(result);
			return result;
		};

		await call(cache.set(PROBE_KEY, PROBE_VALUE));
		const stored = await call(cache.get(PROBE_KEY));
		if (stored !== PROBE_VALUE) {
			throw new Error("get() did not return the value that set() stored.");
		}

		if (cache.has) {
			await call(cache.has(PROBE_KEY));
		}

		if (cache.setWithTtl) {
			await call(cache.setWithTtl(PROBE_KEY, PROBE_VALUE, PROBE_TTL));
		}

		if (cache.delete) {
			await call(cache.delete(PROBE_KEY));
		}

		return adapter.async ?? results.some((result) => isThenable(result));
	} finally {
		await cache?.close?.();
	}
}
