import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { defineAdapter, mapAdapter } from "../src/adapter.js";
import { runSuite } from "../src/runner.js";
import { defineScenario, Suite } from "../src/suite.js";
import type { CacheAdapter, CacheInstance, Scenario } from "../src/types.js";
import { Workload } from "../src/workload.js";
import { calls, fast, PROBE_KEY, recording } from "./helpers.js";

const getScenario: Scenario = defineScenario({
	name: "get",
	description: "Read keys.",
	setup: (cache, workload) => workload.fill(cache),
	run: (cache, workload, index) => cache.get(workload.key(index)),
});

function suiteOf(...scenarios: Scenario[]): Suite {
	return new Suite({ name: "Test suite", workload: { keys: 20 }, scenarios });
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("runSuite results", () => {
	test("gives one measurement for each scenario and adapter, in the sequence of the input", async () => {
		const second = defineScenario({
			name: "set",
			run: (cache, workload, index) =>
				cache.set(workload.key(index), workload.value(index)),
		});
		const other = recording("other");
		const result = await runSuite(
			new Suite({
				name: "Test suite",
				description: "A test.",
				workload: { keys: 20, seed: 3 },
				scenarios: [getScenario, second],
				parameters: { extra: "yes" },
			}),
			[mapAdapter, other.adapter],
			{ ...fast, minSamples: 4 },
		);

		expect(result.suite).toBe("Test suite");
		expect(result.description).toBe("A test.");
		expect(Number.isNaN(Date.parse(result.date))).toBe(false);
		expect(result.environment.node).toBe(process.version);
		expect(result.parameters).toEqual({
			keys: 20,
			value: "string (100 characters)",
			seed: 3,
			extra: "yes",
			batchSize: 10,
			time: "1 ms",
		});
		expect(result.adapters).toEqual([
			{ name: "Map (baseline)", label: "Map (baseline)", async: false },
			{ name: "other", label: "other", async: false },
		]);
		expect(result.scenarios.map((scenario) => scenario.name)).toEqual([
			"get",
			"set",
		]);
		expect(result.scenarios[0].description).toBe("Read keys.");
		expect(result.scenarios[1]).not.toHaveProperty("description");
		expect(result.checks).toBeUndefined();

		for (const scenario of result.scenarios) {
			expect(scenario.measurements.map((m) => m.adapter)).toEqual([
				"Map (baseline)",
				"other",
			]);
			for (const measurement of scenario.measurements) {
				expect(measurement.status).toBe("ok");
				expect(measurement.samples).toBeGreaterThanOrEqual(4);
				expect(measurement.averageNs).toBeGreaterThan(0);
				expect(measurement.p99Ns).toBeGreaterThan(0);
				expect(measurement.opsPerSecond).toBeCloseTo(
					1e9 / measurement.averageNs,
					3,
				);
				expect(measurement.marginPercent).toBeGreaterThanOrEqual(0);
			}
		}
	});

	test("measures only the operations of the batch, not the preparation", async () => {
		// The preparation of each batch takes 50 ms. One batch of 10 Map reads takes much less.
		const slowPreparation = defineScenario({
			name: "slow preparation",
			beforeBatch: () => new Promise((resolve) => setTimeout(resolve, 50)),
			run: (cache, workload, index) => cache.get(workload.key(index)),
		});
		const result = await runSuite(suiteOf(slowPreparation), [mapAdapter], fast);
		const [measurement] = result.scenarios[0].measurements;
		const batchMilliseconds = (measurement.averageNs * 10) / 1_000_000;

		expect(measurement.status).toBe("ok");
		expect(batchMilliseconds).toBeLessThan(25);
	});

	test("discards the samples of the first batch and of the warmup", async () => {
		const withoutWarmup = recording("a");
		const first = await runSuite(
			suiteOf(getScenario),
			[withoutWarmup.adapter],
			fast,
		);
		const measured = first.scenarios[0].measurements[0].samples * 10;
		// One batch runs before the measurement, for each library.
		expect(calls(withoutWarmup.ops, "get")).toHaveLength(measured + 10);

		const withWarmup = recording("b");
		const second = await runSuite(suiteOf(getScenario), [withWarmup.adapter], {
			...fast,
			warmupTime: 5,
		});
		const measuredWithWarmup = second.scenarios[0].measurements[0].samples * 10;
		expect(calls(withWarmup.ops, "get").length).toBeGreaterThan(
			measuredWithWarmup + 10,
		);
	});

	test("takes samples from each adapter in each round, and starts each round with a different adapter", async () => {
		const ops: ReturnType<typeof recording>["ops"] = [];
		const a = recording("a", {}, ops);
		const b = recording("b", {}, ops);
		// With a time of 0, each round takes the minimum number of samples: 6 / 3 = 2.
		await runSuite(suiteOf(getScenario), [a.adapter, b.adapter], {
			...fast,
			time: 0,
			minSamples: 6,
			rounds: 3,
		});

		const batches = calls(ops, "get")
			.filter((_op, index) => index % 10 === 0)
			.map((op) => op.adapter)
			.join("");

		// One batch for each adapter before the measurement, then the three rounds.
		expect(batches).toBe("ab" + "aabb" + "bbaa" + "aabb");
	});

	test("clamps the batch size to the number of keys and to the size limit", async () => {
		const byKeys = await runSuite(suiteOf(getScenario), [mapAdapter], {
			...fast,
			batchSize: 1000,
		});
		expect(byKeys.parameters.batchSize).toBe(20);

		const bySize = await runSuite(
			new Suite({
				name: "limited",
				workload: { keys: 20 },
				maxSize: 5,
				scenarios: [getScenario],
			}),
			[mapAdapter],
			{ ...fast, batchSize: 1000 },
		);
		expect(bySize.parameters.batchSize).toBe(5);
		expect(bySize.parameters.maxSize).toBe(5);
	});

	test("gives the size limit of the suite to each adapter", async () => {
		const limited = recording("limited");
		await runSuite(
			new Suite({
				name: "limited",
				workload: { keys: 20 },
				maxSize: 7,
				scenarios: [getScenario],
			}),
			[limited.adapter],
			fast,
		);

		// The first cache is for the adapter probe. A cache library can need the limit.
		expect(calls(limited.ops, "create").map((op) => op.options)).toEqual([
			{ maxSize: 7 },
			{ maxSize: 7 },
		]);
	});

	test("reports the progress of each scenario", async () => {
		const messages: string[] = [];
		await runSuite(suiteOf(getScenario), [mapAdapter], {
			...fast,
			onProgress: (message) => messages.push(message),
		});

		expect(messages).toEqual(["Test suite › get"]);
	});

	test("starts the garbage collector before the measurement when it is available", async () => {
		const gc = vi.fn();
		vi.stubGlobal("gc", gc);
		await runSuite(
			suiteOf(getScenario, { ...getScenario, name: "get 2" }),
			[mapAdapter],
			fast,
		);

		expect(gc).toHaveBeenCalledTimes(2);
	});

	test("measures when the runtime does not permit code generation from strings", async () => {
		vi.stubGlobal(
			"Function",
			class {
				constructor() {
					throw new EvalError("Code generation from strings disallowed");
				}
			},
		);
		const result = await runSuite(suiteOf(getScenario), [mapAdapter], fast);

		expect(result.scenarios[0].measurements[0].status).toBe("ok");
	});
});

describe("runSuite cache lifecycle", () => {
	test("closes each cache that it made", async () => {
		const adapter = recording("a", { omit: ["has"] });
		const needsHas = defineScenario({
			name: "has",
			requires: ["has"],
			run: (cache, workload, index) => cache.has?.(workload.key(index)),
		});
		await runSuite(suiteOf(getScenario, needsHas), [adapter.adapter], fast);

		expect(calls(adapter.ops, "create")).toHaveLength(3);
		expect(calls(adapter.ops, "close")).toHaveLength(3);
	});

	test("starts each batch with an empty cache through clear()", async () => {
		const adapter = recording("a");
		const scenario = defineScenario({
			name: "set (new)",
			emptyBeforeBatch: true,
			run: (cache, workload, index) =>
				cache.set(workload.key(index), workload.value(index)),
		});
		await runSuite(suiteOf(scenario), [adapter.adapter], fast);

		const sets = calls(adapter.ops, "set");
		expect(sets.length).toBeGreaterThan(20);
		expect(
			sets.every((op) => op.present === false && (op.size ?? 0) < 10),
		).toBe(true);
		expect(calls(adapter.ops, "clear").length).toBe(sets.length / 10);
	});

	test("starts each batch with a new cache when the cache has no clear()", async () => {
		const adapter = recording("a", { omit: ["clear"] });
		const scenario = defineScenario({
			name: "set (new)",
			emptyBeforeBatch: true,
			run: (cache, workload, index) =>
				cache.set(workload.key(index), workload.value(index)),
		});
		await runSuite(suiteOf(scenario), [adapter.adapter], fast);

		const sets = calls(adapter.ops, "set");
		const batches = sets.length / 10;
		expect(sets.every((op) => op.present === false)).toBe(true);
		// One cache for the probe, one for the preparation, and one for each batch.
		expect(calls(adapter.ops, "create")).toHaveLength(batches + 2);
		expect(calls(adapter.ops, "close")).toHaveLength(batches + 2);
	});

	test("gives the position of the batch to beforeBatch()", async () => {
		const batches: Array<{ start: number; size: number }> = [];
		const scenario = defineScenario({
			name: "positions",
			beforeBatch: (_cache, _workload, batch) => {
				batches.push(batch);
			},
			run: (cache, workload, index) => cache.get(workload.key(index)),
		});
		await runSuite(suiteOf(scenario), [mapAdapter], fast);

		expect(batches.slice(0, 3)).toEqual([
			{ start: 0, size: 10 },
			{ start: 10, size: 10 },
			{ start: 20, size: 10 },
		]);
	});
});

describe("runSuite synchronous and asynchronous caches", () => {
	test("does not wait for a synchronous cache", async () => {
		const adapter = recording("sync");
		const result = await runSuite(
			suiteOf(getScenario),
			[adapter.adapter],
			fast,
		);

		expect(result.adapters[0].async).toBe(false);
	});

	test("waits for each operation of an asynchronous cache", async () => {
		const adapter = recording("async", { async: true });
		const result = await runSuite(
			suiteOf(getScenario),
			[adapter.adapter],
			fast,
		);

		expect(result.adapters[0].async).toBe(true);
		expect(result.scenarios[0].measurements[0].status).toBe("ok");
		expect(adapter.maxInFlight()).toBe(1);
		expect(calls(adapter.ops, "get").every((op) => op.present)).toBe(true);
	});

	test("uses the async property of the adapter when it is set", async () => {
		const adapter: CacheAdapter = {
			...recording("forced").adapter,
			async: true,
		};
		const result = await runSuite(suiteOf(getScenario), [adapter], fast);

		expect(result.adapters[0].async).toBe(true);
		expect(result.scenarios[0].measurements[0].status).toBe("ok");
	});
});

describe("runSuite versions", () => {
	const directories: string[] = [];
	const makeProject = (manifest: string) => {
		const root = mkdtempSync(path.join(os.tmpdir(), "benchmark-"));
		directories.push(root);
		const packageDirectory = path.join(
			root,
			"node_modules",
			"@scope",
			"fake-cache",
		);
		mkdirSync(packageDirectory, { recursive: true });
		writeFileSync(path.join(packageDirectory, "package.json"), manifest);
		const nested = path.join(root, "packages", "app");
		mkdirSync(nested, { recursive: true });
		return { root, nested };
	};

	afterEach(() => {
		for (const directory of directories.splice(0)) {
			rmSync(directory, { recursive: true, force: true });
		}
	});

	const fake = defineAdapter({
		name: "fake",
		package: "@scope/fake-cache",
		create: () => new Map(),
	});

	test("reads the installed version from node_modules of a parent directory", async () => {
		const { nested } = makeProject(
			'{"name":"@scope/fake-cache","version":"9.8.7"}',
		);
		const result = await runSuite(suiteOf(getScenario), [fake], {
			...fast,
			cwd: nested,
		});

		expect(result.adapters[0]).toEqual({
			name: "fake",
			version: "9.8.7",
			label: "fake 9.8.7",
			async: false,
		});
		expect(result.scenarios[0].measurements[0].adapter).toBe("fake 9.8.7");
	});

	test("prefers the version property of the adapter", async () => {
		const { root } = makeProject('{"version":"9.8.7"}');
		const result = await runSuite(
			suiteOf(getScenario),
			[{ ...fake, version: "1.2.3-local" }],
			{ ...fast, cwd: root },
		);

		expect(result.adapters[0].label).toBe("fake 1.2.3-local");
	});

	test.each([
		["is not installed", undefined],
		["has a manifest that is not valid JSON", "{ not json"],
		["has a manifest without a version", '{"name":"@scope/fake-cache"}'],
	])("shows only the name when the package %s", async (_case, manifest) => {
		const cwd = manifest
			? makeProject(manifest).root
			: mkdtempSync(path.join(os.tmpdir(), "benchmark-empty-"));
		directories.push(cwd);
		const result = await runSuite(suiteOf(getScenario), [fake], {
			...fast,
			cwd,
		});

		expect(result.adapters[0]).toEqual({
			name: "fake",
			label: "fake",
			async: false,
		});
	});
});

describe("runSuite selection and validation", () => {
	test("runs only the selected adapters and scenarios, without regard to letter case", async () => {
		const result = await runSuite(
			suiteOf(getScenario, { ...getScenario, name: "Other" }),
			[mapAdapter, recording("Second").adapter],
			{ ...fast, only: ["second"], scenarios: ["OTHER"] },
		);

		expect(result.adapters.map((adapter) => adapter.name)).toEqual(["Second"]);
		expect(result.scenarios.map((scenario) => scenario.name)).toEqual([
			"Other",
		]);
	});

	test("rejects a name that no adapter has", async () => {
		await expect(
			runSuite(suiteOf(getScenario), [mapAdapter], { ...fast, only: ["nope"] }),
		).rejects.toThrow('Unknown adapter: "nope". Available: "Map (baseline)".');
	});

	test("rejects a name that no scenario has", async () => {
		await expect(
			runSuite(suiteOf(getScenario), [mapAdapter], {
				...fast,
				scenarios: ["get", "nope"],
			}),
		).rejects.toThrow('Unknown scenario: "nope". Available: "get".');
	});

	test("rejects two adapters with the same name", async () => {
		await expect(
			runSuite(suiteOf(getScenario), [mapAdapter, mapAdapter], fast),
		).rejects.toThrow('More than one adapter has the name "Map (baseline)".');
	});

	test("rejects an empty list of adapters", async () => {
		await expect(runSuite(suiteOf(getScenario), [], fast)).rejects.toThrow(
			"Give one or more adapters to runSuite().",
		);
	});

	test.each(["batchSize", "minSamples", "rounds"] as const)(
		"rejects a %s that is not a positive integer",
		async (option) => {
			await expect(
				runSuite(suiteOf(getScenario), [mapAdapter], { ...fast, [option]: 0 }),
			).rejects.toThrow(
				`The option "${option}" must be an integer of 1 or more.`,
			);
		},
	);

	test("uses the default options", async () => {
		const result = await runSuite(
			new Suite({
				name: "defaults",
				workload: { keys: 2000 },
				scenarios: [getScenario],
			}),
			[mapAdapter],
		);

		expect(result.parameters).toMatchObject({
			batchSize: 1000,
			time: "500 ms",
		});
		// Five rounds with a minimum of 16 samples: 4 samples for each round.
		expect(result.scenarios[0].measurements[0].samples).toBeGreaterThanOrEqual(
			20,
		);
	});
});

describe("runSuite failures", () => {
	const good = () => recording("good");
	const expectFailure = async (
		adapter: CacheAdapter,
		scenario: Scenario,
		reason: string,
	) => {
		const other = good();
		const result = await runSuite(
			suiteOf(scenario),
			[adapter, other.adapter],
			fast,
		);
		const [failed, ok] = result.scenarios[0].measurements;

		expect(failed).toMatchObject({ status: "failed", reason, samples: 0 });
		expect(ok.status).toBe("ok");
		return other;
	};

	test("a skipped scenario gives the name of the method that the cache does not have", async () => {
		const scenario = defineScenario({
			name: "needs two",
			requires: ["has", "delete"],
			run: (cache, workload, index) => cache.has?.(workload.key(index)),
		});
		const adapter = recording("small", { omit: ["has", "delete"] });
		const result = await runSuite(
			suiteOf(scenario),
			[adapter.adapter, mapAdapter],
			fast,
		);

		expect(result.scenarios[0].measurements[0]).toMatchObject({
			status: "skipped",
			reason: "The cache has no has(), delete() method.",
		});
		expect(result.scenarios[0].measurements[1].status).toBe("ok");
		expect(calls(adapter.ops, "has")).toHaveLength(0);
	});

	test("fails an adapter when create() throws", async () => {
		await expectFailure(
			{
				name: "broken",
				create: () => {
					throw new Error("cannot connect");
				},
			},
			getScenario,
			"cannot connect",
		);
	});

	test("fails an adapter when create() does not return a cache", async () => {
		await expectFailure(
			{ name: "broken", create: () => ({}) as never },
			getScenario,
			"create() must return an object with get() and set() methods.",
		);
		await expectFailure(
			{ name: "broken", create: () => undefined as never },
			getScenario,
			"create() must return an object with get() and set() methods.",
		);
	});

	test("fails an adapter when get() does not return the value that set() stored", async () => {
		await expectFailure(
			{ name: "broken", create: () => ({ get: () => "other", set: () => {} }) },
			getScenario,
			"get() did not return the value that set() stored.",
		);
	});

	test("runs an adapter that cannot make a cache without the size limit of the suite", async () => {
		const adapter: CacheAdapter = {
			name: "limit only",
			create: ({ maxSize }) => {
				if (maxSize === undefined) {
					throw new Error("maxSize is mandatory");
				}

				return new Map();
			},
		};
		const result = await runSuite(
			new Suite({
				name: "limited",
				workload: { keys: 20 },
				maxSize: 5,
				scenarios: [getScenario],
			}),
			[adapter],
			fast,
		);

		expect(result.scenarios[0].measurements[0].status).toBe("ok");
	});

	test("fails an adapter when create() throws after the adapter probe", async () => {
		let created = 0;
		await expectFailure(
			{
				name: "broken",
				create: () => {
					if (++created > 1) {
						throw new Error("too many connections");
					}

					return new Map();
				},
			},
			getScenario,
			"too many connections",
		);
	});

	/** Make an adapter that throws after a number of calls of one method. */
	const breaking = (method: "get" | "set", after: number, error: unknown) => {
		const counts = { calls: 0, created: 0, closed: 0 };
		const guard = (name: string, key: string) => {
			if (name === method && key !== PROBE_KEY && ++counts.calls > after) {
				throw error;
			}
		};
		const adapter: CacheAdapter = {
			name: "broken",
			create: () => {
				counts.created++;
				const store = new Map<string, unknown>();
				return {
					get: (key) => {
						guard("get", key);
						return store.get(key);
					},
					set: (key, value) => {
						guard("set", key);
						store.set(key, value);
					},
					close: () => {
						counts.closed++;
					},
				};
			},
		};
		return { adapter, counts };
	};

	test("fails an adapter when setup() throws, and closes the cache", async () => {
		const broken = breaking("set", 3, "a string error");
		await expectFailure(broken.adapter, getScenario, "a string error");

		// One cache for the probe and one for the scenario.
		expect(broken.counts).toMatchObject({ created: 2, closed: 2 });
	});

	test("fails an adapter when an operation throws in the first batch, and closes the cache", async () => {
		const broken = breaking("get", 4, new Error("read failed"));
		await expectFailure(broken.adapter, getScenario, "read failed");

		expect(broken.counts).toMatchObject({ calls: 5, created: 2, closed: 2 });
	});

	test("fails an adapter when an operation throws during the measurement", async () => {
		const broken = breaking("get", 15, new Error("read failed later"));
		const other = await expectFailure(
			broken.adapter,
			getScenario,
			"read failed later",
		);

		expect(broken.counts).toMatchObject({ created: 2, closed: 2 });
		// The other adapter continues after the failure.
		expect(calls(other.ops, "get").length).toBeGreaterThan(20);
	});

	test("fails an adapter when beforeBatch() throws", async () => {
		const scenario = defineScenario({
			name: "preparation throws",
			beforeBatch: (cache) => cache.set("prepared", 1),
			run: (cache, workload, index) => cache.get(workload.key(index)),
		});
		await expectFailure(
			breaking("set", 0, new Error("write failed")).adapter,
			scenario,
			"write failed",
		);
	});

	/**
	 * Make an adapter whose caches throw in close(). The cache of the adapter probe closes correctly.
	 * @param options.omitHas Make a cache without has().
	 * @param options.failSet Make set() throw for a key that is not the probe key.
	 * @param options.async Make close() return a promise that rejects.
	 */
	const failingClose = (
		options: { omitHas?: boolean; failSet?: boolean; async?: boolean } = {},
	) => {
		const counts = { created: 0, closeCalls: 0 };
		const adapter: CacheAdapter = {
			name: "broken",
			create: () => {
				const instance = counts.created++;
				const store = new Map<string, unknown>();
				const cache: CacheInstance = {
					get: (key) => store.get(key),
					set: (key, value) => {
						if (options.failSet && key !== PROBE_KEY) {
							throw new Error("write failed");
						}

						store.set(key, value);
					},
					close: () => {
						counts.closeCalls++;
						if (instance === 0) {
							return undefined;
						}

						if (options.async) {
							return Promise.reject(new Error("close failed"));
						}

						throw new Error("close failed");
					},
				};
				if (!options.omitHas) {
					cache.has = (key) => store.has(key);
				}

				return cache;
			},
		};
		return { adapter, counts };
	};

	test.each([[false], [true]])(
		"fails only the adapter whose close() throws after the measurement (async: %s)",
		async (async) => {
			const broken = failingClose({ async });
			const noSetup = { ...getScenario, setup: undefined };
			await expectFailure(broken.adapter, noSetup, "close failed");
		},
	);

	test("fails an adapter whose close() throws for a scenario that it cannot run", async () => {
		const needsHas = defineScenario({
			name: "has",
			requires: ["has"],
			run: (cache, workload, index) => cache.has?.(workload.key(index)),
		});
		await expectFailure(
			failingClose({ omitHas: true }).adapter,
			needsHas,
			"close failed",
		);
	});

	test("keeps the first error when close() also throws", async () => {
		// setup() throws, then close() throws.
		await expectFailure(
			failingClose({ failSet: true }).adapter,
			getScenario,
			"write failed",
		);

		// An operation throws in the first batch, then close() throws.
		const writeScenario = defineScenario({
			name: "set",
			run: (cache, workload, index) =>
				cache.set(workload.key(index), workload.value(index)),
		});
		await expectFailure(
			failingClose({ failSet: true }).adapter,
			writeScenario,
			"write failed",
		);
	});

	test("fails an asynchronous adapter when an operation rejects", async () => {
		let reads = 0;
		const adapter: CacheAdapter = {
			name: "broken",
			create: () => {
				const store = new Map<string, unknown>();
				return {
					get: async (key) => {
						if (++reads > 12) {
							throw new Error("rejected");
						}

						return store.get(key);
					},
					set: async (key, value) => {
						store.set(key, value);
					},
				};
			},
		};
		await expectFailure(
			adapter,
			{ ...getScenario, setup: undefined },
			"rejected",
		);
	});
});

describe("runSuite checks", () => {
	const checked = () =>
		new Suite({
			name: "Checked",
			workload: { keys: 20 },
			maxSize: 4,
			scenarios: [getScenario],
			checks: [
				{
					name: "first",
					run: async ({ create, workload }) => {
						const cache = await create();
						await cache.set(workload.key(0), 1);
						return { first: "a", shared: 1 };
					},
				},
				{
					name: "second",
					run: async ({ create }) => {
						await create({ maxSize: 2 });
						return { second: 2 };
					},
				},
			],
		});

	test("gives one row for each adapter and one column for each value", async () => {
		const adapter = recording("a");
		const messages: string[] = [];
		const result = await runSuite(checked(), [adapter.adapter, mapAdapter], {
			...fast,
			onProgress: (message) => messages.push(message),
		});

		expect(result.checks).toEqual({
			columns: ["first", "shared", "second"],
			rows: [
				{ adapter: "a", values: { first: "a", shared: 1, second: 2 } },
				{
					adapter: "Map (baseline)",
					values: { first: "a", shared: 1, second: 2 },
				},
			],
		});
		expect(messages).toContain("Checked › first › a");
		expect(messages).toContain("Checked › second › Map (baseline)");

		// create() uses the size limit of the suite by default, and the benchmark closes each cache.
		const creates = calls(adapter.ops, "create").map((op) => op.options);
		expect(creates.slice(-2)).toEqual([{ maxSize: 4 }, { maxSize: 2 }]);
		expect(calls(adapter.ops, "close")).toHaveLength(creates.length);
	});

	test("records the error of a check and keeps the values of the checks before it", async () => {
		const suite = checked();
		suite.checks.push({
			name: "third",
			run: async () => {
				throw new Error("check failed");
			},
		});
		const result = await runSuite(suite, [mapAdapter], fast);

		expect(result.checks?.rows).toEqual([
			{
				adapter: "Map (baseline)",
				values: { first: "a", shared: 1, second: 2 },
				error: "check failed",
			},
		]);
	});

	test("records an error from close() and closes the other caches of the checks", async () => {
		let created = 0;
		let closeCalls = 0;
		const adapter: CacheAdapter = {
			name: "broken",
			create: () => {
				const instance = created++;
				const store = new Map<string, unknown>();
				return {
					get: (key) => store.get(key),
					set: (key, value) => {
						store.set(key, value);
					},
					close: () => {
						closeCalls++;
						// Instance 0 is the cache of the probe. Instance 1 is the cache of the scenario.
						if (instance === 2) {
							throw new Error("close failed");
						}
					},
				};
			},
		};
		const result = await runSuite(checked(), [adapter, mapAdapter], fast);

		expect(result.checks?.rows).toEqual([
			{
				adapter: "broken",
				values: { first: "a", shared: 1, second: 2 },
				error: "close failed",
			},
			{
				adapter: "Map (baseline)",
				values: { first: "a", shared: 1, second: 2 },
			},
		]);
		expect(closeCalls).toBe(created);
	});

	test("does not run the checks for an adapter that failed the probe", async () => {
		const result = await runSuite(
			checked(),
			[
				{
					name: "broken",
					create: () => {
						throw new Error("cannot connect");
					},
				},
				mapAdapter,
			],
			fast,
		);

		expect(result.checks?.rows[0]).toEqual({
			adapter: "broken",
			values: {},
			error: "cannot connect",
		});
		expect(result.checks?.columns).toEqual(["first", "shared", "second"]);
	});
});

describe("Suite", () => {
	test("rejects two scenarios with the same name", () => {
		const suite = suiteOf(getScenario);

		expect(() => suite.add(getScenario)).toThrow(
			'The suite "Test suite" already has a scenario with the name "get".',
		);
	});

	test("uses a Workload object as it is, and has no scenarios or checks by default", () => {
		const workload = new Workload({ keys: 5 });
		const suite = new Suite({ name: "Empty", workload });

		expect(suite.workload).toBe(workload);
		expect(suite.scenarios).toEqual([]);
		expect(suite.checks).toEqual([]);
		expect(suite.parameters).toEqual({});
	});

	test("add() puts a scenario at the end and returns the suite", () => {
		const suite = suiteOf(getScenario);
		const extra = { ...getScenario, name: "extra" };

		expect(suite.add(extra)).toBe(suite);
		expect(suite.scenarios.map((scenario) => scenario.name)).toEqual([
			"get",
			"extra",
		]);
	});
});
