import { Cacheable, type CacheableOptions } from "cacheable";
import { Hookified, type HookifiedOptions } from "hookified";
import type { CoalesceOptions } from "./coalesce.js";
import {
	type DnsOptions,
	type DnsRecordType,
	type DnsResult,
	dns,
} from "./dns.js";
import {
	type DataResponse,
	type FetchOptions,
	type Response as FetchResponse,
	fetch,
	makeResponse,
} from "./fetch.js";
import { type RdapOptions, type RdapResult, rdap } from "./rdap.js";
import { type WhoisOptions, type WhoisResult, whois } from "./whois.js";

export type NetFetchOptions = {
	/**
	 * Controls whether caching is enabled for this specific request.
	 * - `true`: Enable caching for this request
	 * - `false`: Disable caching for this request
	 * - `undefined`: Use default caching behavior based on the method (GET/HEAD are cached by default)
	 * @default undefined
	 */
	caching?: boolean;
	/**
	 * Custom function for converting JavaScript values to strings for this request.
	 * Overrides the instance-level stringify function if provided.
	 * @example
	 * // Use custom serialization for this request only
	 * stringify: (value) => superjson.stringify(value)
	 */
	stringify?: StringifyType;
	/**
	 * Custom function for parsing strings back to JavaScript values for this request.
	 * Overrides the instance-level parse function if provided.
	 * @example
	 * // Use custom parsing for this request only
	 * parse: (text) => superjson.parse(text)
	 */
	parse?: ParseType;
} & Omit<FetchOptions, "method" | "cache">;

export type CacheableNetOptions = {
	/**
	 * The cache instance or configuration options for caching responses.
	 * Can be either an existing Cacheable instance or options to create a new one.
	 * If not provided, a default Cacheable instance will be created.
	 * @default new Cacheable()
	 */
	cache?: Cacheable | CacheableOptions;
	/**
	 * Enable HTTP cache semantics for intelligent response caching.
	 *
	 * When enabled (default), fetch operations will:
	 * - Respect standard HTTP cache headers (Cache-Control, ETag, Last-Modified, Expires)
	 * - Store and validate cache policies according to RFC 7234
	 * - Handle conditional requests with If-None-Match and If-Modified-Since headers
	 * - Process 304 Not Modified responses to update cached entries
	 * - Only cache responses that are considered "storable" per HTTP specifications
	 * - Automatically revalidate stale cache entries when needed
	 * - **Set cache TTL based on HTTP headers (e.g., max-age directive)**
	 * - Refresh TTL when receiving 304 Not Modified responses
	 *
	 * When disabled, fetch operations will:
	 * - Use simple key-based caching without considering HTTP headers
	 * - Cache all successful GET responses regardless of cache directives
	 * - Never revalidate cached entries
	 * - Ignore cache-control directives from the server
	 * - **Use the default TTL from the Cacheable instance**
	 *
	 * @default true
	 */
	httpCachePolicy?: boolean;
	/**
	 * Custom function for converting JavaScript values to strings.
	 * This is used when serializing request bodies for POST, PUT, PATCH, and DELETE methods.
	 * Useful for handling complex data types that JSON.stringify doesn't support natively.
	 * @default JSON.stringify
	 * @example
	 * // Using superjson for enhanced serialization
	 * stringify: (value) => superjson.stringify(value)
	 */
	stringify?: StringifyType;
	/**
	 * Custom function for parsing strings back to JavaScript values.
	 * This is used when deserializing response bodies.
	 * Should be compatible with the stringify function for proper round-trip serialization.
	 * @default JSON.parse
	 * @example
	 * // Using superjson for enhanced parsing
	 * parse: (text) => superjson.parse(text)
	 */
	parse?: ParseType;
} & CoalesceOptions &
	HookifiedOptions;

/**
 * Function type for converting JavaScript values to strings.
 * Used for serializing request bodies and data.
 * @param value - The JavaScript value to stringify
 * @returns The string representation of the value
 */
