// biome-ignore-all lint/suspicious: legacy format
import EventEmitter from "node:events";
import { request } from "node:http";
import { createRequire } from "node:module";
import stream from "node:stream";
import getStream from "get-stream";
import { Keyv } from "keyv";
import { Keyv as KeyvV5 } from "keyv-v5";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import CacheableRequest, { parseWithWhatwg } from "../src/index.js";
import { CacheError, RequestError } from "../src/types.js";
import createTestServer from "./create-test-server/index.mjs";

let s: any;
beforeAll(async () => {
	s = await createTestServer();
	s.get("/", (_request_: any, response_: any) => {
		response_.setHeader("cache-control", "max-age=60");
		response_.end("hi");
	});
	s.post("/", (_request_: any, response_: any) =>
		response_.status(201).end("hello"),
	);
});
afterAll(async () => {
	await s.close();
});
// A Keyv-compatible store that cannot open its backing database: every
// operation rejects with a SQLITE_CANTOPEN-style error, mirroring an adapter
// such as @keyv/sqlite pointed at an unwritable path. This exercises the
// cache-connection error and automaticFailover code paths without depending
// on a native database driver.
const createUnopenableStore = () => {
	const fail = async () => {
		const error = Object.assign(
			new Error("SQLITE_CANTOPEN: unable to open database file"),
			{ code: "SQLITE_CANTOPEN" },
		);
		throw error;
	};
	return { get: fail, set: fail, delete: fail, clear: fail };
};
test("cacheableRequest is a class", () => {
	const cacheableRequest = new CacheableRequest(request);
	expect(typeof cacheableRequest).toBe("object");
});
test("cacheableRequest returns an event emitter", () => {
	const cacheableRequest = new CacheableRequest(request).request();
	const returnValue = cacheableRequest(parseWithWhatwg(s.url), () => true)
		.on("error", () => {
			/* request-lifecycle noise — test asserts the return value, not response */
		})
		.on("request", (request_: any) => request_.end());
	expect(returnValue instanceof EventEmitter).toBeTruthy();
});

test("cacheableRequest passes requests through if no cache option is set", () => {
	const cacheableRequest = new CacheableRequest(request).request();
	cacheableRequest(parseWithWhatwg(s.url), async (response: any) => {
		const body = await getStream(response);
		expect(body).toBe("hi");
	})
		.on("error", () => {
			/* request-lifecycle noise */
		})
		.on("request", (request_: any) => request_.end());
});
test("cacheableRequest accepts url as string", () => {
	const cacheableRequest = new CacheableRequest(request).request();
	cacheableRequest(s.url, async (response: any) => {
		const body = await getStream(response);
		expect(body).toBe("hi");
	})
		.on("error", () => {
			/* request-lifecycle noise */
		})
		.on("request", (request_: any) => request_.end());
});
test("cacheableRequest accepts url as URL", () => {
	const cacheableRequest = new CacheableRequest(request).request();
	cacheableRequest(new URL(s.url), async (response: any) => {
		const body = await getStream(response);
		expect(body).toBe("hi");
	})
		.on("error", () => {
			/* request-lifecycle noise */
		})
		.on("request", (request_: any) => request_.end());
});
test("cacheableRequest handles no callback parameter", () => {
	const cacheableRequest = new CacheableRequest(request).request();
	cacheableRequest(parseWithWhatwg(s.url))
		.on("error", () => {
			/* request-lifecycle noise */
		})
		.on("request", (request_: any) => {
			request_.end();
			request_.on("response", (response: any) => {
				expect(response.statusCode).toBe(200);
			});
		});
});
test("cacheableRequest emits response event for network responses", () => {
	const cacheableRequest = new CacheableRequest(request).request();
	cacheableRequest(parseWithWhatwg(s.url))
		.on("error", () => {
			/* request-lifecycle noise */
		})
		.on("request", (request_: any) => request_.end())
		.on("response", (response: any) => {
			expect(response.fromCache).toBeFalsy();
		});
});
test("cacheableRequest emits response event for cached responses", () => {
	const cacheableRequest = new CacheableRequest(request).request();
	const cache = new Map();
	const { url } = s;
	const options = Object.assign(url, { cache });
	cacheableRequest(options, () => {
		// This needs to happen in next tick so cache entry has time to be stored
		setImmediate(() => {
			cacheableRequest(options)
				.on("error", () => {
					/* request-lifecycle noise */
				})
				.on("request", (request_: any) => request_.end())
				.on("response", (response: any) => {
					expect(response.fromCache).toBeTruthy();
				});
		});
	})
		.on("error", () => {
			/* request-lifecycle noise */
		})
		.on("request", (request_: any) => request_.end());
});
// This function makes one request. It gives the first error from the emitter and the status
// code of the response. The promise stays pending if the emitter gives no error or no response.
const requestWithCacheError = async (cacheableRequest: any, options: any) =>
	new Promise<{ error: any; statusCode: number }>((resolve) => {
		let error: any;
		let statusCode: number | undefined;
		const done = () => {
			if (error !== undefined && statusCode !== undefined) {
				resolve({ error, statusCode });
			}
		};

		cacheableRequest(options, (response: any) => {
			statusCode = response.statusCode;
			response.resume();
			done();
		})
			.on("error", (error_: any) => {
				error ??= error_;
				done();
			})
			.on("request", (request_: any) => request_.end());
	});
