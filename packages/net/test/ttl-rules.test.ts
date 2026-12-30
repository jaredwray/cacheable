import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { Cacheable, type CacheableTtl, Keyv } from "cacheable";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";
import { CacheableNet, fetch, rdap, whois } from "../src/index.js";

const minute = 60_000;
const day = 24 * 60 * minute;

type TtlOptions = { ttl?: CacheableTtl };

let httpServer: http.Server;
let whoisServer: net.Server;
let origin = "";
let whoisPort = 0;
/** The headers of the next responses of the HTTP server. */
let responseHeaders: http.OutgoingHttpHeaders = {};
/** The `If-None-Match` header of each HTTP request. */
let requests: Array<string | undefined> = [];
let whoisConnections = 0;

beforeAll(async () => {
	httpServer = http.createServer((req, res) => {
		const validator = req.headers["if-none-match"];
		requests.push(validator);
		if (validator !== undefined && validator === responseHeaders.etag) {
			res.writeHead(304, responseHeaders).end();
		} else {
			res.writeHead(200, responseHeaders).end("{}");
		}
	});
	whoisServer = net.createServer((socket) => {
		whoisConnections += 1;
		socket.once("data", () => socket.end("domain: ttl.test\n"));
	});
	for (const server of [httpServer, whoisServer]) {
		await new Promise<void>((resolve) => {
			server.listen(0, "127.0.0.1", resolve);
		});
	}
	origin = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
	whoisPort = (whoisServer.address() as AddressInfo).port;
});

afterAll(() => {
	httpServer.close();
	whoisServer.close();
});

beforeEach(() => {
	responseHeaders = {};
	requests = [];
	whoisConnections = 0;
	vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
	vi.useRealTimers();
});

const createCache = (ttl?: number) =>
	new Cacheable({
		secondary: new Keyv(),
		...(ttl === undefined ? {} : { ttl }),
	});

/** Gives the state of a key in the two stores: `missing`, `no expiry`, or the time that is left. */
const readStores = async (cache: Cacheable, key: string) =>
	Promise.all(
		[cache.primary, cache.secondary as Keyv].map(async (store) => {
			const raw = await store.getRaw(key);
			if (!raw || typeof raw === "string") {
				return "missing";
			}

			return raw.expires ? raw.expires - Date.now() : "no expiry";
		}),
	);

const both = (state: string | number) => [state, state];

/** Does a lookup and gives the key that the lookup uses in the cache. */
const lookups: Record<
	string,
	{
		run: (cache: Cacheable, options: TtlOptions) => Promise<unknown>;
		runWithNet: (cache: Cacheable, options: TtlOptions) => Promise<unknown>;
		countQueries: () => number;
		prefix: string;
	}
> = {
	"rdap()": {
		run: async (cache, options) =>
			rdap("ttl.test", { server: origin, cache, ...options }),
		runWithNet: async (cache, options) =>
			new CacheableNet({ cache }).rdap("ttl.test", {
				server: origin,
				...options,
			}),
		countQueries: () => requests.length,
		prefix: "rdap:",
	},
	"whois()": {
		run: async (cache, options) =>
			whois("ttl.test", {
				server: "127.0.0.1",
				port: whoisPort,
				follow: false,
				cache,
				...options,
			}),
		runWithNet: async (cache, options) =>
			new CacheableNet({ cache }).whois("ttl.test", {
				server: "127.0.0.1",
				port: whoisPort,
				follow: false,
				...options,
			}),
		countQueries: () => whoisConnections,
		prefix: "whois:",
	},
};

const rules: Array<{
	name: string;
	options: TtlOptions;
	expected: string | number;
	expectedWithDefault?: number;
}> = [
	{
		name: "an omitted ttl",
		options: {},
		expected: "no expiry",
		expectedWithDefault: minute,
	},
	{ name: "a number", options: { ttl: 5000 }, expected: 5000 },
	{ name: "a shorthand", options: { ttl: "5s" }, expected: 5000 },
	{ name: "zero", options: { ttl: 0 }, expected: "missing" },
	{ name: "a zero shorthand", options: { ttl: "0s" }, expected: "missing" },
	{ name: "a negative number", options: { ttl: -1 }, expected: "missing" },
	{
		name: "-Infinity",
		options: { ttl: Number.NEGATIVE_INFINITY },
		expected: "missing",
	},
	{ name: "undefined", options: { ttl: undefined }, expected: "no expiry" },
	{ name: "null", options: { ttl: null }, expected: "no expiry" },
	{
		name: "Infinity",
		options: { ttl: Number.POSITIVE_INFINITY },
		expected: "no expiry",
	},
];