export type StringifyType = (value: unknown) => string;

/**
 * Function type for parsing strings back to JavaScript values.
 * Used for deserializing response bodies.
 * @param value - The string to parse
 * @returns The parsed JavaScript value
 */
export type ParseType = (value: string) => unknown;

export class CacheableNet extends Hookified {
	private _cache: Cacheable = new Cacheable();
	private _httpCachePolicy = true;
	private _coalesce?: boolean;
	private _stringify: StringifyType = JSON.stringify;
	private _parse: ParseType = JSON.parse;

	constructor(options?: CacheableNetOptions) {
		super({ throwOnEmptyListeners: false, ...options });

		if (options?.cache) {
			this._cache =
				options.cache instanceof Cacheable
					? options.cache
					: new Cacheable(options.cache);
		}

		if (options?.httpCachePolicy !== undefined) {
			this._httpCachePolicy = options.httpCachePolicy;
		}

		this._coalesce = options?.coalesce;

		if (options?.stringify) {
			this._stringify = options?.stringify;
		}

		if (options?.parse) {
			this._parse = options?.parse;
		}
	}

	/**
	 * Get the stringify function used for converting objects to strings.
	 * @returns {StringifyType} The current stringify function
	 */
	public get stringify(): StringifyType {
		return this._stringify;
	}

	/**
	 * Set the stringify function for converting objects to strings.
	 * @param {StringifyType} value - The stringify function to use
	 */
	public set stringify(value: StringifyType) {
		this._stringify = value;
	}

	/**
	 * Get the parse function used for converting strings to objects.
	 * @returns {ParseType} The current parse function
	 */
	public get parse(): ParseType {
		return this._parse;
	}

	/**
	 * Set the parse function for converting strings to objects.
	 * @param {ParseType} value - The parse function to use
	 */
	public set parse(value: ParseType) {
		this._parse = value;
	}

	/**
	 * Get the Cacheable instance used for caching fetch operations.
	 * @returns {Cacheable} The current Cacheable instance
	 */
	public get cache(): Cacheable {
		return this._cache;
	}

	/**
	 * Set the Cacheable instance for caching fetch operations.
	 * @param {Cacheable} value - The Cacheable instance to use for caching
	 */
	public set cache(value: Cacheable) {
		this._cache = value;
	}

	/**
	 * Get the current HTTP cache policy setting.
	 * @returns {boolean} Whether HTTP cache semantics are enabled
	 */
	public get httpCachePolicy(): boolean {
		return this._httpCachePolicy;
	}

	/**
	 * Set whether to use HTTP cache semantics.
	 * @param {boolean} value - Enable or disable HTTP cache semantics
	 */
	public set httpCachePolicy(value: boolean) {
		this._httpCachePolicy = value;
	}

	/**
	 * Fetch data from a URL with optional request options. Will use the cache that is already set in the instance.
	 *
	 * When `httpCachePolicy` is enabled (default), cache entries will have their TTL
	 * set based on HTTP cache headers (e.g., Cache-Control: max-age). When disabled,
	 * the default TTL from the Cacheable instance is used.
	 *
	 * @param {string} url The URL to fetch.
	 * @param {Omit<FetchOptions, "cache">} options Optional request options.
	 * @returns {Promise<FetchResponse>} The response from the fetch.
	 */
	public async fetch(
		url: string,
		options?: Omit<FetchOptions, "cache">,
	): Promise<FetchResponse> {
		const fetchOptions: FetchOptions = {
			...options,
			cache: this._cache,
			httpCachePolicy: this._httpCachePolicy,
			coalesce: options?.coalesce ?? this._coalesce,
		};

		return fetch(url, fetchOptions);
	}

