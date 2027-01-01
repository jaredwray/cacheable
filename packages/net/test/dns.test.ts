import dgram from "node:dgram";
import nodeDns from "node:dns";
import type { AddressInfo } from "node:net";
import { Cacheable, type CacheableOptions } from "cacheable";
import { afterAll, afterEach, describe, expect, test, vi } from "vitest";
import {
	CacheableNet,
	type DnsOptions,
	type DnsRecordType,
	dns,
} from "../src/index.js";

const TYPE_CODES = {
	A: 1,
	NS: 2,
	CNAME: 5,
	SOA: 6,
	PTR: 12,
	MX: 15,
	TXT: 16,
	AAAA: 28,
	SRV: 33,
	NAPTR: 35,
	TLSA: 52,
	CAA: 257,
} as const;

const NOERROR = 0;
const SERVFAIL = 2;
const NXDOMAIN = 3;

type Answer = { type: keyof typeof TYPE_CODES; ttl: number; data: Buffer };
type Reply = { code?: number; answers?: Answer[] };
type FakeDns = { address: string; queries: string[] };

const sockets: dgram.Socket[] = [];

const u16 = (value: number) => Buffer.from([value >> 8, value & 0xff]);
const u32 = (value: number) => {
	const buffer = Buffer.alloc(4);
	buffer.writeUInt32BE(value);
	return buffer;
};
const text = (value: string) =>
	Buffer.concat([Buffer.from([value.length]), Buffer.from(value)]);
const name = (value: string) =>
	Buffer.concat([
		...value.split(".").filter(Boolean).map(text),
		Buffer.from([0]),
	]);
const a = (address: string, ttl = 60): Answer => ({
	type: "A",
	ttl,
	data: Buffer.from(address.split(".").map(Number)),
});

/**
 * Start a fake DNS server on loopback. The `respond` function gets the question
 * as "TYPE hostname". When it returns undefined, the server does not reply.
 */
async function startDns(
	respond: (question: string) => Reply | undefined,
): Promise<FakeDns> {
	const queries: string[] = [];
	const socket = dgram.createSocket("udp4");
	sockets.push(socket);
	socket.on("message", (message, remote) => {
		const labels: string[] = [];
		let offset = 12;
		while (message[offset] !== 0) {
			const end = offset + 1 + message[offset];
			labels.push(message.toString("latin1", offset + 1, end));
			offset = end;
		}
		const code = message.readUInt16BE(offset + 1);
		const type = Object.entries(TYPE_CODES).find(([, value]) => value === code);
		const hostname = labels.join(".");
		const question = `${type?.[0]} ${hostname}`;
		queries.push(question);

		const reply = respond(question);
		if (!reply) {
			return;
		}
		const answers = reply.answers ?? [];
		const packet = Buffer.concat([
			message.subarray(0, 2),
			u16(0x8180 | (reply.code ?? NOERROR)),
			u16(1),
			u16(answers.length),
			u16(0),
			u16(0),
			message.subarray(12, offset + 5),
			...answers.flatMap((answer) => [
				name(hostname),
				u16(TYPE_CODES[answer.type]),
				u16(1),
				u32(answer.ttl),
				u16(answer.data.length),
				answer.data,
			]),
		]);
		socket.send(packet, remote.port, remote.address);
	});
	await new Promise<void>((resolve) => {
		socket.bind(0, "127.0.0.1", resolve);
	});
	const { port } = socket.address() as AddressInfo;
	return { address: `127.0.0.1:${port}`, queries };
}

/** Get the properties of the error that a lookup gives. */
async function failureOf(lookup: Promise<unknown>) {
	const error = await lookup.then(
		() => undefined,
		(reason: NodeJS.ErrnoException & { hostname?: string }) => reason,
	);
	return {
		code: error?.code,
		syscall: error?.syscall,
		hostname: error?.hostname,
		message: error?.message,
	};
}

/** Move the clock without a change to the timers that the sockets use. */
function advanceClock(milliseconds: number) {
	vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + milliseconds });
}

afterEach(() => {
	vi.useRealTimers();
});

afterAll(() => {
	for (const socket of sockets) {
		socket.close();
	}
});

