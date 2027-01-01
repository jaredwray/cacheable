import {
	type CaaRecord,
	type MxRecord,
	type NaptrRecord,
	promises as nodeDns,
	type SoaRecord,
	type SrvRecord,
} from "node:dns";
import { isIP } from "node:net";
import { domainToASCII } from "node:url";
import { shorthandToMilliseconds } from "@cacheable/utils";
import type { Cacheable } from "cacheable";
import { type CoalesceOptions, runLookup } from "./coalesce.js";

/**
 * The default TTL for the record types that have no TTL in the Node.js API.
 */
const DEFAULT_TTL = "5m";

/**
 * The default TTL for a name that does not exist or has no records.
 */
const DEFAULT_NEGATIVE_TTL = "30s";

/**
 * The maximum number of configured resolvers to keep for reuse.
 */
const MAX_RESOLVERS = 50;

/**
 * The error codes that are an answer from the DNS server. All other codes are
 * temporary failures, and the cache must not keep them.
 */
const NEGATIVE_CODES = new Set(["ENOTFOUND", "ENODATA"]);

/**
 * A TLSA record. Node.js gives `data` as an `ArrayBuffer`, which a JSON store
 * cannot keep. Thus `data` is a hexadecimal string.
 */
export type DnsTlsaRecord = {
	certUsage: number;
	selector: number;
	match: number;
	data: string;
};

/**
 * The shape of one record for each record type.
 */
export type DnsRecordMap = {
	A: string;
	AAAA: string;
	CAA: CaaRecord;
	CNAME: string;
	MX: MxRecord;
	NAPTR: NaptrRecord;
	NS: string;
	PTR: string;
	SOA: SoaRecord;
	SRV: SrvRecord;
	TLSA: DnsTlsaRecord;
	/** The text chunks of one record. */
	TXT: string[];
};

/**
 * The record types that {@link dns} supports.
 */
export type DnsRecordType = keyof DnsRecordMap;

/**
 * The result of a DNS lookup.
 */
export type DnsResult<T extends DnsRecordType = DnsRecordType> = {
	/** The normalized hostname or IP address. */
	query: string;
	/** The record type. */
	type: T;
	/** The records. The value is always an array, also for `SOA`. */
	records: Array<DnsRecordMap[T]>;
	/** The time in milliseconds that the result was valid for when it was resolved. */
	ttl: number;
	/** The time at which the result expires, in milliseconds since the epoch. */
	expires: number;
};

/**
 * Options for {@link dns}.
 */
export type DnsOptions<T extends DnsRecordType = DnsRecordType> = {
	/** The record type to look up. @default "A" */
	type?: T;
	/**
	 * The DNS servers to use, for example `["1.1.1.1", "[2606:4700::1111]:53"]`.
	 * @default the servers that Node.js uses
	 */
	servers?: string[];
	/**
	 * The time in milliseconds to wait for the first try. Node.js increases the
	 * time for each subsequent try, so the full lookup can be longer.
	 */
	timeout?: number;
	/** The number of tries for each server. */
	tries?: number;
	/**
	 * Enable or disable the cache for this lookup. When `false`, the lookup does
	 * not use the cache. @default true (when a cache is available)
	 */
	caching?: boolean;
	/** The cache instance. The standalone {@link dns} uses a cache only when you give one. */
	cache?: Cacheable;
	/**
	 * A TTL that replaces the TTL of the records (milliseconds or shorthand).
	 * With a value of zero or less, the cache does not keep the result.
	 */
	ttl?: number | string;
	/**
	 * The TTL for all types other than `A` and `AAAA` (milliseconds or shorthand).
	 * Node.js does not give the TTL of these records. @default "5m"
	 */
	defaultTtl?: number | string;
	/**
	 * The TTL for a name that does not exist or has no records (milliseconds or
	 * shorthand). Use `0` to disable this cache. @default "30s"
	 */
	negativeTtl?: number | string;
} & CoalesceOptions;

/**
 * A DNS failure in a shape that each store can keep.
 */
type CachedFailure = {
	failure: { code?: string; syscall?: string; message: string };
};

/**
 * The part of the resolver API that the lookups use. The `node:dns` promises
 * module and a `Resolver` instance both have it.
 */
type DnsResolver = Omit<
	InstanceType<typeof nodeDns.Resolver>,
	"cancel" | "setLocalAddress"
>;

const resolvers = new Map<string, DnsResolver>();

/**
 * Get the resolver for the options. Without resolver options, this is the
 * default Node.js resolver. A new resolver opens its own sockets, so keep each
 * configured resolver for reuse.
 */
function getResolver(options: DnsOptions): DnsResolver {
	const { timeout, tries } = options;
	if (!options.servers && timeout === undefined && tries === undefined) {
		return nodeDns;
	}

	// A new Resolver does not get the servers from dns.setServers(). Read them from
	// the module object, because setServers() replaces its functions.
	const servers = options.servers ?? nodeDns.getServers();
	const key = JSON.stringify([servers, timeout, tries]);
	const existing = resolvers.get(key);
	if (existing) {
		return existing;
	}

	const resolver = new nodeDns.Resolver({ timeout, tries });
	resolver.setServers(servers);
	if (resolvers.size >= MAX_RESOLVERS) {
		resolvers.delete(resolvers.keys().next().value as string);
	}
	resolvers.set(key, resolver);
	return resolver;
}

/**
 * Normalize a hostname: remove the spaces around it and the root dot, make it
 * lowercase, and convert an internationalized name to punycode.
 */
function normalizeHostname(input: string): string {
	let value = input.trim().toLowerCase();
	// domainToASCII changes some ASCII names (for example "1.2.3" to "1.2.0.3").
	// It gives "" for a name that is not valid.
	if (/[^ -~]/.test(value)) {
		value = domainToASCII(value) || value;
	}
	return value.endsWith(".") ? value.slice(0, -1) : value;
}

