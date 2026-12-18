import process from "node:process";
import {
	describeAdapter,
	missingCapabilities,
	probeAdapter,
} from "./adapter.js";
import { getEnvironment } from "./environment.js";
import { isolate } from "./isolate.js";
import { summarize } from "./statistics.js";
import type { Suite } from "./suite.js";
import type {
	AdapterInfo,
	CacheAdapter,
	CacheInstance,
	ChecksResult,
	CheckValues,
	Measurement,
	RunOptions,
	Scenario,
	ScenarioResult,
	SuiteResult,
} from "./types.js";

const DEFAULT_TIME = 500;
const DEFAULT_WARMUP_TIME = 100;
const DEFAULT_BATCH_SIZE = 1000;
const DEFAULT_MIN_SAMPLES = 16;
const DEFAULT_ROUNDS = 5;
const NANOSECONDS_PER_MILLISECOND = 1_000_000;

type AdapterEntry = {
	adapter: CacheAdapter;
	info: AdapterInfo;
	/** The error message when the adapter did not pass the probe. */
	error?: string;
};

type Settings = {
	time: number;
	warmupTime: number;
	batchSize: number;
	minSamples: number;
	rounds: number;
};

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Close a cache. An error from `close()` must not stop the other libraries.
 * @returns The error message when `close()` throws or rejects.
 */
async function closeCache(cache: CacheInstance): Promise<string | undefined> {
	try {
		await cache.close?.();
		return undefined;
	} catch (error) {
		return errorMessage(error);
	}
}