describe("dns records", () => {
	const cases: Array<{
		type: DnsRecordType;
		data: Buffer;
		records: unknown[];
	}> = [
		{ type: "A", data: Buffer.from([1, 2, 3, 4]), records: ["1.2.3.4"] },
		{
			type: "AAAA",
			data: Buffer.concat([Buffer.alloc(15), Buffer.from([1])]),
			records: ["::1"],
		},
		{
			type: "CAA",
			data: Buffer.concat([
				Buffer.from([0]),
				text("issue"),
				Buffer.from("ca.test"),
			]),
			records: [{ critical: 0, issue: "ca.test" }],
		},
		{ type: "CNAME", data: name("target.test"), records: ["target.test"] },
		{
			type: "MX",
			data: Buffer.concat([u16(10), name("mail.test")]),
			records: [{ priority: 10, exchange: "mail.test" }],
		},
		{
			type: "NAPTR",
			data: Buffer.concat([
				u16(1),
				u16(2),
				text("s"),
				text("SIP+D2U"),
				text(""),
				name("sip.test"),
			]),
			records: [
				{
					order: 1,
					preference: 2,
					flags: "s",
					service: "SIP+D2U",
					regexp: "",
					replacement: "sip.test",
				},
			],
		},
		{ type: "NS", data: name("ns1.test"), records: ["ns1.test"] },
		{ type: "PTR", data: name("host.test"), records: ["host.test"] },
		{
			type: "SOA",
			data: Buffer.concat([
				name("ns1.test"),
				name("admin.test"),
				...[1, 2, 3, 4, 5].map(u32),
			]),
			records: [
				{
					nsname: "ns1.test",
					hostmaster: "admin.test",
					serial: 1,
					refresh: 2,
					retry: 3,
					expire: 4,
					minttl: 5,
				},
			],
		},
		{
			type: "SRV",
			data: Buffer.concat([u16(1), u16(2), u16(443), name("srv.test")]),
			records: [{ priority: 1, weight: 2, port: 443, name: "srv.test" }],
		},
		{
			type: "TLSA",
			data: Buffer.from([3, 1, 1, 0xab, 0xcd]),
			records: [{ certUsage: 3, selector: 1, match: 1, data: "abcd" }],
		},
		{
			type: "TXT",
			data: Buffer.concat([text("part1"), text("part2")]),
			records: [["part1", "part2"]],
		},
	];

	// The second client has an empty primary store, so it reads the serialized
	// entry from the shared store. The records must be the same after that.
	test.each(cases)("returns and stores $type records", async (item) => {
		const server = await startDns(() => ({
			answers: [{ type: item.type, ttl: 60, data: item.data }],
		}));
		const secondary = new Map() as unknown as CacheableOptions["secondary"];
		const options = { type: item.type, servers: [server.address] };

		const first = await new CacheableNet({ cache: { secondary } }).dns(
			"example.test",
			options,
		);
		const second = await new CacheableNet({ cache: { secondary } }).dns(
			"example.test",
			options,
		);

		expect(first.query).toBe("example.test");
		expect(first.type).toBe(item.type);
		expect(first.records).toStrictEqual(item.records);
		expect(second).toStrictEqual(first);
		expect(server.queries).toEqual([`${item.type} example.test`]);
	});

	test("looks up the hostname of an IP address", async () => {
		const server = await startDns(() => ({
			answers: [{ type: "PTR", ttl: 60, data: name("host.test") }],
		}));

		const { records } = await dns("192.0.2.1", {
			type: "PTR",
			servers: [server.address],
		});

		expect(records).toEqual(["host.test"]);
		expect(server.queries).toEqual(["PTR 1.2.0.192.in-addr.arpa"]);
	});

	test("rejects a record type that is not supported", async () => {
		const options = { type: "ANY" } as unknown as DnsOptions;
		await expect(dns("example.test", options)).rejects.toThrow(
			new TypeError('Unsupported DNS record type: "ANY"'),
		);
	});
});

describe("dns hostnames", () => {
	test.each([
		[" WWW.Example.TEST. ", "www.example.test"],
		["bücher.test", "xn--bcher-kva.test"],
		["_dmarc.example.test", "_dmarc.example.test"],
		// The URL parser changes this name to "1.2.0.3".
		["1.2.3", "1.2.3"],
	])("sends %j as %j", async (hostname, expected) => {
		const server = await startDns(() => ({ answers: [a("192.0.2.1")] }));

		const result = await dns(hostname, { servers: [server.address] });

		expect(result.query).toBe(expected);
		expect(server.queries).toEqual([`A ${expected}`]);
	});

	test("rejects a hostname that has no punycode form", async () => {
		const server = await startDns(() => ({ answers: [a("192.0.2.1")] }));
		const lookup = dns("a b.bücher", { servers: [server.address] });

		await expect(lookup).rejects.toMatchObject({ code: "EBADNAME" });
		expect(server.queries).toEqual([]);
	});
});

