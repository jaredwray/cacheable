import type { Workload } from "./workload.js";

/**
 * The result of a cache operation. A library can return the value or a promise.
 */
export type MaybePromise<T> = T | Promise<T>;

/**
 * The object that the benchmark calls. `get` and `set` are mandatory.
 * The benchmark skips a scenario when the cache does not have a method that the scenario needs.
 */
export type CacheInstance = {
	/** Get a value. Return `undefined` or `null` when the key is not in the cache. */
	get(key: string): unknown;
	/** Set a value that does not expire. */
	set(key: string, value: unknown): unknown;
	/** Set a value that expires after `ttlMs` milliseconds. */
	setWithTtl?(key: string, value: unknown, ttlMs: number): unknown;
	/** Delete a key. */
	delete?(key: string): unknown;
	/** Tell if a key is in the cache. */
	has?(key: string): unknown;
	/** Delete all keys. */
	clear?(): unknown;
	/** Release timers, connections, and other resources. */
	close?(): unknown;
};

/**
 * An optional method of {@link CacheInstance} that a scenario can require.
 */
export type Capability = "setWithTtl" | "delete" | "has" | "clear";

/**
 * The options that the benchmark gives to `CacheAdapter.create`.
 */
export type CacheCreateOptions = {
	/**
	 * The maximum number of items that the cache can hold.
	 * `undefined` means that the cache must not evict items.
	 */
	maxSize?: number;
};

/**
 * The connection between the benchmark and one cache library.
 */
export type CacheAdapter = {
	/** The name that the reports show. */
	name: string;
	/** The npm package name. The benchmark reads the installed version from it. */
	package?: string;
	/** The version that the reports show. This value has priority over `package`. */
	version?: string;
	/**
	 * Set to `true` if the cache returns promises, or to `false` if it does not.
	 * The benchmark finds the mode automatically when you omit this property.
	 */
	async?: boolean;
	/** Make a new, empty cache. */
	create(options: CacheCreateOptions): MaybePromise<CacheInstance>;
};

/**
 * The position of one batch in the sequence of operations.
 */
export type Batch = {
	/** The index of the first operation in the batch. */
	start: number;
	/** The number of operations in the batch. */
	size: number;
};

/**
 * One measured operation with its preparation.
 */
export type Scenario = {
	/** The name that the reports show. */
	name: string;
	/** A short description of the operation. */
	description?: string;
	/** The optional cache methods that the scenario needs. */
	requires?: Capability[];
	/** Set to `true` to start each batch with an empty cache. */
	emptyBeforeBatch?: boolean;
	/** Prepare the cache one time before the measurement. The benchmark does not measure this function. */
	setup?(cache: CacheInstance, workload: Workload): unknown;
	/** Prepare the cache before each batch. The benchmark does not measure this function. */
	beforeBatch?(cache: CacheInstance, workload: Workload, batch: Batch): unknown;
	/**
	 * Do one operation. Return the result of the cache call.
	 * The benchmark awaits the result when the cache is asynchronous.
	 */
	run(cache: CacheInstance, workload: Workload, index: number): unknown;
};

/**
 * The values that a check gives for one cache library. Each property is one report column.
 */
export type CheckValues = Record<string, string | number>;

/**
 * The data that the benchmark gives to a check.
 */
export type CheckContext = {
	/** Make a new, empty cache from the adapter. */
	create(options?: CacheCreateOptions): Promise<CacheInstance>;
	/** The workload of the suite. */
	workload: Workload;
};

/**
 * A behavior test that the benchmark does not time.
 */
export type Check = {
	/** The name of the check. */
	name: string;
	/** Do the check and return one value for each report column. */
	run(context: CheckContext): Promise<CheckValues>;
};

/**
 * The options of `runSuite`.
 */
export type RunOptions = {
	/**
	 * The measurement time for each scenario and library, in milliseconds.
	 * The time includes the preparation before each batch. Default: 500.
	 */
	time?: number;
	/** The warmup time for each scenario and library, in milliseconds. Default: 100. */
	warmupTime?: number;
	/** The number of operations in one sample. Default: 1000. */
	batchSize?: number;
	/** The minimum number of samples. Default: 16. */
	minSamples?: number;
	/**
	 * The number of measurement rounds. Each round takes samples from each library.
	 * Default: 5.
	 */
	rounds?: number;
	/** Run only the adapters that have these names. */
	only?: string[];
	/** Run only the scenarios that have these names. */
	scenarios?: string[];
	/** The directory from which the benchmark finds installed package versions. Default: `process.cwd()`. */
	cwd?: string;
	/** A function that receives each progress message. */
	onProgress?: (message: string) => void;
};

/**
 * The state of one measurement.
 * - `ok`: the measurement is complete.
 * - `skipped`: the cache does not have a method that the scenario needs.
 * - `failed`: the adapter or the scenario threw an error.
 */
export type MeasurementStatus = "ok" | "skipped" | "failed";

/**
 * The result of one scenario for one cache library.
 */
export type Measurement = {
	/** The report label of the adapter. */
	adapter: string;
	status: MeasurementStatus;
	/** The cause of a `skipped` or `failed` status. */
	reason?: string;
	/** The number of operations for each second. */
	opsPerSecond: number;
	/** The mean time of one operation, in nanoseconds. */
	averageNs: number;
	/** The 99th percentile of the sample times, in nanoseconds for each operation. */
	p99Ns: number;
	/** The relative margin of error of the mean time, in percent. */
	marginPercent: number;
	/** The number of samples. Each sample is one batch. */
	samples: number;
};

/**
 * The results of one scenario for all cache libraries.
 */
export type ScenarioResult = {
	name: string;
	description?: string;
	measurements: Measurement[];
};

/**
 * The results of the checks of a suite.
 */
export type ChecksResult = {
	/** The column names, in report sequence. */
	columns: string[];
	rows: Array<{
		/** The report label of the adapter. */
		adapter: string;
		values: CheckValues;
		/** The error message when a check failed. */
		error?: string;
	}>;
};

/**
 * The computer and the software that ran the benchmark.
 */
export type Environment = {
	/** The version of `@cacheable/benchmark`. */
	benchmark: string;
	/** The runtime version, for example `v22.12.0`. */
	node: string;
	platform: string;
	arch: string;
	/** The CPU model name. */
	cpu: string;
	/** The number of logical CPU cores. */
	cores: number;
};

/**
 * One cache library in a result.
 */
export type AdapterInfo = {
	name: string;
	version?: string;
	/** The name and the version together. */
	label: string;
	/** `true` when the benchmark awaited the cache calls. */
	async: boolean;
};

/**
 * The full result of one suite. The reporters read this object.
 */
export type SuiteResult = {
	suite: string;
	description?: string;
	/** The start time, in ISO 8601 format. */
	date: string;
	environment: Environment;
	/** The workload and run parameters, for example `{ keys: 10000 }`. */
	parameters: Record<string, string | number>;
	adapters: AdapterInfo[];
	scenarios: ScenarioResult[];
	checks?: ChecksResult;
};
