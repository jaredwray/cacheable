// biome-ignore-all lint/suspicious/noImplicitAnyLet: legacy format
// biome-ignore-all lint/suspicious/noExplicitAny: legacy format
import { Agent, request } from "node:http";
import util, { promisify as pm } from "node:util";
import { gunzip, gzip } from "node:zlib";
import delay from "delay";
import getStream from "get-stream";
import { Keyv } from "keyv";
import { afterAll, beforeAll, expect, test } from "vitest";
import CacheableRequest, {
	type CacheValue,
	onResponse,
	parseWithWhatwg,
} from "../src/index.js";
import createTestServer from "./create-test-server/index.mjs";

const testTimeout = 10_000;

// Promisify cacheableRequest
const promisify = (cacheableRequest: any) => async (options: any) =>
	new Promise((resolve, reject) => {
		cacheableRequest(options, async (response: any) => {
			const body = await getStream(response);
			response.body = body;
			// Give the cache time to update
			await delay(100);
			resolve(response);
		})
			.on("request", (request_: any) => request_.end())
			.once("error", reject);
	});
let s: any;
beforeAll(async () => {
	s = await createTestServer();
	console.log(`Test server running at ${s.url}`);
	let noStoreIndex = 0;
	// biome-ignore lint/correctness/noUnusedFunctionParameters: legacy
	s.get("/no-store", (request_: any, response_: any) => {
		noStoreIndex++;
		response_.setHeader("Cache-Control", "public, no-cache, no-store");
		response_.end(noStoreIndex.toString());
	});
	let cacheIndex = 0;
	// biome-ignore lint/correctness/noUnusedFunctionParameters: legacy
	s.get("/cache", (request_: any, response_: any) => {
		cacheIndex++;
		response_.setHeader("Cache-Control", "public, max-age=60");
		response_.end(cacheIndex.toString());
	});
	s.get("/last-modified", (request_: any, response_: any) => {
		response_.setHeader("Cache-Control", "public, max-age=0");
		response_.setHeader("Last-Modified", "Wed, 21 Oct 2015 07:28:00 GMT");
		let responseBody: any = "last-modified";
		if (
			request_.headers["if-modified-since"] === "Wed, 21 Oct 2015 07:28:00 GMT"
		) {
			response_.statusCode = 304;
			responseBody = null;
		}

		response_.end(responseBody);
	});
	let date = Date.now() + 200;
	// biome-ignore lint/correctness/noUnusedFunctionParameters: legacy
	s.get("/stale-revalidate", (request_: any, response_: any) => {
		response_.setHeader("Cache-Control", "public, max-age=0.05");
		response_.setHeader("stale-if-error", "0.01");
		if (Date.now() <= date) {
			response_.statusCode = 200;
			response_.end("fresh");
		} else if (Date.now() <= date + 600) {
			response_.statusCode = 200;
			response_.end("stale");
		} else {
			response_.statusCode = 200;
			response_.end("new");
		}

		response_.statusCode = 200;
		response_.end("stale-revalidated");
	});
	date = Date.now() + 200;
	// biome-ignore lint/correctness/noUnusedFunctionParameters: legacy
	s.get("/stale-if-error-success", (request_: any, response_: any) => {
		response_.setHeader("Cache-Control", "public, max-age=0.05");
		response_.setHeader("stale-if-error", "0.01");
		if (Date.now() <= date) {
			response_.statusCode = 200;
			response_.end("fresh");
		} else if (Date.now() <= date + 600) {
			response_.statusCode = 200;
			response_.end("stale");
		} else {
			response_.statusCode = 200;
			response_.end("new");
		}
	});
	date = Date.now() + 200 + 300;
	// biome-ignore lint/correctness/noUnusedFunctionParameters: legacy
	s.get("/stale-error", (request_: any, response_: any) => {
		response_.setHeader("Cache-Control", "public, max-age=0.05");
		response_.setHeader("stale-if-error", "0.01");
		if (Date.now() <= date) {
			response_.statusCode = 200;
			response_.end("fresh");
		} else if (Date.now() <= date + 300) {
			response_.statusCode = 500;
			response_.end("stale");
		}
	});
	let calledFirstError = false;
	// biome-ignore lint/correctness/noUnusedFunctionParameters: legacy
	s.get("/first-error", (request_: any, response_: any) => {
		if (calledFirstError) {
			response_.end("ok");
			return;
		}

		calledFirstError = true;
		response_.statusCode = 502;
		response_.end("received 502");
	});
	s.get("/etag", (request_: any, response_: any) => {
		response_.setHeader("Cache-Control", "public, max-age=0");
		response_.setHeader("ETag", "33a64df551425fcc55e4d42a148795d9f25f89d4");
		let responseBody: string | undefined = "etag";
		if (
			request_.headers["if-none-match"] ===
			"33a64df551425fcc55e4d42a148795d9f25f89d4"
		) {
			response_.statusCode = 304;
			responseBody = null;
		}

		response_.end(responseBody);
	});
	s.get("/revalidate-modified", (request_: any, response_: any) => {
		response_.setHeader("Cache-Control", "public, max-age=0");
		response_.setHeader("ETag", "33a64df551425fcc55e4d42a148795d9f25f89d4");
		let responseBody = "revalidate-modified";
		if (
			request_.headers["if-none-match"] ===
			"33a64df551425fcc55e4d42a148795d9f25f89d4"
		) {
			response_.setHeader("ETag", "0000000000000000000000000000000000");
			responseBody = "new-body";
		}

		response_.end(responseBody);
	});
	let cacheThenNoStoreIndex = 0;
	s.get(
		"/cache-then-no-store-on-revalidate",
		// biome-ignore lint/correctness/noUnusedFunctionParameters: legacy
		(request_: any, response_: any) => {
			const cc =
				cacheThenNoStoreIndex === 0
					? "public, max-age=0"
					: "public, no-cache, no-store";
			cacheThenNoStoreIndex++;
			response_.setHeader("Cache-Control", cc);
			response_.end("cache-then-no-store-on-revalidate");
		},
	);
	s.get("/echo", (request_: any, response_: any) => {
		const { headers, query, path, originalUrl, body } = request_;
		response_.json({
			headers,
			query,
			path,
			originalUrl,
			body,
		});
	});
	s.get("/partial-content", (request_: any, response_: any) => {
		response_.setHeader("Cache-Control", "public, max-age=60");
		if (request_.headers.range === "bytes=0-4") {
			response_.statusCode = 206;
			response_.setHeader("Content-Range", "bytes 0-4/11");
			response_.end("hello");
			return;
		}

		response_.end("hello world");
	});
	let serviceUnavailableIndex = 0;
	// biome-ignore lint/correctness/noUnusedFunctionParameters: legacy
	s.get("/service-unavailable", (request_: any, response_: any) => {
		serviceUnavailableIndex++;
		response_.statusCode = 503;
		response_.setHeader(
			"Last-Modified",
			new Date(Date.now() - 86_400_000).toUTCString(),
		);
		response_.end(serviceUnavailableIndex.toString());
	});
	const etag = "foobar";

	const payload = JSON.stringify({ foo: "bar" });
	const compressed = await pm(gzip)(payload);

	s.get("/compress", (request: any, response: any) => {
		if (request.headers["if-none-match"] === etag) {
			response.statusCode = 304;
			response.end();
		} else {
			response.setHeader("content-encoding", "gzip");
			response.setHeader("cache-control", "public, max-age: 60");
			response.setHeader("etag", "foobar");
			response.end(compressed);
		}
	});
});
afterAll(async () => {
	await s.close();
});