// This function makes one request. It gives the first error from the emitter.
const requestError = async (cacheableRequest: any, options: any) =>
	new Promise<any>((resolve) => {
		cacheableRequest(options)
			.on("error", resolve)
			.on("request", (request_: any) => request_.end());
	});
test("cacheableRequest emits CacheError if cache adapter connection errors", async () => {
	const requestFunction: any = vi.fn(request);
	const cacheableRequest = new CacheableRequest(
		requestFunction,
		createUnopenableStore(),
	).request();
	const error = await requestError(cacheableRequest, parseWithWhatwg(s.url));
	expect(error).toBeInstanceOf(CacheError);
	expect(error.code).toBe("SQLITE_CANTOPEN");
	expect(error.message).toBe("SQLITE_CANTOPEN: unable to open database file");
	expect(requestFunction).not.toHaveBeenCalled();
});
test("cacheableRequest emits CacheError if cache.get errors with a value that is not an Error", async () => {
	const errorMessage = "Fail";
	const store = new Map();
	const cache = {
		async get() {
			throw errorMessage;
		},
		set: store.set.bind(store),
		delete: store.delete.bind(store),
		clear: store.clear.bind(store),
	};
	const cacheableRequest = new CacheableRequest(request, cache).request();
	const error = await requestError(cacheableRequest, parseWithWhatwg(s.url));
	expect(error).toBeInstanceOf(CacheError);
	expect(error.message).toBe(errorMessage);
});
test("cacheableRequest emits CacheError if the delete for forceRefresh errors", async () => {
	const errorMessage = "Fail";
	const store = new Map();
	const cache = {
		get: store.get.bind(store),
		set: store.set.bind(store),
		delete() {
			throw new Error(errorMessage);
		},
		clear: store.clear.bind(store),
	};
	const requestFunction: any = vi.fn(request);
	const cacheableRequest = new CacheableRequest(
		requestFunction,
		cache,
	).request();
	const url = `${s.url}/?case=forceRefresh`;
	// The first response goes into the cache.
	await new Promise<void>((resolve, reject) => {
		cacheableRequest(url, (response: any) => {
			response.resume();
			// The cache stores the entry after the end of the response.
			response.once("end", () => setImmediate(resolve));
		})
			.on("error", reject)
			.on("request", (request_: any) => request_.end());
	});
	expect(store.size).toBe(1);

	const options: any = parseWithWhatwg(url);
	options.forceRefresh = true;
	const error = await requestError(cacheableRequest, options);
	expect(error).toBeInstanceOf(CacheError);
	expect(error.message).toBe(errorMessage);
	expect(requestFunction).toHaveBeenCalledTimes(1);
});
test("cacheableRequest reads an entry that Keyv cannot decode as a cache miss", async () => {
	let continueSlowRead = () => {};
	const slowRead = new Promise<void>((resolve) => {
		continueSlowRead = resolve;
	});
	const cache = {
		async get(key: string) {
			if (key.includes("corrupt")) {
				return "{not json";
			}

			await slowRead;
		},
		async set() {},
		async delete() {},
		async clear() {},
	};
	const cacheableRequest = new CacheableRequest(request, cache).request();
	const errors: any[] = [];
	const get = async (url: string) =>
		new Promise<any>((resolve) => {
			cacheableRequest(url, resolve)
				.on("error", (error: any) => errors.push(error))
				.on("request", (request_: any) => request_.end());
		});
	// The read of this request is in progress when Keyv cannot decode the other entry.
	const slowResponse = get(`${s.url}/?case=slow`);
	const response = await get(`${s.url}/?case=corrupt`);
	expect(response.statusCode).toBe(200);
	expect(response.fromCache).toBe(false);
	continueSlowRead();
	expect((await slowResponse).statusCode).toBe(200);
	expect(errors).toEqual([]);
});
test("cacheableRequest uses a storage adapter that emits no events", async () => {
	const store = new Map();
	const adapter = {
		capabilities: { expires: true },
		async get(key: string) {
			return store.get(key);
		},
		async set(key: string, value: any) {
			store.set(key, value);
			return true;
		},
		async delete(key: string) {
			return store.delete(key);
		},
		async clear() {
			store.clear();
		},
	};
	const cacheableRequest = new CacheableRequest(request, adapter).request();
	const get = async () =>
		new Promise<any>((resolve, reject) => {
			cacheableRequest(`${s.url}/?case=noEvents`, (response: any) => {
				response.resume();
				// The cache stores the entry after the end of the response.
				response.once("end", () => setImmediate(() => resolve(response)));
			})
				.on("error", reject)
				.on("request", (request_: any) => request_.end());
		});
	expect((await get()).fromCache).toBe(false);
	expect((await get()).fromCache).toBe(true);
});
test("cacheableRequest emits CacheError if the store fails and the Keyv instance changes the key", async () => {
	const errorMessage = "Fail";
	const keyv = new Keyv({
		store: {
			...createUnopenableStore(),
			async get() {
				throw new Error(errorMessage);
			},
		},
		sanitize: { keys: true },
	});
	const cacheableRequest = new CacheableRequest(request, keyv).request();
	// Keyv removes ";--" from the key.
	const error = await requestError(cacheableRequest, `${s.url}/?q=a;--b`);
	expect(error).toBeInstanceOf(CacheError);
	expect(error.message).toBe(errorMessage);
});
test("cacheableRequest gives a store failure only to the request that owns the key", async () => {
	let continueSlowRead = () => {};
	const slowRead = new Promise<void>((resolve) => {
		continueSlowRead = resolve;
	});
	const store = new Map();
	const cache = {
		async get(key: string) {
			if (key.includes("fail")) {
				throw new Error("Fail");
			}

			await slowRead;
			return store.get(key);
		},
		set: store.set.bind(store),
		delete: store.delete.bind(store),
		clear: store.clear.bind(store),
	};
	const cacheableRequest = new CacheableRequest(request, cache).request();
	const errors: any[] = [];
	// The read of this request is in progress when the read of the second request fails.
	const response = new Promise<any>((resolve) => {
		cacheableRequest(`${s.url}/?case=pass`, resolve)
			.on("error", (error: any) => errors.push(error))
			.on("request", (request_: any) => request_.end());
	});
	const error = await requestError(cacheableRequest, `${s.url}/?case=fail`);
	expect(error).toBeInstanceOf(CacheError);
	continueSlowRead();
	const { statusCode } = await response;
	expect(statusCode).toBe(200);
	expect(errors).toEqual([]);
});
test("cacheableRequest does not throw if the storage adapter emits an error between requests", () => {
	// A storage adapter with a connection emits `error` when the connection stops.
	const store = Object.assign(new EventEmitter(), {
		async get() {},
		async set() {},
		async delete() {},
		async clear() {},
	});
	const cacheableRequest = new CacheableRequest(request, store);
	expect(cacheableRequest.cache.listeners("error").length).toBeGreaterThan(0);
	expect(() => store.emit("error", new Error("Fail"))).not.toThrow();
});
test("cacheableRequest uses a Keyv 6 instance from a different copy of the module", () => {
	const { Keyv: KeyvCopy } = createRequire(import.meta.url)("keyv");
	const keyv = new KeyvCopy({ namespace: "mine" });
	expect(keyv).not.toBeInstanceOf(Keyv);
	const cacheableRequest = new CacheableRequest(request, keyv);
	expect(cacheableRequest.cache).toBe(keyv);
	expect(keyv.namespace).toBe("mine");
});
test("cacheableRequest throws TypeError for a Keyv 5 instance", () => {
	const keyv = new KeyvV5({ namespace: "mine" });
	expect(() => new CacheableRequest(request, keyv)).toThrow(TypeError);
	expect(keyv.namespace).toBe("mine");
});
test("cacheableRequest throws TypeError for a connection string", () => {
	expect(() => new CacheableRequest(request, "redis://localhost:6379")).toThrow(
		TypeError,
	);
});
test("cacheableRequest emits CacheError if cache.set errors", async () => {
	const errorMessage = "Fail";
	const store = new Map();
	const cache = {
		get: store.get.bind(store),
		set() {
			throw new Error(errorMessage);
		},
		delete: store.delete.bind(store),
		clear: store.clear.bind(store),
	};
	const cacheableRequest = new CacheableRequest(request, cache).request();
	const { error, statusCode } = await requestWithCacheError(
		cacheableRequest,
		parseWithWhatwg(s.url),
	);
	expect(error).toBeInstanceOf(CacheError);
	expect(error.message).toBe(errorMessage);
	expect(statusCode).toBe(200);
});
test("cacheableRequest emits CacheError if cache.delete errors", async () => {
	const errorMessage = "Fail";
	const store = new Map();
	const cache = {
		get: store.get.bind(store),
		set: store.set.bind(store),
		delete() {
			throw new Error(errorMessage);
		},
		clear: store.clear.bind(store),
	};
	const cacheableRequest = new CacheableRequest(request, cache).request();
	let i = 0;
	const s = await createTestServer();
	s.get("/", (_request_, response_) => {
		const cc = i === 0 ? "public, max-age=0" : "public, no-cache, no-store";
		i++;
		response_.setHeader("Cache-Control", cc);
		response_.end("hi");
	});
	const url = s.url ?? "";
	try {
		// The first response goes into the cache.
		await new Promise<void>((resolve, reject) => {
			cacheableRequest(url, (response: any) => {
				response.resume();
				// The cache stores the entry after the end of the response.
				response.once("end", () => setImmediate(resolve));
			})
				.on("error", reject)
				.on("request", (request_: any) => request_.end());
		});
		expect(store.size).toBe(1);

		// The cache cannot store the second response, so it deletes the entry.
		const { error, statusCode } = await requestWithCacheError(
			cacheableRequest,
			url,
		);
		expect(error).toBeInstanceOf(CacheError);
		expect(error.message).toBe(errorMessage);
		expect(statusCode).toBe(200);
	} finally {
		await s.close();
	}
});
test("cacheableRequest emits Error if request function throws", () => {
	const cacheableRequest = new CacheableRequest(request).request();
	const options: any = parseWithWhatwg(s.url);
	options.headers = { invalid: "💣" };
	cacheableRequest(options)
		.on("error", (error: any) => {
			expect(error instanceof RequestError).toBeTruthy();
		})
		.on("request", (request_: any) => request_.end());
});
test("cacheableRequest does not cache response if request is aborted before receiving first byte of response", () => {
	void createTestServer().then((s) => {
		s.get("/delay-start", (_request_: any, response_: any) => {
			setTimeout(() => {
				response_.setHeader("cache-control", "max-age=60");
				response_.end("hi");
			}, 100);
		});
		const cacheableRequest = new CacheableRequest(request).request();

		// biome-ignore lint/style/noNonNullAssertion: legacy
		const options = parseWithWhatwg(s.url!);
		options.path = "/delay-start";
		cacheableRequest(options)
			.on("error", () => {
				/* swallow abort-induced ECONNRESET on Node 24 */
			})
			.on("request", (request_: any) => {
				request_.end();
				setTimeout(() => {
					/* do nothing */
				}, 20);
				setTimeout(() => {
					cacheableRequest(options, async (response: any) => {
						request_.abort();
						expect(response.fromCache).toBe(false);
						const body = await getStream(response);
						expect(body).toBe("hi");
						await s.close();
					})
						.on("error", () => {
							/* request-lifecycle noise */
						})
						.on("request", (request_: any) => request_.end());
				}, 100);
			});
	});
});
test("cacheableRequest does not cache response if request is aborted after receiving part of the response", () => {
	void createTestServer().then((s) => {
		s.get("/delay-partial", (_request_, response_) => {
			response_.setHeader("cache-control", "max-age=60");
			response_.write("h");
			setTimeout(() => {
				response_.end("i");
			}, 50);
		});
		const cacheableRequest = new CacheableRequest(request).request();

		// biome-ignore lint/style/noNonNullAssertion: legacy
		const options = parseWithWhatwg(s.url!);
		options.path = "/delay-partial";
		cacheableRequest(options)
			.on("error", () => {
				/* swallow abort-induced ECONNRESET on Node 24 */
			})
			.on("request", (request_: any) => {
				setTimeout(() => {
					request_.abort();
				}, 20);
				setTimeout(() => {
					cacheableRequest(options, async (response: any) => {
						expect(response.fromCache).toBeFalsy();
						const body = await getStream(response);
						expect(body).toBe("hi");
						await s.close();
					})
						.on("error", () => {
							/* request-lifecycle noise */
						})
						.on("request", (request_: any) => request_.end());
				}, 100);
			});
	});
});
test("cacheableRequest makes request even if initial DB connection fails (when opts.automaticFailover is enabled)", async () => {
	const cacheableRequest = new CacheableRequest(
		request,
		createUnopenableStore(),
	).request();
	const options: any = parseWithWhatwg(s.url);
	options.automaticFailover = true;
	const { error, statusCode } = await requestWithCacheError(
		cacheableRequest,
		options,
	);
	expect(error).toBeInstanceOf(CacheError);
	expect(statusCode).toBe(200);
});
test("cacheableRequest makes request even if current DB connection fails (when opts.automaticFailover is enabled)", async () => {
	const cache = {
		get() {
			throw new Error();
		},
		set() {
			throw new Error();
		},
		delete() {
			throw new Error();
		},
		clear() {
			throw new Error();
		},
	};
	const cacheableRequest = new CacheableRequest(request, cache).request();
	const options: any = parseWithWhatwg(s.url);
	options.automaticFailover = true;
	cacheableRequest(options, (response_: any) => {
		expect(response_.statusCode).toBe(200);
	})
		.on("error", () => {
			/* do nothing */
		})
		.on("request", (request_: any) => request_.end());
});
test("cacheableRequest hashes request body as cache key", async () => {
	const cache = {
		get(k: string) {
			expect(k.split(":").pop()).toBe("5d41402abc4b2a76b9719d911017c592");
		},
		set() {
			throw new Error("cant set");
		},
		delete() {
			throw new Error("cant delete");
		},
		clear() {
			throw new Error("cant clear");
		},
	};
	const cacheableRequest = new CacheableRequest(request, cache).request();
	const options: any = parseWithWhatwg(s.url);
	options.body = "hello";
	options.method = "POST";
	cacheableRequest(options, (response_: any) => {
		expect(response_.statusCode).toBe(201);
	})
		.on("error", () => {
			/* do nothing */
		})
		.on("request", (request_: any) => request_.end());
});
test("cacheableRequest skips cache for streamed body", () => {
	const cache = {
		get() {
			throw new CacheError(new Error("Cache error"));
		},
		set() {
			throw new Error("cant set");
		},
		delete() {
			throw new Error("cant delete");
		},
		clear() {
			throw new Error("cant clear");
		},
	};
	const cacheableRequest = new CacheableRequest(request, cache).request();
	const options: any = parseWithWhatwg(s.url);
	options.body = new stream.PassThrough();
	options.method = "POST";
	cacheableRequest(options, (response_: any) => {
		expect(response_.statusCode).toBe(201);
	})
		.on("error", () => {
			/* do nothing */
		})
		.on("request", (request_: any) => request_.end());
	options.body.end("hello");
});