	/**
	 * Perform a GET request to a URL with optional request options. By default caching is enabled on all requests. To
	 * disable set `options.caching` to false.
	 * @param {string} url The URL to fetch.
	 * @param {NetFetchOptions} options Optional request options (method will be set to GET).
	 * @returns {Promise<DataResponse<T>>} The typed data and response from the fetch.
	 */
	public async get<T = unknown>(
		url: string,
		options?: NetFetchOptions,
	): Promise<DataResponse<T>> {
		const fetchOptions: FetchOptions = {
			...options,
			cache: this._cache,
			httpCachePolicy: this._httpCachePolicy,
			coalesce: options?.coalesce ?? this._coalesce,
			method: "GET",
		};

		// remove cache if they specify it
		if (options?.caching !== undefined) {
			delete fetchOptions.cache;
		}

		const response = await fetch(url, fetchOptions);

		const text = await response.text();
		let data: T;

		// Use custom parse function if provided, otherwise use instance parse
		const parseFn = options?.parse || this._parse;

		try {
			data = parseFn(text) as T;
		} catch {
			// If not JSON, return as is
			data = text as T;
		}

		// Create a new response with the text already consumed
		const newResponse = makeResponse(
			text,
			{
				status: response.status,
				statusText: response.statusText,
				headers: response.headers as HeadersInit,
			},
			{
				url: response.url,
				redirected: response.redirected,
				type: response.type,
			},
		);

		return {
			data,
			response: newResponse,
		};
	}

	/**
	 * Perform a POST request to a URL with data and optional request options. By default caching is not enabled. To enable it
	 * set `options.caching` to true. Note, setting caching to tru means it will not post if the data is the same.
	 * @param {string} url The URL to fetch.
	 * @param {unknown} data The data to send in the request body.
	 * @param {Omit<NetFetchOptions, "method" | "body" >} options Optional request options (method and body will be set).
	 * @returns {Promise<DataResponse<T>>} The typed data and response from the fetch.
	 */
	public async post<T = unknown>(
		url: string,
		data?: unknown,
		options?: Omit<NetFetchOptions, "method" | "body">,
	): Promise<DataResponse<T>> {
		// Automatically stringify data if it's an object and set appropriate headers
		let body: BodyInit | undefined;
		const headers = { ...options?.headers } as Record<string, string>;

		if (typeof data === "string") {
			body = data;
		} else if (
			data instanceof FormData ||
			data instanceof URLSearchParams ||
			data instanceof Blob
		) {
			body = data as BodyInit;
		} else {
			// Assume it's JSON data
			// Use custom stringify function if provided, otherwise use instance stringify
			const stringifyFn = options?.stringify || this._stringify;
			body = stringifyFn(data);
			// Set Content-Type to JSON if not already set
			this.setContentType(headers);
		}

		const fetchOptions: FetchOptions = {
			...options,
			headers,
			body: body as FetchOptions["body"],
			httpCachePolicy: this._httpCachePolicy,
			method: "POST",
		};

		// add the cache if caching is true
		if (options?.caching === true) {
			fetchOptions.cache = this._cache;
		}

		const response = await fetch(url, fetchOptions);
		const text = await response.text();
		let responseData: T;

		// Use custom parse function if provided, otherwise use instance parse
		const parseFn = options?.parse || this._parse;

		try {
			responseData = parseFn(text) as T;
		} catch {
			// If not JSON, return as is
			responseData = text as T;
		}

		// Create a new response with the text already consumed
		const newResponse = makeResponse(
			text,
			{
				status: response.status,
				statusText: response.statusText,
				headers: response.headers as HeadersInit,
			},
			{
				url: response.url,
				redirected: response.redirected,
				type: response.type,
			},
		);

		return {
			data: responseData,
			response: newResponse,
		};
	}

