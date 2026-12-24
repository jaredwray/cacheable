[<img align="center" src="https://cacheable.org/symbol.svg" alt="Cacheable" />](https://github.com/jaredwray/cacheable)

# @cacheable/benchmark

> A benchmark framework for any cache library

`@cacheable/benchmark` measures the speed of a cache library and compares it with other libraries. It has no runtime dependencies and it does not include a cache library. You write a small adapter for each library, and the framework does the measurement and the report.

- A standard suite for the basic operations: set, get, has, delete, expiry, and a mixed workload.
- An LRU suite for a cache with a size limit. It measures the speed and examines the eviction behavior.
- Reports for the terminal, for Markdown, and as JSON.
- A fair comparison. Each library gets the same keys, the same values, and the same conditions.

**Note:** This package is not on npm at this time. A later release adds it.

# Table of Contents

- [Get Started](#get-started)
- [Adapters](#adapters)
- [Standard Suite](#standard-suite)
- [LRU Suite](#lru-suite)
- [Reports](#reports)
- [Command Line](#command-line)
- [Run Options](#run-options)
- [Custom Scenarios and Suites](#custom-scenarios-and-suites)
- [How the Benchmark Keeps the Comparison Fair](#how-the-benchmark-keeps-the-comparison-fair)
- [How to Contribute](#how-to-contribute)
- [License and Copyright](#license-and-copyright)

# Get Started

Install the package as a development dependency of your project:

```bash
npm install --save-dev @cacheable/benchmark
```

Write an adapter for each cache library. Then run a suite and print the report:

```ts
import {
	defineAdapter,
	lruSuite,
	mapAdapter,
	report,
	runSuite,
	standardSuite,
} from "@cacheable/benchmark";
import { MyCache } from "my-cache";

const myCache = defineAdapter({
	name: "my-cache",
	package: "my-cache", // The report shows the installed version.
	create: ({ maxSize }) => {
		const cache = new MyCache({ max: maxSize });
		return {
			get: (key) => cache.get(key),
			set: (key, value) => cache.set(key, value),
			setWithTtl: (key, value, ttlMs) => cache.set(key, value, { ttl: ttlMs }),
			delete: (key) => cache.delete(key),
			has: (key) => cache.has(key),
			clear: () => cache.clear(),
		};
	},
});

const standard = await runSuite(standardSuite(), [myCache, mapAdapter]);
report.console(standard);

const lru = await runSuite(lruSuite({ maxSize: 10_000 }), [myCache]);
await report.markdown(lru, { file: "./benchmark-lru.md" });
```

# Adapters

An adapter connects the benchmark to one cache library. It has a `name` and a `create` function. The `create` function returns a new, empty cache each time.

| Property | Type | Description |
| :-- | :-- | :-- |
| `name` | `string` | The name that the reports show. Each name must be unique. |
| `package` | `string` | Optional. The npm package name. The benchmark reads the installed version from `node_modules`. |
| `version` | `string` | Optional. The version that the reports show. It has priority over `package`. |
| `async` | `boolean` | Optional. Set it only if the automatic detection is not correct. |
| `create` | `(options) => cache` | Make a new, empty cache. It can return a promise. |

The object that `create` returns has these methods:

| Method | Mandatory | Description |
| :-- | :-: | :-- |
| `get(key)` | yes | Return the value. Return `undefined` or `null` if the key is not in the cache. |
| `set(key, value)` | yes | Store a value that does not expire. |
| `setWithTtl(key, value, ttlMs)` | no | Store a value that expires after `ttlMs` milliseconds. |
| `delete(key)` | no | Delete a key. |
| `has(key)` | no | Tell if a key is in the cache. |
| `clear()` | no | Delete all keys. |
| `close()` | no | Release timers and connections. The benchmark calls it for each cache. |

These rules apply:

- If a library object has these methods with the same parameters, `create` can return that object. For example, `create: () => new Map()`.
- If the cache does not have an optional method, the benchmark skips the scenarios that need it. The report shows `—` for a skipped scenario.
- The methods can return a value or a promise. The benchmark finds this automatically. It does not use `await` for a synchronous cache.
- `create` receives `{ maxSize }`. The LRU suite sets `maxSize` to the maximum number of items. The standard suite sets it to `undefined`, and the cache must not evict items.
- Before the measurement, the benchmark makes one cache and makes sure that `get` returns the value that `set` stored.
- If the adapter throws an error, the report shows `failed` for that library and the cause. The other libraries continue.

`mapAdapter` is an adapter for the JavaScript `Map`. `referenceLruAdapter` is an adapter for a simple and exact LRU cache. Use them as a baseline.

# Standard Suite

`standardSuite(options)` measures the basic operations of a cache that has no size limit.

| Scenario | Operation |
| :-- | :-- |
| `set (new)` | Write keys that are not in the cache. |
| `set (overwrite)` | Write keys that are in the cache. |
| `get (hit)` | Read keys that are in the cache. |
| `get (miss)` | Read keys that are not in the cache. |
| `has` | Test for keys that are in the cache. |
| `delete` | Delete keys that are in the cache. |
| `set (ttl)` | Write keys with an expiry time. |
| `mixed 90/10` | Read (90%) and write (10%) keys. A small number of keys are very popular (Zipf distribution). |

| Option | Default | Description |
| :-- | :-- | :-- |
| `keys` | `10000` | The number of keys. |
| `value` | `"string"` | The values: `"string"` (100 characters), `"number"`, `"object"`, or a function `(index) => value`. |
| `seed` | `42` | The seed of the random number generator. The same seed gives the same data. |
| `ttl` | `60000` | The expiry time of the `set (ttl)` scenario, in milliseconds. |
| `writeRatio` | `0.1` | The part of the mixed scenario operations that are writes. |

# LRU Suite

`lruSuite(options)` measures a cache that has a size limit and evicts the least recently used item. The benchmark gives the same `maxSize` to each adapter. The key set is larger than the cache.

| Scenario | Operation |
| :-- | :-- |
| `set (under capacity)` | Write keys while the cache has free space. |
| `set (evicting)` | Write new keys while the cache is full. Each write evicts one item. |
| `get (hit, full)` | Read keys from a full cache. Each read changes the eviction sequence. |
| `mixed 80/20` | Read (80%) and write (20%) keys with a Zipf distribution. Reads hit and miss. Writes evict. |

The LRU suite also does behavior tests. It does not time these tests. The report shows the results in the `Behavior` table:

| Column | Description |
| :-- | :-- |
| `items held` | The number of items in the cache after the test writes 2.5 times `maxSize` keys. An exact cache holds `maxSize` items. |
| `get promotes` | `yes`: a read keeps a key in the cache, and the cache evicts the oldest key that was not read. `approximate`: a read keeps the key, but the cache evicts other keys late. `no`: the cache evicts a key that was read. `no eviction`: the cache evicts nothing. |
| `hit rate` | The part of the reads that find a value. The test reads popular keys and writes each key that it does not find. |
| `vs exact LRU` | The difference between the hit rate and the hit rate of an exact LRU cache of the same size, in percentage points. |

| Option | Default | Description |
| :-- | :-- | :-- |
| `maxSize` | `10000` | The maximum number of items of each cache. |
| `keyspaceFactor` | `10` | The number of keys for each item that the cache can hold. The minimum is 3. |
| `value` | `"string"` | The values. See the standard suite. |
| `seed` | `42` | The seed of the random number generator. |
| `zipfSkew` | `0.99` | The skew of the Zipf distribution. A larger value makes fewer keys popular. |
| `writeRatio` | `0.2` | The part of the mixed scenario operations that are writes. |
| `traceLength` | `20 × maxSize` | The number of operations of the hit rate test. |

# Reports

`runSuite` returns a result object. Each reporter accepts one result or an array of results.

```ts
report.console(result); // Print plain text.
await report.markdown(result, { file: "./results.md" }); // Return Markdown and write a file.
await report.json(result, { file: "./results.json" }); // Return JSON and write a file.
```

`formatConsole`, `formatMarkdown`, and `formatJson` return the text and do not print or write it.

The console and Markdown reports accept the option `summary: true`. The report then shows only the summary table and the behavior table. Use it for a short report, for example in a README file:

```ts
await report.markdown([standard, lru], { summary: true, file: "./results.md" });
```

This is a part of a console report:

```
Standard suite · @cacheable/benchmark 1.0.0
The speed of the basic operations of a cache.
Node v22.23.5 · linux x64 · Intel(R) Xeon(R) Processor @ 2.10GHz (4 cores) · 2026-12-18
Parameters: keys 10,000 · value string (100 characters) · seed 42 · batchSize 1,000 · time 500 ms

get (hit) — Read keys that are in the cache.
  library                    ops/sec    avg/op       p99   margin   vs best
  Map (baseline)               27.8M   36.0 ns   71.7 ns    ±1.0%     1.00x
  reference LRU (baseline)     18.4M   54.5 ns    139 ns    ±1.3%     0.66x

Summary — Operations for each second. The mark * shows the best result of a column.
  library                    set (new)   set (overwrite)   get (hit)   get (miss)      has   delete   set (ttl)   mixed 90/10
  Map (baseline)                18.6M*            26.4M*      27.8M*       30.4M*   28.6M*   22.8M*           —        28.6M*
  reference LRU (baseline)       9.22M             16.5M       18.4M        28.4M    28.1M    15.6M           —         18.5M
```

The LRU suite adds the behavior table:

```
Behavior — The results of the tests that the benchmark does not time.
  library                    items held   get promotes   hit rate   vs exact LRU
  reference LRU (baseline)       10,000            yes      71.4%        0.0 pts
  Map (baseline)                 25,000    no eviction      80.4%       +9.0 pts
```

The Markdown report has the same tables:

```md
### get (hit)

Read keys that are in the cache.

| library                  | ops/sec |  avg/op |     p99 | margin | vs best |
| :----------------------- | ------: | ------: | ------: | -----: | ------: |
| Map (baseline)           |   27.8M | 36.0 ns | 71.7 ns |  ±1.0% |   1.00x |
| reference LRU (baseline) |   18.4M | 54.5 ns |  139 ns |  ±1.3% |   0.66x |
```

| Column | Description |
| :-- | :-- |
| `ops/sec` | The number of operations for each second. |
| `avg/op` | The mean time of one operation. |
| `p99` | The 99th percentile of the samples. One sample is the mean time of one batch of operations. |
| `margin` | The relative margin of error of the mean time, for a confidence of 95%. |
| `vs best` | The speed in relation to the fastest library of the scenario. |

# Command Line

The package has the command `cacheable-benchmark`. Write a module that exports an array of adapters as the default export or as `adapters`:

```ts
// benchmark/adapters.ts
import { defineAdapter, mapAdapter } from "@cacheable/benchmark";
import { MyCache } from "my-cache";

export default [
	defineAdapter({ name: "my-cache", package: "my-cache", create: () => new MyCache() }),
	mapAdapter,
];
```

Then run a suite:

```bash
npx cacheable-benchmark standard --adapters ./benchmark/adapters.ts
```

```bash
npx cacheable-benchmark lru --adapters ./benchmark/adapters.ts --format markdown --out ./benchmark/lru.md
```

The first argument is `standard`, `lru`, or `all`. The default is `all`.

| Option | Description |
| :-- | :-- |
| `--adapters <file>` | The module that exports the adapters. This option is mandatory. |
| `--only <names>` | Run only these adapters. Separate the names with commas. |
| `--format <format>` | The report format: `console` (default), `markdown`, or `json`. |
| `--out <file>` | Write the report to this file. |
| `--summary` | Show only the summary table and the behavior table. |
| `--time <ms>` | The measurement time for each scenario and library. |
| `--keys <count>` | The number of keys of the standard suite. |
| `--max-size <count>` | The maximum number of items of the LRU suite. |
| `--seed <number>` | The seed of the random number generator. |
| `--quiet` | Do not print progress messages. |
| `--help` | Print the usage. |

The command returns the exit code 1 if a library failed. A TypeScript adapter module needs a Node.js version that runs TypeScript files, or a loader such as `tsx`.

# Run Options

`runSuite(suite, adapters, options)` accepts these options:

| Option | Default | Description |
| :-- | :-- | :-- |
| `time` | `500` | The measurement time for each scenario and library, in milliseconds. |
| `warmupTime` | `100` | The warmup time for each scenario and library, in milliseconds. |
| `batchSize` | `1000` | The number of operations in one sample. |
| `minSamples` | `16` | The minimum number of samples. |
| `rounds` | `5` | The number of measurement rounds. Each round takes samples from each library. |
| `only` | all | Run only the adapters that have these names. |
| `scenarios` | all | Run only the scenarios that have these names. |
| `cwd` | `process.cwd()` | The directory from which the benchmark finds the installed package versions. |
| `onProgress` | none | A function that receives a message when a scenario or a check starts. |

# Custom Scenarios and Suites

Add a scenario to a suite with `add`:

```ts
const suite = standardSuite({ keys: 50_000, value: "object" });

suite.add({
	name: "get after clear",
	requires: ["clear"],
	setup: async (cache, workload) => {
		await workload.fill(cache);
		await cache.clear?.();
	},
	run: (cache, workload, index) => cache.get(workload.randomKey(index)),
});
```

A scenario has these properties:

| Property | Description |
| :-- | :-- |
| `name` | The name that the reports show. |
| `description` | Optional. A short description. |
| `requires` | Optional. The optional cache methods that the scenario needs: `setWithTtl`, `delete`, `has`, `clear`. |
| `setup(cache, workload)` | Optional. Prepare the cache one time. The benchmark does not time this function. |
| `emptyBeforeBatch` | Optional. Set to `true` to start each batch with an empty cache. |
| `beforeBatch(cache, workload, batch)` | Optional. Prepare the cache before each batch. The benchmark does not time this function. |
| `run(cache, workload, index)` | Do one operation and return the result of the cache call. Do not use `async` or `await` in this function. |

The workload gives the data. All methods accept the index of the operation:

| Method | Description |
| :-- | :-- |
| `key(index)` | A key in insert sequence. |
| `randomKey(index)` | A key from a uniform random sequence. |
| `zipfKey(index)` | A key from a Zipf sequence. A small number of keys are very popular. |
| `missKey(index)` | A key that the scenarios never store. |
| `value(index)` | A value. |
| `chance(index)` | A random number from 0 to 1. Use it to select the operation of a mixed scenario. |
| `fill(cache, count)` | Store the first `count` keys. The default is all keys. |

Make a new suite with the `Suite` class:

```ts
import { Suite } from "@cacheable/benchmark";

const suite = new Suite({
	name: "Session suite",
	workload: { keys: 1000, value: "object" },
	scenarios: [
		{
			name: "read after write",
			beforeBatch: async (cache, workload, batch) => {
				for (let index = batch.start; index < batch.start + batch.size; index++) {
					await cache.set(workload.key(index), workload.value(index));
				}
			},
			run: (cache, workload, index) => cache.get(workload.key(index)),
		},
	],
});
```

A suite can also have `maxSize` and `checks`. A check is a behavior test that returns one value for each report column.

# How the Benchmark Keeps the Comparison Fair

A benchmark of a fast operation is easy to get wrong. The framework does these things:

- **Data before the measurement.** The framework makes all keys and values before it starts the timer. The timer measures only the cache calls.
- **The same data for each library.** A random number generator with a seed makes the data. Each library gets the same keys, values, and sequences.
- **Batches.** One sample is a batch of 1000 operations. Thus the timer can measure an operation that takes a few nanoseconds.
- **No cost for a synchronous cache.** The framework uses `await` only for a cache that returns promises.
- **A separate call path for each library.** A JavaScript engine optimizes a call for the objects that it saw before. Without protection, the first library of a list gets a faster result than the last library. The framework compiles separate call functions for each cache, and it runs one batch for each library before the measurement.
- **Rounds.** The framework measures in rounds, and each round takes samples from each library. Thus a change of the computer load has an effect on all libraries.
- **A check of each adapter.** Before the measurement, the framework makes sure that `get` returns the value that `set` stored.

For the best results:

- Compare only the results of one run. The results of two runs on different computers are not comparable.
- Stop other programs that use the processor.
- Run Node.js with `--expose-gc`. The framework then starts the garbage collector before each scenario.
- Increase `time` if the `margin` column shows large values.

# How to Contribute

[Open an issue](https://github.com/jaredwray/cacheable/issues/new/choose) to report a bug, request a feature, or suggest a correction.
Include the package name, version, and a small example.

Only maintainers and trusted collaborators can open pull requests.
[Read why Jared changed how he accepts open source contributions](https://jaredwray.com/blog/open-source-contributions).

See the [contribution guide](https://github.com/jaredwray/cacheable/blob/main/CONTRIBUTING.md) and [Code of Conduct](https://github.com/jaredwray/cacheable/blob/main/CODE_OF_CONDUCT.md).
To report a vulnerability in private, follow the [security policy](https://github.com/jaredwray/cacheable/blob/main/SECURITY.md).

# License and Copyright
[MIT © Jared Wray](./LICENSE)