test("cacheableRequest makes request and cancelled)", async () => {
	const cacheableRequest = new CacheableRequest(request, new Map()).request();
	const options: any = parseWithWhatwg(s.url);
	cacheableRequest(options, (response_: any) => {
		expect(response_.statusCode).toBe(400);
	})
		.on("error", () => {
			/* do nothing */
		})
		.on("request", (request_: any) => request_.abort());
});

test("cacheableRequest emits CacheError if request cancels", () => {
	const cacheableRequest = new CacheableRequest(request).request();
	const options: any = parseWithWhatwg(s.url);
	options.headers = { invalid: "💣" };
	cacheableRequest(options)
		.on("error", (error: any) => {
			expect(error instanceof CacheError).toBeTruthy();
		})
		.on("request", (request_: any) => request_.abort());
});

test("cacheableRequest emits CacheError when the storage adapter emits an error event", async () => {
	const store = Object.assign(new EventEmitter(), {
		async get() {},
		async set() {},
		async delete() {},
		async clear() {},
	});
	// This Keyv instance has no `error` listener of its own.
	const keyv = new Keyv({ store });
	const errorMessage = "synthetic adapter error";
	const cacheableRequest = new CacheableRequest(request, keyv).request();
	let thrownError: unknown;
	let continueResponse = (_response: any) => {};
	const response = new Promise<any>((resolve) => {
		continueResponse = resolve;
	});
	const error = await new Promise<any>((resolve) => {
		cacheableRequest(parseWithWhatwg(s.url), continueResponse)
			.on("error", resolve)
			.on("request", (request_: any) => {
				// No cache operation is in progress at this time. Keyv throws the
				// error if the Keyv instance has no `error` listener.
				try {
					store.emit("error", new Error(errorMessage));
				} catch (error_) {
					thrownError = error_;
				}

				request_.end();
			});
	});
	expect(error).toBeInstanceOf(CacheError);
	expect(error.message).toBe(errorMessage);
	expect(thrownError).toBeUndefined();
	// The request continues after an error from the adapter.
	expect((await response).statusCode).toBe(200);
});