	/**
	 * Perform a HEAD request to a URL with optional request options. By default caching is enabled on all requests. To
	 * disable set `options.caching` to false.
	 * @param {string} url The URL to fetch.
	 * @param {NetFetchOptions} options Optional request options (method will be set to HEAD).
	 * @returns {Promise<FetchResponse>} The response from the fetch (no body).
	 */
	public async head(
		url: string,
		options?: NetFetchOptions,
	): Promise<FetchResponse> {
		const fetchOptions: FetchOptions = {
			...options,
			cache: this._cache,
			httpCachePolicy: this._httpCachePolicy,
			method: "HEAD",
		};

		// remove cache if they specify it
		if (options?.caching !== undefined && !options.caching) {
			delete fetchOptions.cache;
		}

		const response = await fetch(url, fetchOptions);
		return response;
	}

	/**
	 * Perform a PUT request to a URL with data and optional request options. By default caching is not enabled. To enable it
	 * set `options.caching` to true. Note, setting caching to true means it will not put if the data is the same.
	 * @param {string} url The URL to fetch.
	 * @param {unknown} data The data to send in the request body.
	 * @param {Omit<NetFetchOptions, 'method' | 'body'>} options Optional request options (method and body will be set).
	 * @returns {Promise<DataResponse<T>>} The typed data and response from the fetch.
	 */
	public async put<T = unknown>(
		url: string,
		data?: unknown,
		options?: Omit<NetFetchOptions, "method" | "body">,
	): Promise<DataResponse<T>> {
		// Automatically stringify data if it's an object and set appropriate headers
		let body: BodyInit | undefined;
		const headers = { ...options?.headers } as Record<string, string>;

		if (typeof data === "string") {
			body = data;
		} else if (
			data instanceof FormData ||
			data instanceof URLSearchParams ||
			data instanceof Blob
		) {
			body = data as BodyInit;
		} else {
			// Assume it's JSON data
			// Use custom stringify function if provided, otherwise use instance stringify
			const stringifyFn = options?.stringify || this._stringify;
			body = stringifyFn(data);
			// Set Content-Type to JSON if not already set
			this.setContentType(headers);
		}

		const fetchOptions: FetchOptions = {
			...options,
			headers,
			body: body as FetchOptions["body"],
			httpCachePolicy: this._httpCachePolicy,
			coalesce: options?.coalesce ?? this._coalesce,
			method: "PUT",
		};

		// add the cache if caching is true
		if (options?.caching === true) {
			fetchOptions.cache = this._cache;
		}

		const response = await fetch(url, fetchOptions);
		const text = await response.text();
		let responseData: T;

		// Use custom parse function if provided, otherwise use instance parse
		const parseFn = options?.parse || this._parse;

		try {
			responseData = parseFn(text) as T;
		} catch {
			// If not JSON, return as is
			responseData = text as T;
		}

		// Create a new response with the text already consumed
		const newResponse = makeResponse(
			text,
			{
				status: response.status,
				statusText: response.statusText,
				headers: response.headers as HeadersInit,
			},
			{
				url: response.url,
				redirected: response.redirected,
				type: response.type,
			},
		);

		return {
			data: responseData,
			response: newResponse,
		};
	}

