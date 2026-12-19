// biome-ignore-all lint/suspicious/noImplicitAnyLet: legacy format
// biome-ignore-all lint/suspicious/noExplicitAny: legacy format
import crypto from "node:crypto";
import EventEmitter from "node:events";
import type { IncomingMessage } from "node:http";
import stream, { PassThrough as PassThroughStream } from "node:stream";
import urlLib, { URL } from "node:url";
import { getStreamAsBuffer } from "get-stream";
import CachePolicy from "http-cache-semantics";
import { detectKeyv, detectKeyvStorage, Keyv } from "keyv";
import mimicResponse from "mimic-response";
import normalizeUrl from "normalize-url";
import Response from "responselike";
import {
	type CacheableOptions,
	CacheError,
	type CacheResponse,
	type CacheValue,
	type Emitter,
	RequestError,
	type RequestFn,
	type UrlOption,
} from "./types.js";

type Function_ = (...arguments_: any[]) => any;

class CacheableRequest {
	cache: Keyv;
	cacheRequest: RequestFn;
	hooks: Map<string, Function_> = new Map<string, Function_>();
	constructor(cacheRequest: RequestFn, cacheAdapter?: any) {
		// A Keyv 6 instance from a different copy of the module is not an `instanceof Keyv`.
		const keyv = detectKeyv(cacheAdapter);
		if (keyv.compatible) {
			this.cache = cacheAdapter;
		} else {
			// Only a Keyv instance has these three properties. A storage adapter does not.
			const isOtherKeyv =
				keyv.properties.hooks && keyv.properties.stats && cacheAdapter.store;
			const isStore =
				cacheAdapter?.capabilities?.expires === true ||
				detectKeyvStorage(cacheAdapter).compatible;
			if (cacheAdapter && (isOtherKeyv || !isStore)) {
				throw new TypeError(
					"The store is not compatible with Keyv 6. Use a Keyv 6 instance, a Keyv storage adapter, or a Map.",
				);
			}

			this.cache = new Keyv<any>({
				store: cacheAdapter || undefined,
				namespace: "cacheable-request",
			});
			// Keyv 6 throws the error when it emits `error` and no listener exists. The
			// storage adapter can emit `error` at any time, for example when a connection stops.
			this.cache.on("error", () => {
				/* do nothing */
			});
		}

		this.request = this.request.bind(this);
		this.cacheRequest = cacheRequest;
	}