const listenerCounts = (keyv: Keyv) => ({
	error: keyv.listeners("error").length,
	statError: keyv.listeners("stat:error").length,
	adapterError: (keyv.store as any).listeners("error").length,
});

test("cacheableRequest removes Keyv error listener once the request settles", async () => {
	const keyv = new Keyv();
	const cacheableRequest = new CacheableRequest(request, keyv).request();
	const baseline = listenerCounts(keyv);

	const get = async (path: string) =>
		new Promise<void>((resolve, reject) => {
			cacheableRequest(parseWithWhatwg(`${s.url}${path}`), (response: any) => {
				response.resume();
				response.once("end", resolve);
			})
				.on("error", reject)
				.on("request", (request_: any) => request_.end());
		});

	// Repeated keys are served from cache while fresh keys hit the network;
	// neither path may leave its error listener behind (issue #1685)
	for (let index = 0; index < 6; index++) {
		await get(`/?index=${index % 3}`);
	}

	await new Promise((resolve) => {
		setImmediate(resolve);
	});
	expect(listenerCounts(keyv)).toEqual(baseline);
});

test("cacheableRequest removes Keyv error listener when the request is aborted", async () => {
	const keyv = new Keyv();
	const cacheableRequest = new CacheableRequest(request, keyv).request();
	const baseline = listenerCounts(keyv);

	await new Promise<void>((resolve) => {
		cacheableRequest(parseWithWhatwg(s.url))
			.on("error", () => {
				/* swallow abort-induced errors */
			})
			.on("request", (request_: any) => {
				request_.on("error", () => {
					/* swallow abort-induced socket errors */
				});
				request_.once("close", resolve);
				request_.abort();
			});
	});

	await new Promise((resolve) => {
		setImmediate(resolve);
	});
	expect(listenerCounts(keyv)).toEqual(baseline);
});