/**
 * Remove the `type` property that Node.js 24 adds to some records. Thus the
 * records have the same shape on each Node.js version.
 */
function withoutType<R extends object>(records: R[]): R[] {
	return records.map((record) => {
		const copy = { ...record } as R & { type?: string };
		delete copy.type;
		return copy;
	});
}

/**
 * Send the DNS query. The `ttl` is in seconds and is available only for `A` and
 * `AAAA` records.
 */
async function queryRecords(
	resolver: DnsResolver,
	hostname: string,
	type: DnsRecordType,
): Promise<{ records: unknown[]; ttl?: number }> {
	switch (type) {
		case "A":
		case "AAAA": {
			const answers =
				type === "A"
					? await resolver.resolve4(hostname, { ttl: true })
					: await resolver.resolve6(hostname, { ttl: true });
			return {
				records: answers.map((answer) => answer.address),
				ttl: Math.min(...answers.map((answer) => answer.ttl)),
			};
		}
		case "CAA":
			return { records: withoutType(await resolver.resolveCaa(hostname)) };
		case "CNAME":
			return { records: await resolver.resolveCname(hostname) };
		case "MX":
			return { records: withoutType(await resolver.resolveMx(hostname)) };
		case "NAPTR":
			return { records: withoutType(await resolver.resolveNaptr(hostname)) };
		case "NS":
			return { records: await resolver.resolveNs(hostname) };
		case "PTR":
			return {
				records: isIP(hostname)
					? await resolver.reverse(hostname)
					: await resolver.resolvePtr(hostname),
			};
		case "SOA":
			return { records: withoutType([await resolver.resolveSoa(hostname)]) };
		case "SRV":
			return { records: withoutType(await resolver.resolveSrv(hostname)) };
		case "TLSA": {
			const answers = await resolver.resolveTlsa(hostname);
			return {
				records: answers.map(({ certUsage, selector, match, data }) => ({
					certUsage,
					selector,
					match,
					data: Buffer.from(data).toString("hex"),
				})),
			};
		}
		case "TXT":
			return { records: await resolver.resolveTxt(hostname) };
		default:
			throw new TypeError(`Unsupported DNS record type: "${type}"`);
	}
}

/**
 * Get the TTL in milliseconds for a name that does not exist or has no records.
 */
function getNegativeTtl(options: DnsOptions): number {
	return shorthandToMilliseconds(
		options.negativeTtl ?? DEFAULT_NEGATIVE_TTL,
	) as number;
}

/**
 * Do a DNS lookup without the cache.
 */
async function runDns(
	query: string,
	type: DnsRecordType,
	options: DnsOptions,
): Promise<DnsResult> {
	const answer = await queryRecords(getResolver(options), query, type);

	let ttl: number;
	if (answer.records.length === 0) {
		// A CNAME record whose target has no address gives an empty answer.
		ttl = getNegativeTtl(options);
	} else if (options.ttl !== undefined) {
		ttl = shorthandToMilliseconds(options.ttl) as number;
	} else if (answer.ttl !== undefined) {
		ttl = answer.ttl * 1000;
	} else {
		ttl = shorthandToMilliseconds(options.defaultTtl ?? DEFAULT_TTL) as number;
	}

	return {
		query,
		type,
		records: answer.records as DnsResult["records"],
		ttl,
		expires: Date.now() + ttl,
	};
}

/**
 * Look up the DNS records of a hostname with the DNS resolver of Node.js. When
 * you give a cache, the cache keeps the result for the TTL of the records, and
 * concurrent lookups of the same records share one query.
 *
 * @param {string} hostname The hostname. For a `PTR` lookup, this can be an IP address.
 * @param {DnsOptions} options Optional lookup options.
 * @returns {Promise<DnsResult>} The records and their expiry time.
 */
export async function dns<T extends DnsRecordType = "A">(
	hostname: string,
	options: DnsOptions<T> = {},
): Promise<DnsResult<T>> {
	const query = normalizeHostname(hostname);
	const type: DnsRecordType = options.type ?? "A";
	const cache = options.caching === false ? undefined : options.cache;

	if (!cache) {
		return (await runDns(query, type, options)) as DnsResult<T>;
	}

	// Different servers can give different answers. dns.setServers() can also
	// change the default servers between two lookups.
	const servers = JSON.stringify(options.servers ?? nodeDns.getServers());
	const cacheKey = `dns:${type}:${servers}:${query}`;

	// Lookups share a query only when they use the same cache. Thus each cache
	// gets its own entry.
	const entry = await runLookup<DnsResult | CachedFailure>(
		`net:${cache.cacheId}:${cacheKey}`,
		options,
		async () => {
			const existing = await cache.get<DnsResult | CachedFailure>(cacheKey);
			if (existing) {
				return existing;
			}

			try {
				const result = await runDns(query, type, options);
				// A result with a TTL of zero is not valid for a subsequent lookup.
				if (result.ttl > 0) {
					await cache.set(cacheKey, result, result.ttl);
				}
				return result;
			} catch (error) {
				const { code, syscall, message } = error as NodeJS.ErrnoException;
				const negativeTtl = getNegativeTtl(options);
				if (NEGATIVE_CODES.has(code as string) && negativeTtl > 0) {
					const failure: CachedFailure = {
						failure: { code, syscall, message },
					};
					await cache.set(cacheKey, failure, negativeTtl);
				}
				throw error;
			}
		},
	);

	if ("failure" in entry) {
		const { message, ...details } = entry.failure;
		throw Object.assign(new Error(message), { ...details, hostname: query });
	}

	return entry as DnsResult<T>;
}