describe("dns cache", () => {
	test("keeps address records for the lowest TTL in the answer", async () => {
		const server = await startDns(() => ({
			answers: [a("192.0.2.1", 90), a("192.0.2.2", 20)],
		}));
		const net = new CacheableNet();
		const options = { servers: [server.address] };

		advanceClock(0);
		const now = Date.now();
		const result = await net.dns("example.test", options);
		expect(result.ttl).toBe(20_000);
		expect(result.expires).toBe(now + 20_000);

		advanceClock(19_000);
		expect(await net.dns("example.test", options)).toEqual(result);
		expect(server.queries).toHaveLength(1);

		advanceClock(2000);
		await net.dns("example.test", options);
		expect(server.queries).toHaveLength(2);
	});

	test.each([
		["the default of 5 minutes", {}, 300_000],
		["defaultTtl", { defaultTtl: "1m" }, 60_000],
		["ttl before defaultTtl", { ttl: "10s", defaultTtl: "1m" }, 10_000],
	])("uses %s for other records", async (_label, ttlOptions, expected) => {
		const server = await startDns(() => ({
			answers: [{ type: "TXT", ttl: 7, data: text("value") }],
		}));
		const net = new CacheableNet();
		const options = {
			type: "TXT" as const,
			servers: [server.address],
			...ttlOptions,
		};

		advanceClock(0);
		expect((await net.dns("example.test", options)).ttl).toBe(expected);
		advanceClock(expected - 1000);
		await net.dns("example.test", options);
		expect(server.queries).toHaveLength(1);
		advanceClock(2000);
		await net.dns("example.test", options);
		expect(server.queries).toHaveLength(2);
	});

	test("replaces the TTL of address records with ttl", async () => {
		const server = await startDns(() => ({ answers: [a("192.0.2.1", 5)] }));
		const { ttl } = await dns("example.test", {
			servers: [server.address],
			ttl: "1h",
		});
		expect(ttl).toBe(3_600_000);
	});

	test("does not store records with a TTL of zero", async () => {
		const server = await startDns(() => ({ answers: [a("192.0.2.1", 0)] }));
		const net = new CacheableNet();
		const options = { servers: [server.address] };

		await net.dns("example.test", options);
		await net.dns("example.test", options);

		expect(server.queries).toHaveLength(2);
	});

	test("sends one query for concurrent lookups", async () => {
		const server = await startDns(() => ({ answers: [a("192.0.2.1")] }));
		const net = new CacheableNet();
		const options = { servers: [server.address] };

		const results = await Promise.all(
			Array.from({ length: 20 }, () => net.dns("example.test", options)),
		);

		expect(results.map((result) => result.records)).toEqual(
			Array.from({ length: 20 }, () => ["192.0.2.1"]),
		);
		expect(server.queries).toHaveLength(1);
	});

	test("sends one query for each concurrent lookup when coalesce is false", async () => {
		const server = await startDns(() => ({ answers: [a("192.0.2.1")] }));
		const net = new CacheableNet({ coalesce: false });
		const options = { servers: [server.address] };

		await Promise.all([
			net.dns("example.test", options),
			net.dns("example.test", options),
		]);
		expect(server.queries).toHaveLength(2);

		await net.dns("example.test", options);
		expect(server.queries).toHaveLength(2);
	});

	test("keeps the record types of one hostname apart", async () => {
		const server = await startDns((question) =>
			question.startsWith("A ")
				? { answers: [a("192.0.2.1")] }
				: { answers: [{ type: "NS", ttl: 60, data: name("ns1.test") }] },
		);
		const net = new CacheableNet();
		const servers = [server.address];

		await net.dns("example.test", { servers });
		const { records } = await net.dns("example.test", { servers, type: "NS" });

		expect(records).toEqual(["ns1.test"]);
	});

	test("keeps the answers of different servers apart", async () => {
		const inside = await startDns(() => ({ answers: [a("10.0.0.1")] }));
		const outside = await startDns(() => ({ answers: [a("192.0.2.1")] }));
		const net = new CacheableNet();

		await net.dns("example.test", { servers: [inside.address] });
		const { records } = await net.dns("example.test", {
			servers: [outside.address],
		});

		expect(records).toEqual(["192.0.2.1"]);
	});

	test("fills each cache when two caches do the same lookup", async () => {
		const server = await startDns(() => ({ answers: [a("192.0.2.1")] }));
		const first = new CacheableNet();
		const second = new CacheableNet();
		const options = { servers: [server.address] };

		await Promise.all([
			first.dns("example.test", options),
			second.dns("example.test", options),
		]);
		server.queries.length = 0;
		await first.dns("example.test", options);
		await second.dns("example.test", options);

		expect(server.queries).toEqual([]);
	});

	test("does not use the cache when caching is false", async () => {
		const server = await startDns(() => ({ answers: [a("192.0.2.1")] }));
		const net = new CacheableNet();
		const options = { servers: [server.address] };

		await net.dns("example.test", options);
		await net.dns("example.test", { ...options, caching: false });

		expect(server.queries).toHaveLength(2);
	});

	test("uses a cache in the standalone function only when given", async () => {
		const server = await startDns(() => ({ answers: [a("192.0.2.1")] }));
		const options = { servers: [server.address] };

		await dns("example.test", options);
		await dns("example.test", options);
		expect(server.queries).toHaveLength(2);

		const cache = new Cacheable();
		await dns("example.test", { ...options, cache });
		await dns("example.test", { ...options, cache });
		expect(server.queries).toHaveLength(3);
	});
});