test("Non cacheable responses are not cached", async () => {
	const endpoint = "/no-store";
	const cache = new Map();
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	const firstResponseIntBody: any = await cacheableRequestHelper(
		s.url + endpoint,
	);
	const firstResponseInt = Number(firstResponseIntBody.body);
	const secondResponseIntBody: any = await cacheableRequestHelper(
		s.url + endpoint,
	);
	const secondResponseInt = Number(secondResponseIntBody.body);
	expect(cache.size).toBe(0);
	expect(firstResponseInt < secondResponseInt).toBeTruthy();
});
test("Cacheable responses are cached", async () => {
	const endpoint = "/cache";
	const cache = new Map();
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	const firstResponse: any = await cacheableRequestHelper(s.url + endpoint);
	const secondResponse: any = await cacheableRequestHelper(s.url + endpoint);
	expect(cache.size).toBe(1);
	expect(firstResponse.body).toBe(secondResponse.body);
});
test("Cacheable responses have unique cache key", async () => {
	const endpoint = "/cache";
	const cache = new Map();
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	const firstResponse: any = await cacheableRequestHelper(
		// biome-ignore lint/style/useTemplate: legacy
		s.url + endpoint + "?foo",
	);
	const secondResponse: any = await cacheableRequestHelper(
		// biome-ignore lint/style/useTemplate: legacy
		s.url + endpoint + "?bar",
	);
	expect(cache.size).toBe(2);
	expect(firstResponse.body).not.toBe(secondResponse.body);
});