	/**
	 * Perform a PATCH request to a URL with data and optional request options. By default caching is not enabled. To enable it
	 * set `options.caching` to true. Note, setting caching to true means it will not patch if the data is the same.
	 * @param {string} url The URL to fetch.
	 * @param {unknown} data The data to send in the request body.
	 * @param {Omit<NetFetchOptions, 'method' | 'body'>} options Optional request options (method and body will be set).
	 * @returns {Promise<DataResponse<T>>} The typed data and response from the fetch.
	 */
	public async patch<T = unknown>(
		url: string,
		data?: unknown,
		options?: Omit<NetFetchOptions, "method" | "body">,
	): Promise<DataResponse<T>> {
		// Automatically stringify data if it's an object and set appropriate headers
		let body: BodyInit | undefined;
		const headers = { ...options?.headers } as Record<string, string>;

		if (typeof data === "string") {
			body = data;
		} else if (
			data instanceof FormData ||
			data instanceof URLSearchParams ||
			data instanceof Blob
		) {
			body = data as BodyInit;
		} else {
			// Assume it's JSON data
			// Use custom stringify function if provided, otherwise use instance stringify
			const stringifyFn = options?.stringify || this._stringify;
			body = stringifyFn(data);
			// Set Content-Type to JSON if not already set
			this.setContentType(headers);
		}

		const fetchOptions: FetchOptions = {
			...options,
			headers,
			body: body as FetchOptions["body"],
			httpCachePolicy: this._httpCachePolicy,
			method: "PATCH",
		};

		// add the cache if caching is true
		if (options?.caching === true) {
			fetchOptions.cache = this._cache;
		}

		const response = await fetch(url, fetchOptions);
		const text = await response.text();
		let responseData: T;

		// Use custom parse function if provided, otherwise use instance parse
		const parseFn = options?.parse || this._parse;

		try {
			responseData = parseFn(text) as T;
		} catch {
			// If not JSON, return as is
			responseData = text as T;
		}

		// Create a new response with the text already consumed
		const newResponse = makeResponse(
			text,
			{
				status: response.status,
				statusText: response.statusText,
				headers: response.headers as HeadersInit,
			},
			{
				url: response.url,
				redirected: response.redirected,
				type: response.type,
			},
		);

		return {
			data: responseData,
			response: newResponse,
		};
	}

	/**
	 * Perform a DELETE request to a URL with optional data and request options. By default caching is not enabled. To enable it
	 * set `options.caching` to true. Note, setting caching to true means it will not delete if the data is the same.
	 * @param {string} url The URL to fetch.
	 * @param {unknown} data Optional data to send in the request body.
	 * @param {Omit<NetFetchOptions, 'method' | 'body'>} options Optional request options (method and body will be set).
	 * @returns {Promise<DataResponse<T>>} The typed data and response from the fetch.
	 */
	public async delete<T = unknown>(
		url: string,
		data?: unknown,
		options?: Omit<NetFetchOptions, "method" | "body">,
	): Promise<DataResponse<T>> {
		// Automatically stringify data if it's provided and set appropriate headers
		let body: BodyInit | undefined;
		const headers = { ...options?.headers } as Record<string, string>;

		if (data !== undefined) {
			if (typeof data === "string") {
				body = data;
			} else if (
				data instanceof FormData ||
				data instanceof URLSearchParams ||
				data instanceof Blob
			) {
				body = data as BodyInit;
			} else {
				// Assume it's JSON data
				// Use custom stringify function if provided, otherwise use instance stringify
				const stringifyFn = options?.stringify || this._stringify;
				body = stringifyFn(data);
				// Set Content-Type to JSON if not already set
				this.setContentType(headers);
			}
		}

		const fetchOptions: FetchOptions = {
			...options,
			headers,
			body: body as FetchOptions["body"],
			httpCachePolicy: this._httpCachePolicy,
			method: "DELETE",
		};

		// add the cache if caching is true
		if (options?.caching === true) {
			fetchOptions.cache = this._cache;
		}

		const response = await fetch(url, fetchOptions);
		const text = await response.text();
		let responseData: T;

		// Use custom parse function if provided, otherwise use instance parse
		const parseFn = options?.parse || this._parse;

		try {
			responseData = parseFn(text) as T;
		} catch {
			// If not JSON, return as is
			responseData = text as T;
		}

		// Create a new response with the text already consumed
		const newResponse = makeResponse(
			text,
			{
				status: response.status,
				statusText: response.statusText,
				headers: response.headers as HeadersInit,
			},
			{
				url: response.url,
				redirected: response.redirected,
				type: response.type,
			},
		);

		return {
			data: responseData,
			response: newResponse,
		};
	}

