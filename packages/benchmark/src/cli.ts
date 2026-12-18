import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { formatConsole } from "./reporters/console.js";
import { formatJson, saveReport } from "./reporters/index.js";
import { formatMarkdown } from "./reporters/markdown.js";
import { runSuite } from "./runner.js";
import type { Suite } from "./suite.js";
import { lruSuite } from "./suites/lru.js";
import { standardSuite } from "./suites/standard.js";
import type { CacheAdapter, SuiteResult } from "./types.js";

export const USAGE = `Usage: cacheable-benchmark <standard|lru|all> --adapters <file> [options]

Options:
  --adapters <file>   The module that exports the adapters (default export or "adapters").
  --only <names>      Run only these adapters. Separate the names with commas.
  --format <format>   The report format: console (default), markdown, or json.
  --out <file>        Write the report to this file.
  --summary           Show only the summary table and the behavior table.
  --time <ms>         The measurement time for each scenario and library.
  --keys <count>      The number of keys of the standard suite.
  --max-size <count>  The maximum number of items of the LRU suite.
  --seed <number>     The seed of the random number generator.
  --quiet             Do not print progress messages.
  --help              Print this text.
`;

export type CliIo = {
	/** Receives the report. */
	stdout: (text: string) => void;
	/** Receives progress messages and errors. */
	stderr: (text: string) => void;
	/** The directory from which the command resolves file paths. */
	cwd: string;
};

const formatters = {
	console: formatConsole,
	markdown: formatMarkdown,
	json: formatJson,
};

function parseInteger(
	value: string | undefined,
	name: string,
): number | undefined {
	if (value === undefined) {
		return undefined;
	}

	const result = Number(value);
	if (!Number.isInteger(result) || result < 1) {
		throw new Error(`The option --${name} must be an integer of 1 or more.`);
	}

	return result;
}

async function loadAdapters(
	file: string,
	cwd: string,
): Promise<CacheAdapter[]> {
	const url = pathToFileURL(path.resolve(cwd, file)).href;
	const module = (await import(url)) as {
		default?: unknown;
		adapters?: unknown;
	};
	const adapters = module.adapters ?? module.default;
	if (!Array.isArray(adapters) || adapters.length === 0) {
		throw new Error(
			`The module "${file}" must export an array of adapters as "adapters" or as the default export.`,
		);
	}

	return adapters as CacheAdapter[];
}

/**
 * Run the command line interface.
 * @param argv The arguments after the program name.
 * @param io The output functions and the working directory.
 * @returns The exit code: 0 for success, 1 for an error or a failed measurement.
 */
export async function main(
	argv: string[],
	io: CliIo = {
		stdout: (text) => process.stdout.write(text),
		stderr: (text) => process.stderr.write(text),
		cwd: process.cwd(),
	},
): Promise<number> {
	try {
		const { values, positionals } = parseArgs({
			args: argv,
			allowPositionals: true,
			options: {
				adapters: { type: "string" },
				only: { type: "string" },
				format: { type: "string", default: "console" },
				out: { type: "string" },
				time: { type: "string" },
				keys: { type: "string" },
				"max-size": { type: "string" },
				seed: { type: "string" },
				summary: { type: "boolean", default: false },
				quiet: { type: "boolean", default: false },
				help: { type: "boolean", default: false },
			},
		});

		if (values.help) {
			io.stdout(USAGE);
			return 0;
		}

		const [suiteName = "all"] = positionals;
		const seed = parseInteger(values.seed, "seed");
		const suites: Suite[] = [];
		if (suiteName === "standard" || suiteName === "all") {
			suites.push(
				standardSuite({ keys: parseInteger(values.keys, "keys"), seed }),
			);
		}

		if (suiteName === "lru" || suiteName === "all") {
			suites.push(
				lruSuite({
					maxSize: parseInteger(values["max-size"], "max-size"),
					seed,
				}),
			);
		}

		if (suites.length === 0 || positionals.length > 1) {
			throw new Error(
				`Unknown suite "${positionals.join(" ")}". Use standard, lru, or all.`,
			);
		}

		const format = formatters[values.format as keyof typeof formatters];
		if (!format) {
			throw new Error(
				`Unknown format "${values.format}". Use console, markdown, or json.`,
			);
		}

		if (!values.adapters) {
			throw new Error("The option --adapters is mandatory.");
		}

		const adapters = await loadAdapters(values.adapters, io.cwd);
		const results: SuiteResult[] = [];
		for (const suite of suites) {
			results.push(
				await runSuite(suite, adapters, {
					time: parseInteger(values.time, "time"),
					only: values.only?.split(",").map((name) => name.trim()),
					cwd: io.cwd,
					onProgress: values.quiet
						? undefined
						: (message) => io.stderr(`${message}\n`),
				}),
			);
		}

		const text = format(results, { summary: values.summary });
		if (values.out) {
			const file = path.resolve(io.cwd, values.out);
			await saveReport(text, file);
			io.stderr(`The report is in the file ${file}\n`);
		} else {
			io.stdout(text);
		}

		const failed = results.some(
			(result) =>
				result.scenarios.some((scenario) =>
					scenario.measurements.some(
						(measurement) => measurement.status === "failed",
					),
				) ||
				(result.checks?.rows.some((row) => row.error) ?? false),
		);
		return failed ? 1 : 0;
	} catch (error) {
		io.stderr(`${error instanceof Error ? error.message : String(error)}\n\n`);
		io.stderr(USAGE);
		return 1;
	}
}