const testCacheKey = async (input: any, expected: string) => {
	const expectKey = `cacheable-request:${expected}`;
	// biome-ignore lint/correctness/noUnusedVariables: legacy
	let actualKey: string | undefined;
	const store = new Map();
	const cache = {
		get(key: string) {
			actualKey = key;
			expect(key).toBe(expectKey);
		},
		set(key: any, value: any) {
			// Expect(ttl).toBe(1000);
			actualKey = key;
			return store.set(key, value);
		},
		delete: store.delete.bind(store),
		clear: store.clear.bind(store),
	};
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	await cacheableRequestHelper(input);
};

const testCacheKeyReturn = async (input: any) => {
	let actualKey: string | undefined;
	const store = new Map();
	const cache = {
		get(key: string) {
			actualKey = key;
		},
		set(key: any, value: any) {
			actualKey = key;
			return store.set(key, value);
		},
		delete: store.delete.bind(store),
		clear: store.clear.bind(store),
	};
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	await cacheableRequestHelper(input);
	return actualKey;
};

test(
	"return with GET",
	async () => {
		const expected = "GET:http://mockhttp.org";
		const expectKey = `cacheable-request:${expected}`;
		const actualKey = await testCacheKeyReturn("http://mockhttp.org");
		expect(actualKey).toBe(expectKey);
	},
	testTimeout,
);

test("strips default path", async () => {
	const expected = "GET:http://mockhttp.org";
	const expectKey = `cacheable-request:${expected}`;
	const actualKey = await testCacheKeyReturn("http://mockhttp.org/");
	expect(actualKey).toBe(expectKey);
});

test("keeps trailing /", async () => {
	const expected = "GET:http://mockhttp.org/test/";
	const expectKey = `cacheable-request:${expected}`;
	const actualKey = await testCacheKeyReturn("http://mockhttp.org/test/");
	expect(actualKey).toBe(expectKey);
});

test("return without slash", async () => {
	const options = {
		protocol: "http:",
		host: "mockhttp.org",
		port: 80,
		path: "/",
	};
	const expected = "GET:http://mockhttp.org";
	const expectKey = `cacheable-request:${expected}`;
	const actualKey = await testCacheKeyReturn(options);
	expect(actualKey).toBe(expectKey);
});

test("return without port", async () => {
	const options = {
		hostname: "mockhttp.org",
		port: 80,
		path: "/",
	};
	const expected = "GET:http://mockhttp.org";
	const expectKey = `cacheable-request:${expected}`;
	const actualKey = await testCacheKeyReturn(options);
	expect(actualKey).toBe(expectKey);
});

test("return with url and port", async () => {
	const options = {
		hostname: "mockhttp.org",
		port: 8080,
		path: "/",
	};
	const expected = "GET:http://mockhttp.org:8080";
	const expectKey = `cacheable-request:${expected}`;
	const actualKey = await testCacheKeyReturn(options);
	expect(actualKey).toBe(expectKey);
});

