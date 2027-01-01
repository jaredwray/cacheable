import type { Cacheable } from "cacheable";
import CachePolicy from "http-cache-semantics";
import type { RequestInit, Response as UndiciResponse } from "undici";
import { type CoalesceOptions, runLookup } from "./coalesce.js";

// Use the runtime's own fetch so body classes (FormData, Blob, File,
// URLSearchParams, ReadableStream) come from the same realm. Importing
// fetch from a standalone undici version causes its instanceof checks to
// reject globals from Node's bundled undici, leading to FormData being
// silently coerced to "[object FormData]" with Content-Type: text/plain.
const runtimeFetch = globalThis.fetch.bind(globalThis) as unknown as (
	input: string,
	init?: RequestInit,
) => Promise<UndiciResponse>;

// Statuses that must not carry a response body. Reconstructing one of these
// with a non-null body (e.g. the "" returned by response.text() on a 304/204)
// throws in the Response constructor, so callers coerce the body to null.
const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

/**
 * Reconstruct a `Response` while preserving the properties the WHATWG
 * `Response` constructor does not let you set. Native `fetch` exposes the final
 * URL via `response.url`; rebuilding with `new Response()` resets it to "".
 * We reattach `url` (and `redirected`/`type` when rebuilding from a live
 * response) so callers see the same shape native `fetch` returns.
 *
 * @param body The response body.
 * @param init Standard response init (status, statusText, headers).
 * @param source Optional source values to reattach (url, redirected, type).
 * @returns A Response with native-`fetch` properties preserved.
 */
export function makeResponse(
	body: BodyInit | null | undefined,
	init: { status?: number; statusText?: string; headers?: HeadersInit },
	source: { url: string; redirected?: boolean; type?: string },
): UndiciResponse {
	// Null-body statuses (204/304/…) cannot carry a body; coerce to null so a
	// reconstructed conditional/empty response is returned instead of throwing.
	const safeBody =
		init.status !== undefined && NULL_BODY_STATUSES.has(init.status)
			? null
			: body;
	const response = new Response(safeBody, init);

	// `url` is always known (the request URL or the live response's final URL).
	Object.defineProperty(response, "url", {
		value: source.url,
		configurable: true,
		enumerable: true,
	});

	// `redirected`/`type` are only known when rebuilding from a live response.
	if (source.redirected !== undefined) {
		Object.defineProperty(response, "redirected", {
			value: source.redirected,
			configurable: true,
			enumerable: true,
		});
	}

	if (source.type !== undefined) {
		Object.defineProperty(response, "type", {
			value: source.type,
			configurable: true,
			enumerable: true,
		});
	}

	return response as unknown as UndiciResponse;
}

export type FetchOptions = Omit<RequestInit, "cache"> & {
	cache?: Cacheable;
	/**
	 * Enable HTTP cache semantics for intelligent response caching.
	 *
	 * When enabled (default), the fetch function will:
	 * - Respect standard HTTP cache headers (Cache-Control, ETag, Last-Modified, Expires)
	 * - Store and validate cache policies according to RFC 7234
	 * - Handle conditional requests with If-None-Match and If-Modified-Since headers
	 * - Process 304 Not Modified responses to update cached entries
	 * - Only cache responses that are considered "storable" per HTTP specifications
	 * - Automatically revalidate stale cache entries when needed
	 * - **Set cache TTL based on HTTP headers (e.g., max-age directive)**
	 * - Refresh TTL when receiving 304 Not Modified responses
	 *
	 * When disabled, the fetch function will:
	 * - Use simple key-based caching without considering HTTP headers
	 * - Cache all successful GET responses regardless of cache directives
	 * - Never revalidate cached entries
	 * - Ignore cache-control directives from the server
	 * - **Use the default TTL from the Cacheable instance**
	 *
	 * @default true
	 */
	httpCachePolicy?: boolean;
} & CoalesceOptions;

// CachePolicy reads header names in lowercase. The cache is shared.
// Build a lowercase record before each CachePolicy call.
// A capital Authorization name, a Headers object, and an array of pairs
// must all show the credential.
function normalizeRequestHeaders(
	headers: RequestInit["headers"],
): Record<string, string> {
	if (!headers) {
		return {};
	}

	return Object.fromEntries(new Headers(headers).entries());
}

// The time that the cache keeps a response with a lifetime of zero.
const REVALIDATION_TTL = 24 * 60 * 60 * 1000;

/**
 * Gives the ttl for a response and its policy. The next request must revalidate a response with a
 * lifetime of zero, thus the cache keeps it. The limit makes sure that it is not permanent.
 */
function getPolicyTtl(policy: CachePolicy): number {
	return policy.timeToLive() || REVALIDATION_TTL;
}

