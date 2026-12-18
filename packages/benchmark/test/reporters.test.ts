import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { formatConsole } from "../src/reporters/console.js";
import { formatOps, formatTime } from "../src/reporters/format.js";
import { formatJson, report } from "../src/reporters/index.js";
import { formatMarkdown } from "../src/reporters/markdown.js";
import type { Measurement, SuiteResult } from "../src/types.js";

function ok(adapter: string, opsPerSecond: number): Measurement {
	const averageNs = 1e9 / opsPerSecond;
	return {
		adapter,
		status: "ok",
		opsPerSecond,
		averageNs,
		p99Ns: averageNs * 2,
		marginPercent: 0.44,
		samples: 100,
	};
}

function other(
	adapter: string,
	status: "skipped" | "failed",
	reason: string,
): Measurement {
	return {
		adapter,
		status,
		reason,
		opsPerSecond: 0,
		averageNs: 0,
		p99Ns: 0,
		marginPercent: 0,
		samples: 0,
	};
}

const result: SuiteResult = {
	suite: "Test suite",
	description: "A suite for the reporter tests.",
	date: "2026-01-02T03:04:05.000Z",
	environment: {
		benchmark: "1.0.0",
		node: "v22.0.0",
		platform: "linux",
		arch: "x64",
		cpu: "Test CPU",
		cores: 8,
	},
	parameters: {
		keys: 10_000,
		value: "string (100 characters)",
		time: "500 ms",
	},
	adapters: [
		{ name: "fast", version: "1.2.3", label: "fast 1.2.3", async: false },
		{ name: "slow", label: "slow", async: true },
		{ name: "a|b", label: "a|b", async: false },
	],
	scenarios: [
		{
			name: "get (hit)",
			description: "Read keys that are in the cache.",
			measurements: [
				ok("fast 1.2.3", 31_250_000),
				ok("slow", 2_000_000),
				other("a|b", "failed", "cannot connect"),
			],
		},
		{
			name: "delete",
			measurements: [
				ok("fast 1.2.3", 500_000),
				other("slow", "skipped", "The cache has no delete() method."),
				other("a|b", "failed", "cannot connect"),
			],
		},
	],
	checks: {
		columns: ["items held", "get promotes"],
		rows: [
			{
				adapter: "fast 1.2.3",
				values: { "items held": 10_000, "get promotes": "yes" },
			},
			{ adapter: "slow", values: { "items held": 15_000 } },
			{ adapter: "a|b", values: {}, error: "cannot connect" },
		],
	},
};

const single: SuiteResult = {
	suite: "Single",
	date: "2026-01-02T03:04:05.000Z",
	environment: result.environment,
	parameters: { keys: 5 },
	adapters: [result.adapters[0]],
	scenarios: [{ name: "get", measurements: [ok("fast 1.2.3", 1500)] }],
};