test("return with protocol", async () => {
	const options = {
		host: "mockhttp.org",
	};
	const expected = "GET:http://mockhttp.org";
	const expectKey = `cacheable-request:${expected}`;
	const actualKey = await testCacheKeyReturn(options);
	expect(actualKey).toBe(expectKey);
});

test("hostname over host", async () => {
	const options = {
		host: "example.org",
		hostname: "mockhttp.org",
	};
	const expected = "GET:http://mockhttp.org";
	const expectKey = `cacheable-request:${expected}`;
	const actualKey = await testCacheKeyReturn(options);
	expect(actualKey).toBe(expectKey);
});

test("ignores pathname", async () =>
	testCacheKey(
		{
			hostname: "mockhttp.org",
			path: "/get",
			pathname: "/bar",
		},
		"GET:http://mockhttp.org/get",
	));

test("ignores search", async () =>
	testCacheKey(
		{
			hostname: s.hostname,
			port: s.port,
			path: "/?foo=bar",
			search: "?bar=baz",
		},
		`GET:localhost:${s.port}/?foo=bar`,
	));

test("ignores query", async () =>
	testCacheKey(
		{
			hostname: s.hostname,
			port: s.port,
			path: "/?foo=bar",
			query: { bar: "baz" },
		},
		`GET:localhost:${s.port}/?foo=bar`,
	));

// Test('auth should be in url', async () => testCacheKey({auth: 'user:pass'}, 'GET:user:pass@localhost'));

test("should return post", async () =>
	testCacheKey(
		{ hostname: "mockhttp.org", path: "/post", method: "POST" },
		"POST:http://mockhttp.org/post",
	));

test("adds the SHA-256 digest of the request body to the cache key", async () => {
	// MD5 is not available when Node.js operates in FIPS mode.
	const sha256OfHello =
		"2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
	const actualKey = await testCacheKeyReturn({
		...parseWithWhatwg(`${s.url}/cache`),
		method: "POST",
		body: "hello",
	});
	expect(actualKey).toBe(
		`cacheable-request:POST:${s.url}/cache:${sha256OfHello}`,
	);
});

test("request options path query is passed through", async () => {
	const cacheableRequest = new CacheableRequest(request);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	const argumentString = `${s.url}/echo?foo=bar`;
	const argumentUrl = new URL(argumentString);
	const urlObject = parseWithWhatwg(argumentString);
	const argumentOptions = {
		hostname: urlObject.hostname,
		port: urlObject.port,
		path: urlObject.path,
	};
	const inputs = [argumentString, argumentUrl, argumentOptions];
	for (const input of inputs) {
		const response: any = await cacheableRequestHelper(input);
		const body = JSON.parse(response.body);
		// biome-ignore lint/correctness/noUnusedVariables: legacy
		const message = util.format(
			"when request arg is %s(%j)",
			input.constructor.name,
			input,
		);
		expect(body.originalUrl).toBe("/echo?foo=bar");
	}
});