/**
 * Fetch data from a URL with optional request options.
 *
 * When `httpCachePolicy` is enabled (default), cache entries will have their TTL
 * set based on HTTP cache headers (e.g., Cache-Control: max-age). When disabled,
 * the default TTL from the Cacheable instance is used.
 *
 * If no cache is provided, the request will be made without any caching.
 *
 * @param {string} url The URL to fetch.
 * @param {FetchOptions} options Optional request options. If `cache` is not provided, no caching will be used.
 * @returns {Promise<UndiciResponse>} The response from the fetch.
 */
export async function fetch(
	url: string,
	options?: FetchOptions,
): Promise<UndiciResponse> {
	const fetchOptions: RequestInit = {
		...options,
		cache: "no-cache",
	};

	// If no cache provided, skip all caching logic. Like native fetch, the
	// response is returned regardless of status (no throw on non-2xx).
	if (!options?.cache) {
		return runtimeFetch(url, fetchOptions);
	}

	// Skip caching for POST, PATCH, DELETE, and HEAD requests
	if (
		options.method === "POST" ||
		options.method === "PATCH" ||
		options.method === "DELETE" ||
		options.method === "HEAD"
	) {
		return runtimeFetch(url, fetchOptions);
	}

	const httpCachePolicy = options.httpCachePolicy !== false; // Default to true
	const method = options.method || "GET";

	// Create a cache key that includes the method
	const cacheKey = `${method}:${url}`;

	type CachedResponse = {
		body: string;
		status: number;
		statusText: string;
		headers: Record<string, string>;
		// Native-fetch metadata persisted so cache hits report the same final URL
		// (after redirects) and redirected/type as the original cache miss.
		url?: string;
		redirected?: boolean;
		type?: string;
	};

	if (!httpCachePolicy) {
		// Simple caching without HTTP cache semantics. Coalesce concurrent misses
		// for the same key so we don't stampede the origin (like Cacheable.getOrSet
		// did before), return cached data when present, and only store successful
		// responses. Non-2xx responses are returned (like native fetch) but never
		// cached. Each caller rebuilds its own Response from the shared data so the
		// body can be consumed independently.
		// Capture the (now-narrowed) cache so it stays non-undefined inside the
		// coalesce closure, where TypeScript would otherwise widen it again.
		const cache = options.cache;
		const cachedData = await runLookup<CachedResponse>(
			`net:simple:${cacheKey}`,
			options,
			async () => {
				const existing = await cache.get<CachedResponse>(cacheKey);
				if (existing) {
					return existing;
				}

				const response = await runtimeFetch(url, fetchOptions);
				const result: CachedResponse = {
					body: await response.text(),
					status: response.status,
					statusText: response.statusText,
					headers: Object.fromEntries(response.headers.entries()),
					url: response.url,
					redirected: response.redirected,
					type: response.type,
				};

				if (response.ok) {
					await cache.set(cacheKey, result);
				}

				return result;
			},
		);

		return makeResponse(
			cachedData.body,
			{
				status: cachedData.status,
				statusText: cachedData.statusText,
				headers: cachedData.headers,
			},
			{
				url: cachedData.url ?? url,
				redirected: cachedData.redirected,
				type: cachedData.type,
			},
		);
	}

	// HTTP cache semantics enabled
	const policyKey = `${cacheKey}:policy`;

	// Try to get cached response and policy
	const [cachedResponse, cachedPolicyData] = await Promise.all([
		options.cache.get<CachedResponse>(cacheKey),
		options.cache.get(policyKey),
	]);

	let policy: CachePolicy | undefined;
	let cachedBody: string | undefined;
	let cachedStatus: number | undefined;
	let cachedStatusText: string | undefined;
	let cachedHeaders: Record<string, string> | undefined;
	let cachedUrl: string | undefined;
	let cachedRedirected: boolean | undefined;
	let cachedType: string | undefined;

	if (cachedPolicyData && cachedResponse) {
		// Deserialize the policy
		policy = CachePolicy.fromObject(
			cachedPolicyData as CachePolicy.CachePolicyObject,
		);
		cachedBody = cachedResponse.body;
		cachedStatus = cachedResponse.status;
		cachedStatusText = cachedResponse.statusText;
		cachedHeaders = cachedResponse.headers;
		cachedUrl = cachedResponse.url;
		cachedRedirected = cachedResponse.redirected;
		cachedType = cachedResponse.type;
	}

	// Prepare the request for http-cache-semantics.
	// Use the lowercase record on the origin request too.
	// A spread of a Headers object or an array drops Authorization.
	const requestHeaders = normalizeRequestHeaders(fetchOptions.headers);
	const request = {
		url,
		method,
		headers: requestHeaders,
	};

	// Check if we have a valid cached response
	if (policy?.satisfiesWithoutRevalidation(request)) {
		// Return cached response with updated headers
		const headers = policy.responseHeaders();
		return makeResponse(
			cachedBody,
			{
				status: cachedStatus,
				statusText: cachedStatusText,
				headers: headers as HeadersInit,
			},
			{ url: cachedUrl ?? url, redirected: cachedRedirected, type: cachedType },
		);
	}

	// Check if we need revalidation
	let revalidationHeaders = {};
	if (policy?.revalidationHeaders(request)) {
		revalidationHeaders = policy.revalidationHeaders(request);
	}

	// Make the fetch request
	const response = await runtimeFetch(url, {
		...fetchOptions,
		headers: {
			...requestHeaders,
			...revalidationHeaders,
		},
	});

	// Handle 304 Not Modified
	if (response.status === 304 && policy) {
		// Update the policy with the revalidation response
		const { policy: updatedPolicy, modified } = policy.revalidatedPolicy(
			request,
			{
				status: response.status,
				headers: Object.fromEntries(response.headers.entries()),
			},
		);

		/* v8 ignore next -- @preserve */
		if (!modified) {
			// Calculate new TTL from updated policy
			const ttl = getPolicyTtl(updatedPolicy);

			// Store updated policy with new TTL
			await options.cache.set(policyKey, updatedPolicy.toObject(), ttl);

			// Also refresh the cached response TTL
			await options.cache.set(
				cacheKey,
				{
					body: cachedBody,
					status: cachedStatus,
					statusText: cachedStatusText,
					headers: cachedHeaders,
					url: cachedUrl,
					redirected: cachedRedirected,
					type: cachedType,
				},
				ttl,
			);

			// Return cached response with updated headers
			const headers = updatedPolicy.responseHeaders();
			return makeResponse(
				cachedBody,
				{
					status: cachedStatus,
					statusText: cachedStatusText,
					headers: headers as HeadersInit,
				},
				{
					url: cachedUrl ?? url,
					redirected: cachedRedirected,
					type: cachedType,
				},
			);
		}
	}

	// Read the response body. Like native fetch, non-2xx responses are returned.
	const body = await response.text();

	// Per the documented contract, error responses are returned to the caller but
	// never cached — even though RFC 7234 would consider some (404/410/501/…)
	// storable. Return early so no policy is created or stored for them.
	if (!response.ok) {
		return makeResponse(
			body,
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
	}

	// Create response object for http-cache-semantics
	const responseForPolicy = {
		status: response.status,
		statusText: response.statusText,
		headers: Object.fromEntries(response.headers.entries()),
	};

	// Create a new cache policy
	const newPolicy = new CachePolicy(request, responseForPolicy);

	// Check if the response is cacheable
	if (newPolicy.storable()) {
		// Calculate TTL from cache policy
		const ttl = getPolicyTtl(newPolicy);

		// Store the response and policy with appropriate TTL
		await Promise.all([
			options.cache.set(
				cacheKey,
				{
					body,
					status: response.status,
					statusText: response.statusText,
					headers: responseForPolicy.headers,
					url: response.url,
					redirected: response.redirected,
					type: response.type,
				},
				ttl,
			),
			options.cache.set(policyKey, newPolicy.toObject(), ttl),
		]);
	}

	// Return the response
	return makeResponse(
		body,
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
}

export type DataResponse<T = unknown> = {
	data: T;
	response: UndiciResponse;
};

// Keep GetResponse as an alias for backward compatibility
export type GetResponse<T = unknown> = DataResponse<T>;

/**
 * Perform a GET request to a URL with optional request options.
 * @param {string} url The URL to fetch.
 * @param {Omit<FetchOptions, 'method'>} options Optional request options. The `cache` property is required.
 * @returns {Promise<DataResponse<T>>} The typed data and response from the fetch.
 */
export async function get<T = unknown>(
	url: string,
	options: Omit<FetchOptions, "method">,
): Promise<DataResponse<T>> {
	const response = await fetch(url, { ...options, method: "GET" });
	const text = await response.text();
	let data: T;

	try {
		data = JSON.parse(text) as T;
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
 * Perform a POST request to a URL with data and optional request options.
 * @param {string} url The URL to fetch.
 * @param {unknown} data The data to send in the request body.
 * @param {Omit<FetchOptions, 'method' | 'body'>} options Optional request options. The `cache` property is required.
 * @returns {Promise<DataResponse<T>>} The typed data and response from the fetch.
 */
export async function post<T = unknown>(
	url: string,
	data: unknown,
	options: Omit<FetchOptions, "method" | "body">,
): Promise<DataResponse<T>> {
	// Automatically stringify data if it's an object and set appropriate headers
	let body: BodyInit | undefined;
	const headers = { ...options.headers } as Record<string, string>;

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
		body = JSON.stringify(data);
		// Set Content-Type to JSON if not already set
		/* v8 ignore next -- @preserve */
		if (!headers["Content-Type"] && !headers["content-type"]) {
			headers["Content-Type"] = "application/json";
		}
	}

	const response = await fetch(url, {
		...options,
		headers,
		body: body as RequestInit["body"],
		method: "POST",
	});
	const text = await response.text();
	let responseData: T;

	try {
		responseData = JSON.parse(text) as T;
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
 * Perform a PATCH request to a URL with data and optional request options.
 * @param {string} url The URL to fetch.
 * @param {unknown} data The data to send in the request body.
 * @param {Omit<FetchOptions, 'method' | 'body'>} options Optional request options. The `cache` property is required.
 * @returns {Promise<DataResponse<T>>} The typed data and response from the fetch.
 */
export async function patch<T = unknown>(
	url: string,
	data: unknown,
	options: Omit<FetchOptions, "method" | "body">,
): Promise<DataResponse<T>> {
	// Automatically stringify data if it's an object and set appropriate headers
	let body: BodyInit | undefined;
	const headers = { ...options.headers } as Record<string, string>;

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
		/* v8 ignore next -- @preserve */
		body = JSON.stringify(data);
		// Set Content-Type to JSON if not already set
		/* v8 ignore next -- @preserve */
		if (!headers["Content-Type"] && !headers["content-type"]) {
			headers["Content-Type"] = "application/json";
		}
	}

	const response = await fetch(url, {
		...options,
		headers,
		body: body as RequestInit["body"],
		method: "PATCH",
	});
	const text = await response.text();
	let responseData: T;

	try {
		responseData = JSON.parse(text) as T;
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
 * Perform a DELETE request to a URL with optional data and request options.
 * @param {string} url The URL to fetch.
 * @param {unknown} data Optional data to send in the request body.
 * @param {Omit<FetchOptions, 'method' | 'body'>} options Optional request options. The `cache` property is required.
 * @returns {Promise<DataResponse<T>>} The typed data and response from the fetch.
 */
export async function del<T = unknown>(
	url: string,
	data?: unknown,
	options?: Omit<FetchOptions, "method" | "body">,
): Promise<DataResponse<T>> {
	// Handle the case where data is not provided (second param is options)
	let actualData: unknown;
	let actualOptions: Omit<FetchOptions, "method" | "body">;

	if (
		data !== undefined &&
		typeof data === "object" &&
		data !== null &&
		"cache" in data
	) {
		// Second parameter is options, not data
		actualData = undefined;
		actualOptions = data as Omit<FetchOptions, "method" | "body">;
	} else if (options) {
		// Normal case: data and options provided
		actualData = data;
		actualOptions = options;
	} else {
		// No options provided
		throw new Error("Fetch options must include a cache instance or options.");
	}

	// Automatically stringify data if it's provided and set appropriate headers
	let body: BodyInit | undefined;
	const headers = { ...actualOptions.headers } as Record<string, string>;

	if (actualData !== undefined) {
		if (typeof actualData === "string") {
			body = actualData;
		} else if (
			actualData instanceof FormData ||
			actualData instanceof URLSearchParams ||
			actualData instanceof Blob
		) {
			body = actualData as BodyInit;
		} else {
			// Assume it's JSON data
			/* v8 ignore next -- @preserve */
			body = JSON.stringify(actualData);
			// Set Content-Type to JSON if not already set
			/* v8 ignore next -- @preserve */
			if (!headers["Content-Type"] && !headers["content-type"]) {
				headers["Content-Type"] = "application/json";
			}
		}
	}

	const response = await fetch(url, {
		...actualOptions,
		headers,
		body: body as RequestInit["body"],
		method: "DELETE",
	});
	const text = await response.text();
	let responseData: T;

	try {
		responseData = JSON.parse(text) as T;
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
 * Perform a HEAD request to a URL with optional request options.
 * @param {string} url The URL to fetch.
 * @param {Omit<FetchOptions, 'method'>} options Optional request options. The `cache` property is required.
 * @returns {Promise<UndiciResponse>} The response from the fetch (no body).
 */
export async function head(
	url: string,
	options: Omit<FetchOptions, "method">,
): Promise<UndiciResponse> {
	const response = await fetch(url, { ...options, method: "HEAD" });
	return response;
}

export type Response = UndiciResponse;
export type { RequestInit as FetchRequestInit } from "undici";
