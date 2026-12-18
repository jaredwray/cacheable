import type { Measurement, SuiteResult } from "../types.js";

/**
 * A table that a reporter can show as text or as Markdown.
 */
export type ReportTable = {
	title: string;
	description?: string;
	headers: string[];
	/** The text alignment of each column. */
	align: Array<"left" | "right">;
	rows: string[][];
};

/**
 * The content of a report, without the layout.
 */
export type ReportDocument = {
	title: string;
	/** The lines below the title. */
	details: string[];
	tables: ReportTable[];
	/** The measurements and checks that failed, with the cause. */
	failures: string[];
};

const SKIPPED = "—";
const FAILED = "failed";

function threeDigits(value: number): string {
	// Round to three digits first. Then 9.996 becomes 10.0, not 10.00.
	const rounded = Number(value.toPrecision(3));
	if (rounded >= 100) {
		return rounded.toFixed(0);
	}

	return rounded >= 10 ? rounded.toFixed(1) : rounded.toFixed(2);
}

function scale(
	value: number,
	units: Array<{ factor: number; suffix: string }>,
): string {
	// Use the next unit when the rounded number has four digits, for example 999.9K.
	let index = 0;
	while (
		index < units.length - 1 &&
		Number(threeDigits(value / units[index].factor)) >= 1000
	) {
		index++;
	}

	const unit = units[index];
	return `${threeDigits(value / unit.factor)}${unit.suffix}`;
}

/**
 * Format a number of operations for each second, for example `31.2M`.
 * @param value The operations for each second.
 */
export function formatOps(value: number): string {
	if (value < 1000) {
		return Math.round(value).toString();
	}

	return scale(value, [
		{ factor: 1e3, suffix: "K" },
		{ factor: 1e6, suffix: "M" },
		{ factor: 1e9, suffix: "B" },
	]);
}

/**
 * Format a time, for example `32.0 ns` or `1.10 µs`.
 * @param nanoseconds The time in nanoseconds.
 */
export function formatTime(nanoseconds: number): string {
	return scale(nanoseconds, [
		{ factor: 1, suffix: " ns" },
		{ factor: 1e3, suffix: " µs" },
		{ factor: 1e6, suffix: " ms" },
		{ factor: 1e9, suffix: " s" },
	]);
}

function formatParameter(value: string | number): string {
	return typeof value === "number" ? value.toLocaleString("en-US") : value;
}

function bestOps(measurements: Measurement[]): number {
	let best = 0;
	for (const measurement of measurements) {
		if (measurement.status === "ok" && measurement.opsPerSecond > best) {
			best = measurement.opsPerSecond;
		}
	}

	return best;
}

function scenarioTable(
	scenario: SuiteResult["scenarios"][number],
): ReportTable {
	const best = bestOps(scenario.measurements);
	const completed = scenario.measurements
		.filter((measurement) => measurement.status === "ok")
		.sort((a, b) => b.opsPerSecond - a.opsPerSecond);
	const failed = scenario.measurements.filter(
		(measurement) => measurement.status === "failed",
	);

	return {
		title: scenario.name,
		...(scenario.description ? { description: scenario.description } : {}),
		headers: ["library", "ops/sec", "avg/op", "p99", "margin", "vs best"],
		align: ["left", "right", "right", "right", "right", "right"],
		rows: [
			...completed.map((measurement) => [
				measurement.adapter,
				formatOps(measurement.opsPerSecond),
				formatTime(measurement.averageNs),
				formatTime(measurement.p99Ns),
				`±${measurement.marginPercent.toFixed(1)}%`,
				`${(measurement.opsPerSecond / best).toFixed(2)}x`,
			]),
			...failed.map((measurement) => [
				measurement.adapter,
				FAILED,
				SKIPPED,
				SKIPPED,
				SKIPPED,
				SKIPPED,
			]),
		],
	};
}

function summaryTable(result: SuiteResult): ReportTable {
	const bestByScenario = result.scenarios.map((scenario) =>
		bestOps(scenario.measurements),
	);

	return {
		title: "Summary",
		description:
			"Operations for each second. The mark * shows the best result of a column.",
		headers: ["library", ...result.scenarios.map((scenario) => scenario.name)],
		align: ["left", ...result.scenarios.map(() => "right" as const)],
		rows: result.adapters.map((adapter, adapterIndex) => [
			adapter.label,
			...result.scenarios.map((scenario, scenarioIndex) => {
				const measurement = scenario.measurements[adapterIndex];
				if (measurement.status === "skipped") {
					return SKIPPED;
				}

				if (measurement.status === "failed") {
					return FAILED;
				}

				const mark =
					measurement.opsPerSecond === bestByScenario[scenarioIndex] ? "*" : "";
				return `${formatOps(measurement.opsPerSecond)}${mark}`;
			}),
		]),
	};
}

function checksTable(checks: NonNullable<SuiteResult["checks"]>): ReportTable {
	return {
		title: "Behavior",
		description: "The results of the tests that the benchmark does not time.",
		headers: ["library", ...checks.columns],
		align: ["left", ...checks.columns.map(() => "right" as const)],
		rows: checks.rows.map((row) => [
			row.adapter,
			...checks.columns.map((column) => {
				const value = row.values[column];
				if (value === undefined) {
					return row.error ? FAILED : SKIPPED;
				}

				return formatParameter(value);
			}),
		]),
	};
}

/**
 * The options of the console and Markdown formats.
 */
export type FormatOptions = {
	/**
	 * Set to `true` to show only the summary table and the behavior table.
	 * The report then has no table for each scenario. Default: `false`.
	 */
	summary?: boolean;
};

/**
 * Make the content of a report from a suite result.
 * @param result The result of `runSuite`.
 * @param options The format options.
 */
export function buildReport(
	result: SuiteResult,
	options: FormatOptions = {},
): ReportDocument {
	const { environment } = result;
	const parameters = Object.entries(result.parameters)
		.map(([name, value]) => `${name} ${formatParameter(value)}`)
		.join(" · ");

	// A scenario that all libraries skipped has no table. The summary shows it.
	const tables = options.summary
		? []
		: result.scenarios
				.map((scenario) => scenarioTable(scenario))
				.filter((table) => table.rows.length > 0);
	if (options.summary || result.scenarios.length > 1) {
		tables.push(summaryTable(result));
	}

	if (result.checks) {
		tables.push(checksTable(result.checks));
	}

	const failures: string[] = [];
	for (const scenario of result.scenarios) {
		for (const measurement of scenario.measurements) {
			if (measurement.status === "failed") {
				failures.push(
					`${scenario.name} › ${measurement.adapter}: ${measurement.reason}`,
				);
			}
		}
	}

	for (const row of result.checks?.rows ?? []) {
		if (row.error) {
			failures.push(`Behavior › ${row.adapter}: ${row.error}`);
		}
	}

	return {
		title: `${result.suite} · @cacheable/benchmark ${environment.benchmark}`,
		details: [
			...(result.description ? [result.description] : []),
			`Node ${environment.node} · ${environment.platform} ${environment.arch} · ${environment.cpu} (${environment.cores} cores) · ${result.date.slice(0, 10)}`,
			`Parameters: ${parameters}`,
		],
		tables,
		failures: [...new Set(failures)],
	};
}

/**
 * Make an array from one result or from an array of results.
 * @param results One result or an array of results.
 */
export function toArray(results: SuiteResult | SuiteResult[]): SuiteResult[] {
	return Array.isArray(results) ? results : [results];
}