describe("formatConsole", () => {
	test("shows the header, one table for each scenario, the summary, the behavior, and the failures", () => {
		expect(formatConsole(result)).toBe(`Test suite · @cacheable/benchmark 1.0.0
A suite for the reporter tests.
Node v22.0.0 · linux x64 · Test CPU (8 cores) · 2026-01-02
Parameters: keys 10,000 · value string (100 characters) · time 500 ms

get (hit) — Read keys that are in the cache.
  library      ops/sec    avg/op       p99   margin   vs best
  fast 1.2.3     31.3M   32.0 ns   64.0 ns    ±0.4%     1.00x
  slow           2.00M    500 ns   1.00 µs    ±0.4%     0.06x
  a|b           failed         —         —        —         —

delete
  library      ops/sec    avg/op       p99   margin   vs best
  fast 1.2.3      500K   2.00 µs   4.00 µs    ±0.4%     1.00x
  a|b           failed         —         —        —         —

Summary — Operations for each second. The mark * shows the best result of a column.
  library      get (hit)   delete
  fast 1.2.3      31.3M*    500K*
  slow             2.00M        —
  a|b             failed   failed

Behavior — The results of the tests that the benchmark does not time.
  library      items held   get promotes
  fast 1.2.3       10,000            yes
  slow             15,000              —
  a|b              failed         failed

Failures
  get (hit) › a|b: cannot connect
  delete › a|b: cannot connect
  Behavior › a|b: cannot connect
`);
	});

	test("shows no summary for one scenario, and no failures when all measurements are complete", () => {
		expect(formatConsole(single)).toBe(`Single · @cacheable/benchmark 1.0.0
Node v22.0.0 · linux x64 · Test CPU (8 cores) · 2026-01-02
Parameters: keys 5

get
  library      ops/sec   avg/op       p99   margin   vs best
  fast 1.2.3     1.50K   667 µs   1.33 ms    ±0.4%     1.00x
`);
	});

	test("shows a scenario that all libraries skipped only in the summary", () => {
		const text = formatConsole({
			...single,
			scenarios: [
				...single.scenarios,
				{
					name: "set (ttl)",
					measurements: [
						other(
							"fast 1.2.3",
							"skipped",
							"The cache has no setWithTtl() method.",
						),
					],
				},
			],
		});

		expect(text.match(/set \(ttl\)/g)).toHaveLength(1);
		expect(
			text,
		).toContain(`Summary — Operations for each second. The mark * shows the best result of a column.
  library         get   set (ttl)
  fast 1.2.3   1.50K*           —
`);
	});

	test("the summary option shows only the summary, the behavior, and the failures", () => {
		const text = formatConsole(result, { summary: true });

		expect(text).not.toContain("ops/sec");
		expect(
			text,
		).toContain(`Parameters: keys 10,000 · value string (100 characters) · time 500 ms

Summary — Operations for each second. The mark * shows the best result of a column.
  library      get (hit)   delete
  fast 1.2.3      31.3M*    500K*
  slow             2.00M        —
  a|b             failed   failed

Behavior — `);
		expect(text).toContain("Failures\n  get (hit) › a|b: cannot connect");
	});

	test("the summary option shows the summary table for one scenario", () => {
		expect(formatConsole(single, { summary: true })).toContain(
			"Summary — Operations for each second. The mark * shows the best result of a column.\n  library         get\n  fast 1.2.3   1.50K*\n",
		);
	});

	test("puts an empty line between the reports of two results", () => {
		const text = formatConsole([single, single]);

		expect(text.split("\n\nSingle · ").length).toBe(2);
		expect(text.startsWith("Single · ")).toBe(true);
	});
});