	/**
	 * Perform a WHOIS lookup for a domain, IP address, or ASN, returning both the
	 * raw text and parsed JSON fields. Uses the instance cache so repeated lookups
	 * are served from cache and concurrent identical lookups are coalesced. To
	 * disable caching for a single lookup, set `options.caching` to false.
	 * @param {string} query The domain, URL, IP address, or ASN to look up.
	 * @param {WhoisOptions} options Optional lookup options.
	 * @returns {Promise<WhoisResult>} The raw text and parsed fields.
	 */
	public async whois(
		query: string,
		options?: WhoisOptions,
	): Promise<WhoisResult> {
		const whoisOptions: WhoisOptions = {
			...options,
			cache: this._cache,
			coalesce: options?.coalesce ?? this._coalesce,
		};

		// remove cache if they explicitly disable caching
		if (options?.caching === false) {
			delete whoisOptions.cache;
		}

		return whois(query, whoisOptions);
	}

	/**
	 * Perform an RDAP lookup for a domain, IP address, or ASN, returning both the
	 * raw JSON text and the parsed object. Uses the instance cache so repeated
	 * lookups are served from cache and concurrent identical lookups are
	 * coalesced. To disable caching for a single lookup, set `options.caching` to
	 * false.
	 * @param {string} query The domain, URL, IP address, or ASN to look up.
	 * @param {RdapOptions} options Optional lookup options.
	 * @returns {Promise<RdapResult>} The raw JSON text and parsed data.
	 */
	public async rdap(query: string, options?: RdapOptions): Promise<RdapResult> {
		const rdapOptions: RdapOptions = {
			...options,
			cache: this._cache,
			coalesce: options?.coalesce ?? this._coalesce,
		};

		// remove cache if they explicitly disable caching
		if (options?.caching === false) {
			delete rdapOptions.cache;
		}

		return rdap(query, rdapOptions);
	}

	/**
	 * Look up the DNS records of a hostname. The instance cache keeps the result
	 * for the TTL of the records, and concurrent lookups of the same records share
	 * one query. To disable the cache for one lookup, set `options.caching` to
	 * false.
	 * @param {string} hostname The hostname. For a `PTR` lookup, this can be an IP address.
	 * @param {DnsOptions} options Optional lookup options. The default type is `A`.
	 * @returns {Promise<DnsResult>} The records and their expiry time.
	 */
	public async dns<T extends DnsRecordType = "A">(
		hostname: string,
		options?: DnsOptions<T>,
	): Promise<DnsResult<T>> {
		return dns(hostname, {
			...options,
			cache: this._cache,
			coalesce: options?.coalesce ?? this._coalesce,
		});
	}

	/**
	 * Sets the Content-Type header if not already set.
	 * Checks both "Content-Type" and "content-type" to handle case variations.
	 * @param headers - The headers object to modify
	 * @param contentType - The content type to set (defaults to "application/json")
	 * @private
	 */
	private setContentType(
		headers: Record<string, string>,
		contentType = "application/json",
	): void {
		/* v8 ignore next -- @preserve */
		if (!headers["Content-Type"] && !headers["content-type"]) {
			headers["Content-Type"] = contentType;
		}
	}
}

export const Net = CacheableNet;
export {
	type DnsOptions,
	type DnsRecordMap,
	type DnsRecordType,
	type DnsResult,
	type DnsTlsaRecord,
	dns,
} from "./dns.js";
export {
	type DataResponse,
	del,
	type FetchOptions,
	type FetchRequestInit,
	fetch,
	type GetResponse,
	get,
	head,
	patch,
	post,
	type Response as FetchResponse,
} from "./fetch.js";
export {
	RdapError,
	type RdapErrorCode,
	type RdapOptions,
	type RdapResult,
	rdap,
} from "./rdap.js";
export {
	detectQueryType,
	normalizeWhoisQuery,
	parseWhois,
	type QueryWhoisServerOptions,
	queryWhoisServer,
	type WhoisFields,
	type WhoisHop,
	type WhoisOptions,
	type WhoisQueryType,
	type WhoisResult,
	whois,
	whoisRaw,
} from "./whois.js";