	request =
		() =>
		(
			options: CacheableOptions,
			callback?: (response: CacheResponse) => void,
		): Emitter => {
			let url;
			if (typeof options === "string") {
				url = normalizeUrlObject(parseWithWhatwg(options));
				options = {};
			} else if (options instanceof urlLib.URL) {
				url = normalizeUrlObject(parseWithWhatwg(options.toString()));
				options = {};
			} else {
				const [pathname, ...searchParts] = (options.path ?? "").split("?");
				const search =
					searchParts.length > 0 ? `?${searchParts.join("?")}` : "";
				url = normalizeUrlObject({ ...options, pathname, search });
			}

			options = {
				headers: {},
				method: "GET",
				cache: true,
				strictTtl: false,
				automaticFailover: false,
				...options,
				...urlObjectToRequestOptions(url),
			};
			options.headers = Object.fromEntries(
				entries(options.headers).map(([key, value]) => [
					(key as string).toLowerCase(),
					value,
				]),
			);
			const ee: Emitter = new EventEmitter() as Emitter;
			const normalizedUrlString = normalizeUrl(urlLib.format(url), {
				stripWWW: false,
				removeTrailingSlash: false,
				stripAuthentication: false,
			});
			let key = `${options.method}:${normalizedUrlString}`;
			// POST, PATCH, and PUT requests may be cached, depending on the response
			// cache-control headers. As a result, the body of the request should be
			// added to the cache key in order to avoid collisions.
			if (
				options.body &&
				options.method !== undefined &&
				["POST", "PATCH", "PUT"].includes(options.method)
			) {
				if (options.body instanceof stream.Readable) {
					// Streamed bodies should completely skip the cache because they may
					// or may not be hashable and in either case the stream would need to
					// close before the cache key could be generated.
					options.cache = false;
				} else {
					key += `:${crypto.createHash("sha256").update(options.body).digest("hex")}`;
				}
			}

			const cacheOperation = async <T>(
				operation: (cache: Keyv) => Promise<T>,
			): Promise<T> => runCacheOperation(this.cache, operation);

			let revalidate: any = false;
			let madeRequest = false;
			const makeRequest = (options_: any) => {
				madeRequest = true;
				let requestErrored = false;
				/* c8 ignore next 4 */
				let requestErrorCallback: (...arguments_: any[]) => void = () => {
					/* do nothing */
				};

				const requestErrorPromise = new Promise<void>((resolve) => {
					requestErrorCallback = () => {
						if (!requestErrored) {
							requestErrored = true;
							resolve();
						}
					};
				});
				const handler = async (response: any) => {
					if (revalidate) {
						response.status = response.statusCode;
						const originalPolicy = CachePolicy.fromObject(
							revalidate.cachePolicy,
						);
						const revalidatedPolicy = originalPolicy.revalidatedPolicy(
							options_,
							response,
						);
						if (!revalidatedPolicy.modified) {
							response.resume();
							await new Promise((resolve) => {
								// Skipping 'error' handler cause 'error' event should't be emitted for 304 response
								response.once("end", resolve);
							});
							// Get headers from revalidated policy
							const headers = convertHeaders(
								revalidatedPolicy.policy.responseHeaders(),
							);

							// Preserve headers from the original cached response that may have been
							// lost during revalidation (e.g., content-encoding, content-type, etc.)
							// This works around a limitation in http-cache-semantics where some headers
							// are not preserved when a 304 response has minimal headers
							const originalHeaders = convertHeaders(
								originalPolicy.responseHeaders(),
							);

							// Headers that should be preserved from the cached response
							// according to RFC 7232 section 4.1
							const preserveHeaders = [
								"content-encoding",
								"content-type",
								"content-length",
								"content-language",
								"content-location",
								"etag",
							];

							for (const headerName of preserveHeaders) {
								if (
									originalHeaders[headerName] !== undefined &&
									headers[headerName] === undefined
								) {
									headers[headerName] = originalHeaders[headerName];
								}
							}

							response = new Response({
								statusCode: revalidate.statusCode,
								headers,
								body: revalidate.body,
								url: revalidate.url,
							});
							response.cachePolicy = revalidatedPolicy.policy;
							response.fromCache = true;
						}
					}

					if (!response.fromCache) {
						// http-cache-semantics reads the status code from `status`, not `statusCode`
						response.status = response.statusCode;
						response.cachePolicy = new CachePolicy(
							options_,
							response,
							options_,
						);
						response.fromCache = false;
					}

					let clonedResponse;
					if (options_.cache && response.cachePolicy.storable()) {
						clonedResponse = cloneResponse(response);
						(async () => {
							try {
								const bodyPromise = getStreamAsBuffer(response);
								await Promise.race([
									requestErrorPromise,
									new Promise((resolve) => response.once("end", resolve)),
									new Promise((resolve) => response.once("close", resolve)),
								]);
								const body = await bodyPromise;
								let value: CacheValue = {
									url: response.url,
									statusCode: response.fromCache
										? revalidate.statusCode
										: response.statusCode,
									body,
									cachePolicy: response.cachePolicy.toObject(),
								};
								let ttl = options_.strictTtl
									? response.cachePolicy.timeToLive()
									: undefined;
								if (options_.maxTtl) {
									ttl = ttl ? Math.min(ttl, options_.maxTtl) : options_.maxTtl;
								}

								if (this.hooks.size > 0) {
									for (const key_ of this.hooks.keys()) {
										value = await this.runHook(key_, value, response);
									}
								}

								await cacheOperation(async (cache) =>
									cache.set(key, value, ttl),
								);
								/* c8 ignore next -- @preserve */
							} catch (error: any) {
								/* c8 ignore next -- @preserve */
								ee.emit("error", new CacheError(error));
								/* c8 ignore next -- @preserve */
							}
						})();
					} else if (options_.cache && revalidate) {
						(async () => {
							try {
								await cacheOperation(async (cache) => cache.delete(key));
								/* c8 ignore next -- @preserve */
							} catch (error: any) {
								/* c8 ignore next -- @preserve */
								ee.emit("error", new CacheError(error));
								/* c8 ignore next -- @preserve */
							}
						})();
					}

					ee.emit("response", clonedResponse ?? response);
					if (typeof callback === "function") {
						callback(clonedResponse ?? response);
					}
				};

				try {
					const request_ = this.cacheRequest(options_, handler);
					request_.once("error", requestErrorCallback);
					request_.once("abort", requestErrorCallback);
					request_.once("destroy", requestErrorCallback);
					ee.emit("request", request_);
				} catch (error: any) {
					ee.emit("error", new RequestError(error));
				}
			};

			(async () => {
				const get = async (options_: any) => {
					await Promise.resolve();
					const cacheEntry = options_.cache
						? await cacheOperation(async (cache) => cache.get(key))
						: undefined;

					if (cacheEntry === undefined && !options_.forceRefresh) {
						makeRequest(options_);
						return;
					}

					const policy = CachePolicy.fromObject(
						(cacheEntry as CacheValue).cachePolicy,
					);
					if (
						policy.satisfiesWithoutRevalidation(options_) &&
						!options_.forceRefresh
					) {
						const headers = convertHeaders(policy.responseHeaders());
						const bodyBuffer = (cacheEntry as CacheValue).body;
						const body = Buffer.from(bodyBuffer as string);
						const response: any = new Response({
							statusCode: (cacheEntry as CacheValue).statusCode,
							headers,
							body,
							url: (cacheEntry as CacheValue).url,
						});
						response.cachePolicy = policy;
						response.fromCache = true;
						ee.emit("response", response);
						if (typeof callback === "function") {
							callback(response);
						}
					} else if (
						policy.satisfiesWithoutRevalidation(options_) &&
						Date.now() >= policy.timeToLive() &&
						options_.forceRefresh
					) {
						await cacheOperation(async (cache) => cache.delete(key));
						options_.headers = policy.revalidationHeaders(options_);
						makeRequest(options_);
					} else {
						revalidate = cacheEntry;
						options_.headers = policy.revalidationHeaders(options_);
						makeRequest(options_);
					}
				};

				const cachek = this.cache;
				const adapter: any =
					typeof cachek.store.on === "function" ? cachek.store : undefined;
				// Each request in progress gets an `error` event from the storage
				// adapter, and the request continues. Keyv also emits `error` for a store
				// operation that fails. That error does not go to the request.
				const errorHandler = (error: Error) =>
					ee.emit("error", new CacheError(error));
				// Keyv emits the `error` of the adapter again. Keyv throws the error if
				// the Keyv instance has no `error` listener.
				const keyvErrorHandler = () => {
					/* do nothing */
				};

				// Remove the same reference on every termination path, so the
				// listener count stays bounded.
				let pendingRequest: any;
				const removeErrorHandler = () => {
					cachek.removeListener("error", keyvErrorHandler);
					if (adapter) {
						removeAdapterErrorHandler(adapter, errorHandler);
					}

					pendingRequest?.removeListener("error", removeErrorHandler);
					pendingRequest?.removeListener("abort", removeErrorHandler);
					pendingRequest?.removeListener("close", removeErrorHandler);
					pendingRequest = undefined;
				};

				cachek.on("error", keyvErrorHandler);
				if (adapter) {
					addAdapterErrorHandler(adapter, errorHandler);
				}

				ee.on("error", removeErrorHandler);
				ee.on("response", removeErrorHandler);
				// Aborted or destroyed requests never emit "response", so clean up
				// on the underlying request's termination events as well.
				ee.on("request", (request_: any) => {
					pendingRequest = request_;
					request_.once("error", removeErrorHandler);
					request_.once("abort", removeErrorHandler);
					request_.once("close", removeErrorHandler);
				});

				try {
					await get(options);
				} catch (error: any) {
					/* v8 ignore next -- @preserve */
					if (options.automaticFailover && !madeRequest) {
						makeRequest(options);
					}

					ee.emit("error", new CacheError(error));
				}
			})();

			return ee;
		};