test("Setting opts.cache to false bypasses cache for a single request", async () => {
	const endpoint = "/cache";
	const cache = new Map();
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	const options = parseWithWhatwg(s.url + endpoint);
	const optionsNoCache = { cache: false, ...options };
	const firstResponse: any = await cacheableRequestHelper(options);
	const secondResponse: any = await cacheableRequestHelper(options);
	const thirdResponse: any = await cacheableRequestHelper(optionsNoCache);
	const fourthResponse: any = await cacheableRequestHelper(options);
	expect(firstResponse.fromCache).toBeFalsy();
	expect(secondResponse.fromCache).toBeTruthy();
	expect(thirdResponse.fromCache).toBeFalsy();
	expect(fourthResponse.fromCache).toBeTruthy();
});
test("TTL is passed to cache", async () => {
	expect.assertions(2);
	const endpoint = "/cache";
	const store = new Map();
	const cache = {
		get: store.get.bind(store),
		set(key: any, value: any, ttl: number) {
			expect(typeof ttl).toBe("number");
			expect(ttl > 0).toBeTruthy();
			return store.set(key, value);
		},
		delete: store.delete.bind(store),
		clear: store.clear.bind(store),
	};
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	const options = { strictTtl: true, ...parseWithWhatwg(s.url + endpoint) };
	await cacheableRequestHelper(options);
});
test("TTL is not passed to cache if strictTtl is false", async () => {
	expect.assertions(1);
	const endpoint = "/cache";
	const store = new Map();
	const cache = {
		get: store.get.bind(store),
		set(key: any, value: any, ttl: number) {
			expect(ttl === undefined).toBeTruthy();
			return store.set(key, value);
		},
		delete: store.delete.bind(store),
		clear: store.clear.bind(store),
	};
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	const options = { strictTtl: false, ...parseWithWhatwg(s.url + endpoint) };
	await cacheableRequestHelper(options);
});
test("Setting opts.maxTtl will limit the TTL", async () => {
	expect.assertions(1);
	const endpoint = "/cache";
	const store = new Map();
	const cache = {
		get: store.get.bind(store),
		set(key: any, value: any, ttl: number) {
			expect(ttl).toBe(1000);
			return store.set(key, value);
		},
		delete: store.delete.bind(store),
		clear: store.clear.bind(store),
	};
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	const options = {
		...parseWithWhatwg(s.url + endpoint),
		maxTtl: 1000,
	};
	await cacheableRequestHelper(options);
});
test("Setting opts.maxTtl when opts.strictTtl is true will use opts.maxTtl if it's smaller", async () => {
	expect.assertions(1);
	const endpoint = "/cache";
	const store = new Map();
	const cache = {
		get: store.get.bind(store),
		set(key: any, value: any, ttl: number) {
			expect(ttl === 1000).toBeTruthy();
			return store.set(key, value);
		},
		delete: store.delete.bind(store),
		clear: store.clear.bind(store),
	};
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	const options = {
		...parseWithWhatwg(s.url + endpoint),
		strictTtl: true,
		maxTtl: 1000,
	};
	await cacheableRequestHelper(options);
});
test("Setting opts.maxTtl when opts.strictTtl is true will use remote TTL if it's smaller", async () => {
	expect.assertions(1);
	const endpoint = "/cache";
	const store = new Map();
	const cache = {
		get: store.get.bind(store),
		set(key: any, value: any, ttl: number) {
			expect(ttl < 100_000).toBeTruthy();
			return store.set(key, value);
		},
		delete: store.delete.bind(store),
		clear: store.clear.bind(store),
	};
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	const options = {
		...parseWithWhatwg(s.url + endpoint),
		strictTtl: true,
		maxTtl: 100_000,
	};
	await cacheableRequestHelper(options);
});
test("Stale cache entries with Last-Modified headers are revalidated", async () => {
	const endpoint = "/last-modified";
	const cache = new Map();
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	const firstResponse: any = await cacheableRequestHelper(s.url + endpoint);
	const secondResponse: any = await cacheableRequestHelper(s.url + endpoint);
	expect(cache.size).toBe(1);
	expect(firstResponse.statusCode).toBe(200);
	expect(secondResponse.statusCode).toBe(200);
	expect(firstResponse.fromCache).toBeFalsy();
	expect(secondResponse.fromCache).toBeTruthy();
	expect(firstResponse.body).toBe("last-modified");
	expect(firstResponse.body).toBe(secondResponse.body);
});