describe("formatMarkdown", () => {
	test("shows the same content as Markdown tables with escaped cells", () => {
		expect(
			formatMarkdown(result),
		).toBe(`## Test suite · @cacheable/benchmark 1.0.0

A suite for the reporter tests.

Node v22.0.0 · linux x64 · Test CPU (8 cores) · 2026-01-02

Parameters: keys 10,000 · value string (100 characters) · time 500 ms

### get (hit)

Read keys that are in the cache.

| library    | ops/sec |  avg/op |     p99 | margin | vs best |
| :--------- | ------: | ------: | ------: | -----: | ------: |
| fast 1.2.3 |   31.3M | 32.0 ns | 64.0 ns |  ±0.4% |   1.00x |
| slow       |   2.00M |  500 ns | 1.00 µs |  ±0.4% |   0.06x |
| a\\|b       |  failed |       — |       — |      — |       — |

### delete

| library    | ops/sec |  avg/op |     p99 | margin | vs best |
| :--------- | ------: | ------: | ------: | -----: | ------: |
| fast 1.2.3 |    500K | 2.00 µs | 4.00 µs |  ±0.4% |   1.00x |
| a\\|b       |  failed |       — |       — |      — |       — |

### Summary

Operations for each second. The mark * shows the best result of a column.

| library    | get (hit) | delete |
| :--------- | --------: | -----: |
| fast 1.2.3 |    31.3M* |  500K* |
| slow       |     2.00M |      — |
| a\\|b       |    failed | failed |

### Behavior

The results of the tests that the benchmark does not time.

| library    | items held | get promotes |
| :--------- | ---------: | -----------: |
| fast 1.2.3 |     10,000 |          yes |
| slow       |     15,000 |            — |
| a\\|b       |     failed |       failed |

### Failures

- get (hit) › a|b: cannot connect
- delete › a|b: cannot connect
- Behavior › a|b: cannot connect
`);
	});

	test("the summary option shows only the summary and the behavior tables", () => {
		const text = formatMarkdown(result, { summary: true });

		expect(text.match(/^### .+$/gm)).toEqual([
			"### Summary",
			"### Behavior",
			"### Failures",
		]);
	});

	test("keeps a column at a minimum width of three characters", () => {
		const narrow: SuiteResult = {
			...single,
			adapters: [{ name: "x", label: "x", async: false }],
			scenarios: [{ name: "g", measurements: [ok("x", 1500)] }],
		};

		expect(formatMarkdown([narrow, narrow])).toContain(
			"| library | ops/sec | avg/op |     p99 | margin | vs best |\n| :------ | ------: |",
		);
		expect(formatMarkdown([narrow, narrow]).match(/^## Single/gm)).toHaveLength(
			2,
		);
	});
});

describe("number formats", () => {
	test.each([
		[0, "0"],
		[999.4, "999"],
		[1000, "1.00K"],
		[15_500, "15.5K"],
		[152_400, "152K"],
		[999_950, "1.00M"],
		[9_996_000, "10.0M"],
		[31_234_567, "31.2M"],
		[2_500_000_000, "2.50B"],
		[5e12, "5000B"],
	])("formatOps(%d) is %s", (value, expected) => {
		expect(formatOps(value)).toBe(expected);
	});

	test.each([
		[5.25, "5.25 ns"],
		[32.04, "32.0 ns"],
		[164, "164 ns"],
		[999.96, "1.00 µs"],
		[1100, "1.10 µs"],
		[2_500_000, "2.50 ms"],
		[3e9, "3.00 s"],
	])("formatTime(%d) is %s", (value, expected) => {
		expect(formatTime(value)).toBe(expected);
	});
});

describe("report", () => {
	const directories: string[] = [];
	const temporaryFile = (...segments: string[]) => {
		const directory = mkdtempSync(path.join(os.tmpdir(), "benchmark-report-"));
		directories.push(directory);
		return path.join(directory, ...segments);
	};

	afterEach(() => {
		vi.restoreAllMocks();
		for (const directory of directories.splice(0)) {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	test("console() prints the text with console.log and returns it", () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const text = report.console(single);

		expect(text).toBe(formatConsole(single));
		expect(log).toHaveBeenCalledExactlyOnceWith(text);
	});

	test("console() gives the text to the write function", () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const written: string[] = [];
		report.console([single], { write: (text) => written.push(text) });

		expect(written).toEqual([formatConsole(single)]);
		expect(log).not.toHaveBeenCalled();
	});

	test("console() and markdown() accept the summary option", async () => {
		const written: string[] = [];
		report.console(result, {
			summary: true,
			write: (text) => written.push(text),
		});

		expect(written).toEqual([formatConsole(result, { summary: true })]);
		expect(await report.markdown(result, { summary: true })).toBe(
			formatMarkdown(result, { summary: true }),
		);
	});

	test("markdown() returns the text and writes the file in a new directory", async () => {
		const file = temporaryFile("nested", "results.md");
		const text = await report.markdown(result, { file });

		expect(text).toBe(formatMarkdown(result));
		expect(readFileSync(file, "utf8")).toBe(text);
		expect(await report.markdown(single)).toBe(formatMarkdown(single));
	});

	test("json() keeps the full result data and writes the file", async () => {
		const file = temporaryFile("results.json");
		const text = await report.json([result, single], { file });

		expect(JSON.parse(text)).toEqual([result, single]);
		expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([result, single]);
		expect(JSON.parse(formatJson(single))).toEqual(single);
	});
});