	addHook = (name: string, function_: Function_) => {
		if (!this.hooks.has(name)) {
			this.hooks.set(name, function_);
		}
	};

	removeHook = (name: string) => this.hooks.delete(name);

	getHook = (name: string) => this.hooks.get(name);

	runHook = async (name: string, ...arguments_: any[]): Promise<CacheValue> =>
		this.hooks.get(name)?.(...arguments_);
}

type AdapterErrorHandler = (error: Error) => void;

type AdapterErrorRoute = {
	handlers: Set<AdapterErrorHandler>;
	onAdapterError: AdapterErrorHandler;
};

// A storage adapter has one route while it has requests in progress. Thus the
// adapter has one `error` listener, and not one listener for each request.
const adapterErrorRoutes = new WeakMap<object, AdapterErrorRoute>();

const addAdapterErrorHandler = (adapter: any, handler: AdapterErrorHandler) => {
	let route = adapterErrorRoutes.get(adapter);
	if (!route) {
		const handlers = new Set<AdapterErrorHandler>();
		route = {
			handlers,
			onAdapterError(error: Error) {
				for (const handler_ of [...handlers]) {
					handler_(error);
				}
			},
		};
		adapterErrorRoutes.set(adapter, route);
		adapter.on("error", route.onAdapterError);
	}

	route.handlers.add(handler);
};