describe.each(Object.keys(lookups))("ttl of %s", (name) => {
	const lookup = lookups[name];

	test.each(
		rules.flatMap((rule) => [
			{ ...rule, defaultTtl: undefined },
			{
				...rule,
				defaultTtl: minute,
				expected: rule.expectedWithDefault ?? rule.expected,
			},
		]),
	)(
		"$name, with a default of $defaultTtl",
		async ({ options, defaultTtl, expected }) => {
			for (const run of [lookup.run, lookup.runWithNet]) {
				const cache = createCache(defaultTtl);
				const keys: string[] = [];
				cache.onHook("BEFORE_SET", (item) => {
					keys.push(item.key);
				});
				await run(cache, options);
				expect(keys).toEqual([expect.stringMatching(`^${lookup.prefix}`)]);
				expect(await readStores(cache, keys[0])).toEqual(both(expected));

				const before = lookup.countQueries();
				await run(cache, options);
				expect(lookup.countQueries() - before).toBe(
					expected === "missing" ? 1 : 0,
				);
			}
		},
	);

	test("NaN rejects before the lookup", async () => {
		await expect(
			lookup.run(createCache(minute), { ttl: Number.NaN }),
		).rejects.toThrow(TypeError);
		expect(lookup.countQueries()).toBe(0);
	});
});

describe("ttl of a response in the simple cache mode", () => {
	test.each([
		{ ttl: undefined, expected: "no expiry" },
		{ ttl: minute, expected: minute },
	])(
		"a default of $ttl applies, and the HTTP headers do not",
		async ({ ttl, expected }) => {
			responseHeaders = { "cache-control": "no-store, max-age=5" };
			const cache = createCache(ttl);
			const client = new CacheableNet({ cache, httpCachePolicy: false });
			await client.get(origin);
			await client.get(origin);
			expect(requests).toHaveLength(1);
			expect(await readStores(cache, `GET:${origin}`)).toEqual(both(expected));
		},
	);

	test("a listener on the cache gets the warning for an incorrect default", async () => {
		const client = new CacheableNet({ cache: { ttl: 0 } });
		const warning = new Promise((resolve) => {
			client.cache.on("warn", resolve);
		});
		expect(await warning).toMatchObject({ ttl: 0 });
	});
});

describe("ttl of a response with an HTTP cache policy", () => {
	const readEntries = async (cache: Cacheable) => ({
		response: await readStores(cache, `GET:${origin}`),
		policy: await readStores(cache, `GET:${origin}:policy`),
	});

	const zeroLifetimes: Array<{ headers: http.OutgoingHttpHeaders }> = [
		{ headers: { "cache-control": "max-age=0", etag: '"v1"' } },
		{ headers: { "cache-control": "no-cache", etag: '"v1"' } },
		{ headers: { expires: "0", etag: '"v1"' } },
		{ headers: { "cache-control": "max-age=5", age: "9", etag: '"v1"' } },
		{ headers: {} },
	];

	test.each(
		zeroLifetimes.flatMap(({ headers }) => [
			{ headers, defaultTtl: undefined },
			{ headers, defaultTtl: 30 * day },
		]),
	)(
		"$headers has a limit of one day, with a default of $defaultTtl",
		async ({ headers, defaultTtl }) => {
			responseHeaders = headers;
			const cache = createCache(defaultTtl);
			await fetch(origin, { cache });
			expect(await readEntries(cache)).toEqual({
				response: both(day),
				policy: both(day),
			});
		},
	);

	test("a 304 response starts the limit again, and the entry then expires", async () => {
		responseHeaders = { "cache-control": "max-age=0", etag: '"v1"' };
		const cache = createCache();
		await fetch(origin, { cache });
		vi.setSystemTime(Date.now() + day - 1000);
		const response = await fetch(origin, { cache });
		expect(await response.text()).toBe("{}");
		expect(await readEntries(cache)).toEqual({
			response: both(day),
			policy: both(day),
		});

		vi.setSystemTime(Date.now() + day + 1000);
		await fetch(origin, { cache });
		expect(requests).toEqual([undefined, '"v1"', undefined]);
	});

	test.each([
		{ cacheControl: "max-age=60", expected: minute },
		{ cacheControl: "max-age=172800", expected: 2 * day },
		{ cacheControl: "no-store", expected: "missing" },
	])(
		"$cacheControl does not use the limit",
		async ({ cacheControl, expected }) => {
			responseHeaders = { "cache-control": cacheControl };
			const cache = createCache(5000);
			await fetch(origin, { cache });
			expect(await readEntries(cache)).toEqual({
				response: both(expected),
				policy: both(expected),
			});
		},
	);
});