test("Stale cache entries with stale-if-error-success should send response as expected", async () => {
	const endpoint = "/stale-if-error-success";
	const cache = new Map();
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	const firstResponse: any = await cacheableRequestHelper(s.url + endpoint);
	expect(firstResponse.statusCode).toBe(200);
	expect(firstResponse.fromCache).toBeFalsy();
	expect(firstResponse.body).toBe("new");
	expect(cache.size).toBe(1);
	await delay(500);
	const secondResponse: any = await cacheableRequestHelper(s.url + endpoint);
	expect(secondResponse.statusCode).toBe(200);
	expect(secondResponse.fromCache).toBeFalsy();
	expect(secondResponse.body).toBe("new");
});
test("Stale cache entries with ETag headers are revalidated", async () => {
	const endpoint = "/etag";
	const cache = new Map();
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	const firstResponse: any = await cacheableRequestHelper(s.url + endpoint);
	const secondResponse: any = await cacheableRequestHelper(s.url + endpoint);
	expect(cache.size).toBe(1);
	expect(firstResponse.statusCode).toBe(200);
	expect(secondResponse.statusCode).toBe(200);
	expect(firstResponse.fromCache).toBeFalsy();
	expect(secondResponse.fromCache).toBeTruthy();
	expect(firstResponse.body).toBe("etag");
	expect(firstResponse.body).toBe(secondResponse.body);
});
test("Stale cache entries that can't be revalidate are deleted from cache", async () => {
	const endpoint = "/cache-then-no-store-on-revalidate";
	const cache = new Map();
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	const firstResponse: any = await cacheableRequestHelper(s.url + endpoint);
	expect(cache.size).toBe(1);
	const secondResponse: any = await cacheableRequestHelper(s.url + endpoint);
	expect(cache.size).toBe(0);
	expect(firstResponse.statusCode).toBe(200);
	expect(secondResponse.statusCode).toBe(200);
	expect(firstResponse.body).toBe("cache-then-no-store-on-revalidate");
	expect(firstResponse.body).toBe(secondResponse.body);
});
test("Response objects have fromCache property set correctly", async () => {
	const endpoint = "/cache";
	const cache = new Map();
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	const response: any = await cacheableRequestHelper(s.url + endpoint);
	const cachedResponse: any = await cacheableRequestHelper(s.url + endpoint);
	expect(response.fromCache).toBeFalsy();
	expect(cachedResponse.fromCache).toBeTruthy();
});
test("Revalidated responses that are modified are passed through", async () => {
	const endpoint = "/revalidate-modified";
	const cache = new Map();
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	const firstResponse: any = await cacheableRequestHelper(s.url + endpoint);
	const secondResponse: any = await cacheableRequestHelper(s.url + endpoint);
	expect(firstResponse.statusCode).toBe(200);
	expect(secondResponse.statusCode).toBe(200);
	expect(firstResponse.body).toBe("revalidate-modified");
	expect(secondResponse.body).toBe("new-body");
});
test("Undefined callback parameter inside cache logic is handled", async () => {
	const endpoint = "/cache";
	const cache = new Map();
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	await cacheableRequestHelper(s.url + endpoint);
	await delay(500);
	expect(true).toBeTruthy();
});
test("Custom Keyv instance adapters used", async () => {
	const cache = new Keyv();
	const endpoint = "/cache";
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	const response: any = await cacheableRequestHelper(s.url + endpoint);
	const expected = `GET:${s.url}/cache`;
	const cached = await cache.get(expected);
	expect(response.body).toBe(cached.body.toString());
});
test("ability to force refresh", async () => {
	const endpoint = "/cache";
	const cache = new Map();
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	const options = parseWithWhatwg(s.url + endpoint);
	const firstResponse: any = await cacheableRequestHelper(options);
	const secondResponse: any = await cacheableRequestHelper({
		...options,
		forceRefresh: true,
	});
	const thirdResponse: any = await cacheableRequestHelper(options);
	expect(firstResponse.body).not.toBe(secondResponse.body);
	expect(secondResponse.body).toBe(thirdResponse.body);
});
test("checks status codes when comparing cache & response", async () => {
	const endpoint = "/first-error";
	const cache = new Map();
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	const options = parseWithWhatwg(s.url + endpoint);
	const firstResponse: any = await cacheableRequestHelper(options);
	const secondResponse: any = await cacheableRequestHelper(options);
	expect(firstResponse.body).toBe("received 502");
	expect(secondResponse.body).toBe("ok");
});

test("A 206 response to a range request is not served for a full request", async () => {
	const endpoint = "/partial-content";
	const cache = new Map();
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	const options = parseWithWhatwg(s.url + endpoint);
	const partialResponse: any = await cacheableRequestHelper({
		...options,
		headers: { range: "bytes=0-4" },
	});
	const fullResponse: any = await cacheableRequestHelper(options);
	expect(partialResponse.statusCode).toBe(206);
	expect(partialResponse.body).toBe("hello");
	expect(fullResponse.statusCode).toBe(200);
	expect(fullResponse.fromCache).toBe(false);
	expect(fullResponse.body).toBe("hello world");
});