const removeAdapterErrorHandler = (
	adapter: any,
	handler: AdapterErrorHandler,
) => {
	const route = adapterErrorRoutes.get(adapter);
	if (!route?.handlers.delete(handler) || route.handlers.size > 0) {
		return;
	}

	adapterErrorRoutes.delete(adapter);
	adapter.removeListener("error", route.onAdapterError);
};

// Keyv 6 rejects when a store operation fails and the Keyv instance has no `error` listener.
// With a listener, Keyv emits `error` and gives `undefined` or `false`.
// This function adds a listener for the time of the operation. Thus a store failure does
// not stop the request, and the result does not change with the other listeners.
const runCacheOperation = async <T>(
	cache: Keyv,
	operation: (cache: Keyv) => Promise<T>,
): Promise<T> => {
	const errorListener = () => {
		/* do nothing */
	};

	cache.on("error", errorListener);
	try {
		return await operation(cache);
	} finally {
		cache.removeListener("error", errorListener);
	}
};

const entries = Object.entries as <T>(
	object: T,
) => Array<[keyof T, T[keyof T]]>;

const cloneResponse = (response: IncomingMessage) => {
	const clone = new PassThroughStream({ autoDestroy: false });
	mimicResponse(response, clone);

	return response.pipe(clone);
};

const urlObjectToRequestOptions = (url: any) => {
	const options: UrlOption = { ...url };
	options.path = `${url.pathname || "/"}${url.search || ""}`;
	delete options.pathname;
	delete options.search;
	return options;
};

const normalizeUrlObject = (url: any) =>
	// If url was parsed by url.parse or new URL:
	// - hostname will be set
	// - host will be hostname[:port]
	// - port will be set if it was explicit in the parsed string
	// Otherwise, url was from request options:
	// - hostname or host may be set
	// - host shall not have port encoded
	({
		protocol: url.protocol,
		auth: url.auth,
		hostname: url.hostname || url.host || "localhost",
		port: url.port,
		pathname: url.pathname,
		search: url.search,
	});

const convertHeaders = (headers: CachePolicy.Headers) => {
	const result: any = [];
	for (const name of Object.keys(headers)) {
		result[name.toLowerCase()] = headers[name];
	}

	return result;
};

export const parseWithWhatwg = (raw: string) => {
	const u = new URL(raw);

	// If normalizeUrlObject expects the same fields as url.parse()
	return {
		protocol: u.protocol, // E.g. 'https:'
		slashes: true, // Always true for WHATWG URLs
		/* c8 ignore next 3 */
		auth: u.username || u.password ? `${u.username}:${u.password}` : undefined,
		host: u.host, // E.g. 'example.com:8080'
		port: u.port, // E.g. '8080'
		hostname: u.hostname, // E.g. 'example.com'
		hash: u.hash, // E.g. '#quux'
		search: u.search, // E.g. '?bar=baz'
		query: Object.fromEntries(u.searchParams), // { bar: 'baz' }
		pathname: u.pathname, // E.g. '/foo'
		path: u.pathname + u.search, // '/foo?bar=baz'
		href: u.href, // Full serialized URL
	};
};

export default CacheableRequest;
export * from "./types.js";
export const onResponse = "onResponse";