describe("dns failures", () => {
	test.each([
		["ENOTFOUND", { code: NXDOMAIN }],
		["ENODATA", {}],
	])("stores %s for 30 seconds", async (code, reply) => {
		const server = await startDns(() => reply);
		const net = new CacheableNet();
		const options = { servers: [server.address] };

		advanceClock(0);
		const first = await failureOf(net.dns("missing.test", options));
		advanceClock(29_000);
		const second = await failureOf(net.dns("missing.test", options));

		expect(first).toEqual({
			code,
			syscall: "queryA",
			hostname: "missing.test",
			message: `queryA ${code} missing.test`,
		});
		expect(second).toEqual(first);
		expect(server.queries).toHaveLength(1);

		advanceClock(2000);
		await failureOf(net.dns("missing.test", options));
		expect(server.queries).toHaveLength(2);
	});

	test("does not store a missing name when negativeTtl is zero", async () => {
		const server = await startDns(() => ({ code: NXDOMAIN }));
		const net = new CacheableNet();
		const options = { servers: [server.address], negativeTtl: 0 };

		await failureOf(net.dns("missing.test", options));
		await failureOf(net.dns("missing.test", options));

		expect(server.queries).toHaveLength(2);
	});

	test("uses negativeTtl for an answer without an address", async () => {
		const server = await startDns(() => ({
			answers: [{ type: "CNAME", ttl: 600, data: name("gone.test") }],
		}));
		const result = await dns("alias.test", {
			servers: [server.address],
			negativeTtl: "5s",
		});
		expect(result.records).toEqual([]);
		expect(result.ttl).toBe(5000);
	});

	test("queries again after a server failure", async () => {
		let reply: Reply = { code: SERVFAIL };
		const server = await startDns(() => reply);
		const net = new CacheableNet();
		const options = { servers: [server.address], tries: 1 };

		const { code } = await failureOf(net.dns("example.test", options));
		expect(code).toBe("ESERVFAIL");

		reply = { answers: [a("192.0.2.1")] };
		const { records } = await net.dns("example.test", options);
		expect(records).toEqual(["192.0.2.1"]);
	});

	test("stops after timeout and tries, and then queries again", async () => {
		let reply: Reply | undefined;
		const server = await startDns(() => reply);
		const net = new CacheableNet();
		const options = { servers: [server.address], timeout: 50, tries: 1 };

		const { code } = await failureOf(net.dns("example.test", options));
		expect(code).toBe("ETIMEOUT");
		expect(server.queries).toHaveLength(1);

		reply = { answers: [a("192.0.2.1")] };
		const { records } = await net.dns("example.test", options);
		expect(records).toEqual(["192.0.2.1"]);
	});
});

describe("dns resolvers", () => {
	test.each([
		["without options", {}],
		["with only a timeout", { timeout: 1000 }],
	])("uses the servers of dns.setServers %s", async (_label, options) => {
		const server = await startDns(() => ({ answers: [a("192.0.2.1")] }));
		const original = nodeDns.getServers();
		nodeDns.setServers([server.address]);
		try {
			const net = new CacheableNet();
			const first = await net.dns("example.test", options);
			const second = await net.dns("example.test", options);
			expect(first.records).toEqual(["192.0.2.1"]);
			expect(second).toEqual(first);
			expect(server.queries).toHaveLength(1);
		} finally {
			nodeDns.setServers(original);
		}
	});

	test("does not use an old answer after dns.setServers", async () => {
		const before = await startDns(() => ({ answers: [a("10.0.0.1")] }));
		const after = await startDns(() => ({ answers: [a("192.0.2.1")] }));
		const net = new CacheableNet();
		const original = nodeDns.getServers();
		try {
			nodeDns.setServers([before.address]);
			await net.dns("example.test");
			nodeDns.setServers([after.address]);
			const { records } = await net.dns("example.test");
			expect(records).toEqual(["192.0.2.1"]);
		} finally {
			nodeDns.setServers(original);
		}
	});

	test("answers after more configurations than it keeps", async () => {
		const server = await startDns(() => ({ answers: [a("192.0.2.1")] }));
		const lookup = (timeout: number) =>
			dns("example.test", { servers: [server.address], timeout });

		for (let index = 0; index <= 60; index += 1) {
			await lookup(1000 + index);
		}
		await lookup(1000);

		expect(server.queries).toHaveLength(62);
	});
});