test("Error responses with heuristic freshness are not cached", async () => {
	const endpoint = "/service-unavailable";
	const cache = new Map();
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	const options = parseWithWhatwg(s.url + endpoint);
	const firstResponse: any = await cacheableRequestHelper(options);
	const secondResponse: any = await cacheableRequestHelper(options);
	expect(cache.size).toBe(0);
	expect(firstResponse.statusCode).toBe(503);
	expect(secondResponse.statusCode).toBe(503);
	expect(secondResponse.fromCache).toBe(false);
	expect(Number(secondResponse.body)).toBe(Number(firstResponse.body) + 1);
});

test("304 responses with forceRefresh do not clobber cache", async () => {
	const endpoint = "/etag";
	const cache = new Map();
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	const options = parseWithWhatwg(s.url + endpoint);

	const firstResponse: any = await cacheableRequestHelper(options);
	const secondResponse: any = await cacheableRequestHelper({
		...options,
		forceRefresh: true,
	});
	expect(firstResponse.body).toBe("etag");
	expect(secondResponse.body).toBe("etag");
});

test("decompresses cached responses", async () => {
	const endpoint = "/compress";
	const cache = new Map();
	const cacheableRequest = new CacheableRequest(request, cache);
	cacheableRequest.addHook("response", async (value: CacheValue) => {
		const buffer = await pm(gunzip)(value.body);
		value.body = buffer.toString();
		return value;
	});
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	const response: any = await cacheableRequestHelper(s.url + endpoint);
	expect(response.statusCode).toBe(200);
	const iterator = cache.values();
	const { value } = JSON.parse(iterator.next().value);
	expect(value.body).toBe('{"foo":"bar"}');
});

test("cache status message", async () => {
	const endpoint = "/etag";
	const cache = new Map();
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	cacheableRequest.addHook(onResponse, (value: CacheValue, response: any) => {
		if (response) {
			value.statusMessage = response.statusMessage;
		}

		return value;
	});
	const response: any = await cacheableRequestHelper(s.url + endpoint);
	const expectedCacheKey = `cacheable-request:GET:${s.url}/etag`;
	const cacheValue = JSON.parse(await cache.get(expectedCacheKey));
	expect(cacheValue.value.statusMessage).toBe("OK");
	expect(response.statusCode).toBe(200);
	cacheableRequest.removeHook(onResponse);
});

test("do not cache status message", async () => {
	const endpoint = "/etag";
	const cache = new Map();
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	const response: any = await cacheableRequestHelper(s.url + endpoint);
	const expectedCacheKey = `cacheable-request:GET:${s.url}/etag`;
	const cacheValue = JSON.parse(await cache.get(expectedCacheKey));
	expect(cacheValue.value.statusMessage).toBeUndefined();
	expect(response.statusCode).toBe(200);
});
test("socket within keepAlive Agent has been free'd after cache revalidation", async () => {
	const endpoint = "/last-modified";
	const cache = new Map();
	const cacheableRequest = new CacheableRequest(request, cache);
	const cacheableRequestHelper = promisify(cacheableRequest.request());
	const agent = new Agent({
		keepAlive: true,
	});
	const options = { agent, ...parseWithWhatwg(s.url + endpoint) };
	try {
		expect(Object.keys(agent.freeSockets)).toHaveLength(0);
		// biome-ignore lint/correctness/noUnusedVariables: legacy
		let response: any = await cacheableRequestHelper(options); // 200
		expect(Object.keys(agent.sockets)).toHaveLength(0);
		expect(Object.keys(agent.freeSockets)).toHaveLength(1);
		response = await cacheableRequestHelper(options); // 304
		expect(Object.keys(agent.sockets)).toHaveLength(0);
		expect(Object.keys(agent.freeSockets)).toHaveLength(1);
	} finally {
		agent.destroy();
	}
});
