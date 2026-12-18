import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, test, vi } from "vitest";
import { main, USAGE } from "../src/cli.js";
import type { SuiteResult } from "../src/types.js";

const fixtures = path.join(
	path.dirname(fileURLToPath(import.meta.url)),
	"fixtures",
);
const small = ["--time", "1", "--keys", "30", "--max-size", "10"];

async function run(argv: string[], cwd = fixtures) {
	const stdout: string[] = [];
	const stderr: string[] = [];
	const code = await main(argv, {
		stdout: (text) => stdout.push(text),
		stderr: (text) => stderr.push(text),
		cwd,
	});
	return { code, stdout: stdout.join(""), stderr: stderr.join("") };
}

describe("cacheable-benchmark", () => {
	const directories: string[] = [];

	afterEach(() => {
		vi.restoreAllMocks();
		for (const directory of directories.splice(0)) {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	test("prints the usage for --help", async () => {
		expect(await run(["--help"])).toEqual({
			code: 0,
			stdout: USAGE,
			stderr: "",
		});
	});

	test("runs the two suites by default and prints the console report and the progress", async () => {
		const { code, stdout, stderr } = await run([
			"--adapters",
			"adapters.ts",
			...small,
		]);

		expect(code).toBe(0);
		expect(stdout).toContain("Standard suite · @cacheable/benchmark");
		expect(stdout).toContain("LRU suite · @cacheable/benchmark");
		expect(stdout).toContain("Parameters: keys 30 ");
		expect(stdout).toContain("maxSize 10 ");
		expect(stdout).toMatch(/^ {2}first +\d/m);
		expect(stdout).toMatch(/^ {2}second +\d/m);
		expect(stderr).toContain("Standard suite › get (hit)\n");
		expect(stderr).toContain("LRU suite › set (evicting)\n");
	});

	test("runs one suite, only the selected adapters, and prints Markdown without progress", async () => {
		const { code, stdout, stderr } = await run([
			"standard",
			"--adapters",
			"adapters.ts",
			"--only",
			" Second ",
			"--format",
			"markdown",
			"--seed",
			"7",
			"--quiet",
			...small,
		]);

		expect(code).toBe(0);
		expect(stdout).toContain("## Standard suite · @cacheable/benchmark");
		expect(stdout).toContain("seed 7");
		expect(stdout).not.toContain("LRU suite");
		expect(stdout).toContain("| second ");
		expect(stdout).not.toContain("| first ");
		expect(stderr).toBe("");
	});

	test("prints only the summary for --summary", async () => {
		const { code, stdout } = await run([
			"standard",
			"--adapters",
			"adapters.ts",
			"--summary",
			"--quiet",
			...small,
		]);

		expect(code).toBe(0);
		expect(stdout).toContain("\nSummary — ");
		expect(stdout).not.toContain("ops/sec");
	});

	test("writes the JSON report to a file and prints the path", async () => {
		const directory = mkdtempSync(path.join(os.tmpdir(), "benchmark-cli-"));
		directories.push(directory);
		const { code, stdout, stderr } = await run(
			[
				"lru",
				"--adapters",
				path.join(fixtures, "named-adapters.ts"),
				"--format",
				"json",
				"--out",
				"reports/lru.json",
				"--quiet",
				...small,
			],
			directory,
		);
		const file = path.join(directory, "reports", "lru.json");
		const results = JSON.parse(readFileSync(file, "utf8")) as SuiteResult[];

		expect(code).toBe(0);
		expect(stdout).toBe("");
		expect(stderr).toBe(`The report is in the file ${file}\n`);
		expect(results.map((result) => result.suite)).toEqual(["LRU suite"]);
		expect(results[0].adapters.map((adapter) => adapter.name)).toEqual([
			"named",
		]);
		expect(results[0].checks?.rows[0].values["get promotes"]).toBe(
			"no eviction",
		);
	});

	test("returns 1 when a measurement failed, and shows the cause in the report", async () => {
		const { code, stdout } = await run([
			"standard",
			"--adapters",
			"failing-adapters.ts",
			"--quiet",
			...small,
		]);

		expect(code).toBe(1);
		expect(stdout).toContain("get (hit) › broken: cannot connect");
	});

	test("returns 1 when a check failed", async () => {
		const { code, stdout } = await run([
			"lru",
			"--adapters",
			"failing-adapters.ts",
			"--quiet",
			"--time",
			"1",
			"--max-size",
			"10",
		]);

		expect(code).toBe(1);
		expect(stdout).toContain("Behavior › broken: cannot connect");
	});

	test.each([
		[
			["nope", "--adapters", "adapters.ts"],
			'Unknown suite "nope". Use standard, lru, or all.',
		],
		[
			["standard", "lru", "--adapters", "adapters.ts"],
			'Unknown suite "standard lru". Use standard, lru, or all.',
		],
		[
			["--adapters", "adapters.ts", "--format", "xml"],
			'Unknown format "xml". Use console, markdown, or json.',
		],
		[["standard"], "The option --adapters is mandatory."],
		[
			["--adapters", "adapters.ts", "--time", "fast"],
			"The option --time must be an integer of 1 or more.",
		],
		[
			["--adapters", "adapters.ts", "--keys", "0"],
			"The option --keys must be an integer of 1 or more.",
		],
		[
			["--adapters", "no-adapters.ts"],
			'The module "no-adapters.ts" must export an array of adapters as "adapters" or as the default export.',
		],
		[
			["--adapters", "adapters.ts", "--only", "third", ...small],
			'Unknown adapter: "third".',
		],
		[["--adapters", "throwing-adapters.ts"], "the adapters module failed"],
		[["--unknown"], "Unknown option '--unknown'"],
	])(
		"returns 1 and prints the cause and the usage for %j",
		async (argv, message) => {
			const { code, stdout, stderr } = await run(argv);

			expect(code).toBe(1);
			expect(stdout).toBe("");
			expect(stderr).toContain(message);
			expect(stderr.endsWith(USAGE)).toBe(true);
		},
	);

	test("writes to the process streams and uses the working directory by default", async () => {
		const out = vi
			.spyOn(process.stdout, "write")
			.mockImplementation(() => true);
		const error = vi
			.spyOn(process.stderr, "write")
			.mockImplementation(() => true);
		vi.spyOn(process, "cwd").mockReturnValue(fixtures);

		expect(await main(["--help"])).toBe(0);
		expect(out).toHaveBeenCalledWith(USAGE);

		expect(await main(["--adapters", "no-adapters.ts"])).toBe(1);
		expect(error).toHaveBeenCalledWith(USAGE);
	});
});