function emptyMeasurement(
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

function selectByName<T extends { name: string }>(
	items: T[],
	names: string[] | undefined,
	kind: string,
): T[] {
	if (!names) {
		return items;
	}

	const wanted = new Set(names.map((name) => name.toLowerCase()));
	const selected = items.filter((item) => wanted.has(item.name.toLowerCase()));
	for (const item of selected) {
		wanted.delete(item.name.toLowerCase());
	}

	if (wanted.size > 0) {
		const available = items.map((item) => `"${item.name}"`).join(", ");
		throw new Error(
			`Unknown ${kind}: ${[...wanted].map((name) => `"${name}"`).join(", ")}. Available: ${available}.`,
		);
	}

	return selected;
}

function positiveInteger(
	value: number | undefined,
	fallback: number,
	name: string,
): number {
	const result = value ?? fallback;
	if (!Number.isInteger(result) || result < 1) {
		throw new Error(`The option "${name}" must be an integer of 1 or more.`);
	}

	return result;
}

type Prepared = {
	entry: AdapterEntry;
	/** The cache that the scenario uses. A reset can replace it. */
	cache: CacheInstance;
	/** The index of the next operation. */
	index: number;
	/** The time of each operation, in milliseconds. One sample for each batch. */
	samples: number[];
	/** Do the preparation and one batch. Return the time of the batch in milliseconds. */
	sample: () => Promise<number>;
};

/**
 * Make a cache for a scenario and do the preparation that the benchmark does not time.
 * @returns The prepared state, or the measurement when the scenario cannot run.
 */
async function prepare(
	suite: Suite,
	scenario: Scenario,
	entry: AdapterEntry,
	size: number,
): Promise<Prepared | Measurement> {
	const { adapter, info } = entry;
	const { workload } = suite;
	const createOptions = { maxSize: suite.maxSize };
	let cache: CacheInstance;
	try {
		cache = isolate(await adapter.create(createOptions));
	} catch (error) {
		return emptyMeasurement(info.label, "failed", errorMessage(error));
	}

	try {
		const missing = missingCapabilities(cache, scenario.requires);
		if (missing.length > 0) {
			const closeError = await closeCache(cache);
			return closeError
				? emptyMeasurement(info.label, "failed", closeError)
				: emptyMeasurement(
						info.label,
						"skipped",
						`The cache has no ${missing.map((name) => `${name}()`).join(", ")} method.`,
					);
		}

		await scenario.setup?.(cache, workload);
	} catch (error) {
		// The report shows the first error. An error from close() does not replace it.
		await closeCache(cache);
		return emptyMeasurement(info.label, "failed", errorMessage(error));
	}

	const run = scenario.run;

	// Only the loop of the batch is between the two timer calls.
	// Thus the preparation before a batch is not in the result.
	const runBatch = (cache: CacheInstance, start: number): number => {
		const end = start + size;
		const startTime = performance.now();
		for (let i = start; i < end; i++) {
			run(cache, workload, i);
		}

		return performance.now() - startTime;
	};

	const runBatchAsync = async (
		cache: CacheInstance,
		start: number,
	): Promise<number> => {
		const end = start + size;
		const startTime = performance.now();
		for (let i = start; i < end; i++) {
			await run(cache, workload, i);
		}

		return performance.now() - startTime;
	};

	const prepared: Prepared = {
		entry,
		cache,
		index: 0,
		samples: [],
		async sample() {
			if (scenario.emptyBeforeBatch) {
				if (prepared.cache.clear) {
					await prepared.cache.clear();
				} else {
					await prepared.cache.close?.();
					prepared.cache = isolate(await adapter.create(createOptions));
				}
			}

			const start = prepared.index;
			await scenario.beforeBatch?.(prepared.cache, workload, { start, size });
			const elapsed = info.async
				? await runBatchAsync(prepared.cache, start)
				: runBatch(prepared.cache, start);
			prepared.index = start + size;
			return elapsed;
		},
	};

	return prepared;
}

/**
 * Take samples from one library until the time and the minimum number of samples are complete.
 * @param keep Set to `false` for the warmup. The function then discards the samples.
 */
async function sampleFor(
	prepared: Prepared,
	time: number,
	minSamples: number,
	size: number,
	keep: boolean,
): Promise<void> {
	const deadline = performance.now() + time;
	let count = 0;
	do {
		const elapsed = await prepared.sample();
		if (keep) {
			prepared.samples.push(elapsed / size);
		}

		count++;
	} while (count < minSamples || performance.now() < deadline);
}

/**
 * Measure one scenario for all cache libraries.
 *
 * The function does these steps to give each library the same conditions:
 * 1. It prepares all libraries and runs one batch for each of them. Thus the JavaScript
 *    engine has the same call data for the first library and for the last library.
 * 2. It measures in rounds. Each round takes samples from each library.
 *    Thus a change of the computer load has an effect on all libraries.
 */
async function runScenario(
	suite: Suite,
	scenario: Scenario,
	entries: AdapterEntry[],
	settings: Settings,
): Promise<Measurement[]> {
	const { batchSize, rounds } = settings;
	const states: Array<Prepared | Measurement> = [];
	for (const entry of entries) {
		states.push(
			entry.error
				? emptyMeasurement(entry.info.label, "failed", entry.error)
				: await prepare(suite, scenario, entry, batchSize),
		);
	}

	// Do a step for each library that did not fail. Start with a different library in each round.
	const forEachPrepared = async (
		round: number,
		step: (prepared: Prepared) => Promise<void>,
	) => {
		for (let offset = 0; offset < states.length; offset++) {
			const index = (round + offset) % states.length;
			const state = states[index];
			if (!("sample" in state)) {
				continue;
			}

			try {
				await step(state);
			} catch (error) {
				await closeCache(state.cache);
				states[index] = emptyMeasurement(
					state.entry.info.label,
					"failed",
					errorMessage(error),
				);
			}
		}
	};

	await forEachPrepared(0, async (prepared) => {
		await prepared.sample();
	});

	if (settings.warmupTime > 0) {
		await forEachPrepared(0, (prepared) =>
			sampleFor(prepared, settings.warmupTime, 1, batchSize, false),
		);
	}

	(globalThis as { gc?: () => void }).gc?.();

	const roundTime = settings.time / rounds;
	const roundSamples = Math.ceil(settings.minSamples / rounds);
	for (let round = 0; round < rounds; round++) {
		await forEachPrepared(round, (prepared) =>
			sampleFor(prepared, roundTime, roundSamples, batchSize, true),
		);
	}

	const measurements: Measurement[] = [];
	for (const state of states) {
		if (!("sample" in state)) {
			measurements.push(state);
			continue;
		}

		const closeError = await closeCache(state.cache);
		if (closeError) {
			measurements.push(
				emptyMeasurement(state.entry.info.label, "failed", closeError),
			);
			continue;
		}

		const summary = summarize(state.samples);
		const averageNs = summary.mean * NANOSECONDS_PER_MILLISECOND;
		measurements.push({
			adapter: state.entry.info.label,
			status: "ok",
			opsPerSecond: 1_000_000_000 / averageNs,
			averageNs,
			p99Ns: summary.p99 * NANOSECONDS_PER_MILLISECOND,
			marginPercent: summary.marginPercent,
			samples: summary.count,
		});
	}

	return measurements;
}

async function runChecks(
	suite: Suite,
	entries: AdapterEntry[],
	report: (message: string) => void,
): Promise<ChecksResult> {
	const columns: string[] = [];
	const rows: ChecksResult["rows"] = [];

	for (const { adapter, info, error } of entries) {
		if (error) {
			rows.push({ adapter: info.label, values: {}, error });
			continue;
		}

		const created: CacheInstance[] = [];
		const values: CheckValues = {};
		const row: ChecksResult["rows"][number] = { adapter: info.label, values };
		try {
			for (const check of suite.checks) {
				report(`${suite.name} › ${check.name} › ${info.label}`);
				Object.assign(
					values,
					await check.run({
						workload: suite.workload,
						create: async (options = { maxSize: suite.maxSize }) => {
							const cache = await adapter.create(options);
							created.push(cache);
							return cache;
						},
					}),
				);
			}
		} catch (checkError) {
			row.error = errorMessage(checkError);
		} finally {
			for (const cache of created) {
				const closeError = await closeCache(cache);
				if (closeError && !row.error) {
					row.error = closeError;
				}
			}
		}

		for (const column of Object.keys(values)) {
			if (!columns.includes(column)) {
				columns.push(column);
			}
		}

		rows.push(row);
	}

	return { columns, rows };
}

/**
 * Run all scenarios and checks of a suite for each cache library.
 *
 * A library that throws an error gets the status `failed`. The other libraries continue.
 * @param suite The suite to run.
 * @param adapters One adapter for each cache library.
 * @param options The run options.
 * @returns The result object for the reporters.
 * @throws When the adapters or the options are not valid.
 */
export async function runSuite(
	suite: Suite,
	adapters: CacheAdapter[],
	options: RunOptions = {},
): Promise<SuiteResult> {
	const names = new Set<string>();
	for (const adapter of adapters) {
		if (names.has(adapter.name)) {
			throw new Error(
				`More than one adapter has the name "${adapter.name}". Each name must be unique.`,
			);
		}

		names.add(adapter.name);
	}

	const selectedAdapters = selectByName(adapters, options.only, "adapter");
	if (selectedAdapters.length === 0) {
		throw new Error("Give one or more adapters to runSuite().");
	}

	const scenarios = selectByName(
		suite.scenarios,
		options.scenarios,
		"scenario",
	);

	const requestedBatchSize = positiveInteger(
		options.batchSize,
		DEFAULT_BATCH_SIZE,
		"batchSize",
	);
	const settings: Settings = {
		time: options.time ?? DEFAULT_TIME,
		warmupTime: options.warmupTime ?? DEFAULT_WARMUP_TIME,
		// A batch must not use a key two times, and it must not fill a cache above its limit.
		batchSize: Math.min(
			requestedBatchSize,
			suite.workload.size,
			suite.maxSize ?? Number.POSITIVE_INFINITY,
		),
		minSamples: positiveInteger(
			options.minSamples,
			DEFAULT_MIN_SAMPLES,
			"minSamples",
		),
		rounds: positiveInteger(options.rounds, DEFAULT_ROUNDS, "rounds"),
	};
	const cwd = options.cwd ?? process.cwd();
	const report = options.onProgress ?? (() => {});
	const date = new Date().toISOString();

	const entries: AdapterEntry[] = [];
	for (const adapter of selectedAdapters) {
		try {
			const async = await probeAdapter(adapter, { maxSize: suite.maxSize });
			entries.push({ adapter, info: describeAdapter(adapter, cwd, async) });
		} catch (error) {
			entries.push({
				adapter,
				info: describeAdapter(adapter, cwd, adapter.async ?? false),
				error: errorMessage(error),
			});
		}
	}

	const scenarioResults: ScenarioResult[] = [];
	for (const scenario of scenarios) {
		report(`${suite.name} › ${scenario.name}`);
		scenarioResults.push({
			name: scenario.name,
			...(scenario.description ? { description: scenario.description } : {}),
			measurements: await runScenario(suite, scenario, entries, settings),
		});
	}

	const checks =
		suite.checks.length > 0
			? await runChecks(suite, entries, report)
			: undefined;

	return {
		suite: suite.name,
		...(suite.description ? { description: suite.description } : {}),
		date,
		environment: getEnvironment(),
		parameters: {
			...suite.workload.describe(),
			...(suite.maxSize === undefined ? {} : { maxSize: suite.maxSize }),
			...suite.parameters,
			batchSize: settings.batchSize,
			time: `${settings.time} ms`,
		},
		adapters: entries.map((entry) => entry.info),
		scenarios: scenarioResults,
		...(checks ? { checks } : {}),
	};
}
