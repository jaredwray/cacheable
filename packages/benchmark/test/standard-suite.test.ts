import { describe, expect, test } from "vitest";
import { runSuite } from "../src/runner.js";
import { standardSuite } from "../src/suites/standard.js";
import { calls, fast, recording } from "./helpers.js";

const KEYS = 40;

/** Run one scenario of the standard suite with a cache that records each call. */
async function runScenario(name: string, options = {}) {
	const adapter = recording("recorded", options);
	const suite = standardSuite({ keys: KEYS });
	const result = await runSuite(suite, [adapter.adapter], {
		...fast,
		minSamples: 12,
		scenarios: [name],
	});
	const [measurement] = result.scenarios[0].measurements;
	return { ops: adapter.ops, measurement, workload: suite.workload };
}

describe("standardSuite scenarios", () => {
	test("has the scenarios in the documented sequence", () => {
		expect(standardSuite().scenarios.map((scenario) => scenario.name)).toEqual([
			"set (new)",
			"set (overwrite)",
			"get (hit)",
			"get (miss)",
			"has",
			"delete",
			"set (ttl)",
			"mixed 90/10",
		]);
	});

	test.each([[{}], [{ omit: ["clear" as const] }]])(
		"set (new) writes only keys that are not in the cache %j",
		async (options) => {
			const { ops, measurement } = await runScenario("set (new)", options);
			const sets = calls(ops, "set");

			expect(measurement.status).toBe("ok");
			expect(sets.length).toBeGreaterThanOrEqual(120);
			expect(sets.filter((op) => op.present)).toEqual([]);
		},
	);

	test("set (overwrite) writes only keys that are in the cache", async () => {
		const { ops } = await runScenario("set (overwrite)");
		const sets = calls(ops, "set");
		const measured = sets.slice(KEYS);

		// The first writes fill the cache.
		expect(sets.slice(0, KEYS).every((op) => op.present === false)).toBe(true);
		expect(measured.length).toBeGreaterThanOrEqual(120);
		expect(measured.filter((op) => !op.present)).toEqual([]);
		expect(new Set(measured.map((op) => op.key)).size).toBeGreaterThan(
			KEYS / 2,
		);
	});

	test("get (hit) reads only keys that are in the cache", async () => {
		const { ops, workload } = await runScenario("get (hit)");
		const gets = calls(ops, "get");

		expect(gets.length).toBeGreaterThanOrEqual(120);
		expect(gets.filter((op) => op.result === undefined)).toEqual([]);
		expect(gets[0].result).toBe(
			workload.value(workload.keys.indexOf(gets[0].key as string)),
		);
		expect(new Set(gets.map((op) => op.key)).size).toBeGreaterThan(KEYS / 2);
	});

	test("get (miss) reads only keys that are not in the cache, from a full cache", async () => {
		const { ops } = await runScenario("get (miss)");
		const gets = calls(ops, "get");

		expect(calls(ops, "set")).toHaveLength(KEYS);
		expect(gets.length).toBeGreaterThanOrEqual(120);
		expect(gets.filter((op) => op.present)).toEqual([]);
	});

	test("has tests only for keys that are in the cache", async () => {
		const { ops } = await runScenario("has");
		const tests = calls(ops, "has");

		expect(tests.length).toBeGreaterThanOrEqual(120);
		expect(tests.filter((op) => op.result !== true)).toEqual([]);
		expect(calls(ops, "get")).toEqual([]);
	});

	test("delete deletes only keys that are in the cache", async () => {
		const { ops } = await runScenario("delete");
		const deletes = calls(ops, "delete");

		expect(deletes.length).toBeGreaterThanOrEqual(120);
		expect(deletes.filter((op) => !op.present)).toEqual([]);
	});

	test("set (ttl) writes keys that are in the cache with the expiry time", async () => {
		const adapter = recording("recorded");
		await runSuite(
			standardSuite({ keys: KEYS, ttl: 1234 }),
			[adapter.adapter],
			{
				...fast,
				scenarios: ["set (ttl)"],
			},
		);
		const writes = calls(adapter.ops, "setWithTtl");

		expect(writes.length).toBeGreaterThanOrEqual(20);
		expect(writes.filter((op) => !op.present || op.ttl !== 1234)).toEqual([]);
	});

	test("mixed 90/10 reads and writes keys that are in the cache, with 10% writes", async () => {
		const { ops } = await runScenario("mixed 90/10");
		const gets = calls(ops, "get");
		const writes = calls(ops, "set").slice(KEYS);
		const writeShare = writes.length / (writes.length + gets.length);

		expect(gets.length).toBeGreaterThan(100);
		expect(gets.filter((op) => !op.present)).toEqual([]);
		expect(writes.filter((op) => !op.present)).toEqual([]);
		expect(writeShare).toBeGreaterThan(0.03);
		expect(writeShare).toBeLessThan(0.2);
	});

	test("the writeRatio option changes the name and the write share of the mixed scenario", async () => {
		const adapter = recording("recorded");
		const suite = standardSuite({ keys: KEYS, writeRatio: 0.5 });
		await runSuite(suite, [adapter.adapter], {
			...fast,
			minSamples: 12,
			scenarios: ["mixed 50/50"],
		});
		const gets = calls(adapter.ops, "get").length;
		const writes = calls(adapter.ops, "set").length - KEYS;

		expect(writes / (writes + gets)).toBeGreaterThan(0.35);
		expect(writes / (writes + gets)).toBeLessThan(0.65);
	});

	test("skips the scenarios for methods that the cache does not have", async () => {
		const adapter = recording("small", {
			omit: ["has", "delete", "setWithTtl"],
		});
		const result = await runSuite(
			standardSuite({ keys: KEYS }),
			[adapter.adapter],
			fast,
		);
		const status = Object.fromEntries(
			result.scenarios.map((scenario) => [
				scenario.name,
				scenario.measurements[0].status,
			]),
		);

		expect(status).toEqual({
			"set (new)": "ok",
			"set (overwrite)": "ok",
			"get (hit)": "ok",
			"get (miss)": "ok",
			has: "skipped",
			delete: "skipped",
			"set (ttl)": "skipped",
			"mixed 90/10": "ok",
		});
	});

	test("uses the keys, value, and seed options for the workload", () => {
		const suite = standardSuite({ keys: 7, value: "number", seed: 9 });

		expect(suite.workload.describe()).toEqual({
			keys: 7,
			value: "number",
			seed: 9,
		});
		expect(suite.maxSize).toBeUndefined();
	});
});
