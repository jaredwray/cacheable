[<img align="center" src="https://cacheable.org/logo.svg" alt="Cacheable" />](https://github.com/jaredwray/cacheable)

> High Performance Layer 1 / Layer 2 Caching with Keyv Storage

[![codecov](https://codecov.io/gh/jaredwray/cacheable/branch/main/graph/badge.svg?token=lWZ9OBQ7GM)](https://codecov.io/gh/jaredwray/cacheable)
[![tests](https://github.com/jaredwray/cacheable/actions/workflows/tests.yml/badge.svg)](https://github.com/jaredwray/cacheable/actions/workflows/tests.yml)
[![npm](https://img.shields.io/npm/dm/@cacheable/memory.svg)](https://www.npmjs.com/package/@cacheable/memory)
[![npm](https://img.shields.io/npm/v/@cacheable/memory.svg)](https://www.npmjs.com/package/@cacheable/memory)
[![license](https://img.shields.io/github/license/jaredwray/cacheable)](https://github.com/jaredwray/cacheable/blob/main/LICENSE)

You can use `CacheableMemory` as a standalone cache or as a primary store for `cacheable`. You can also set the `useClones` property to `false` if you want to use the same reference for the values. This is useful if you are using large objects and want to save memory. The `lruSize` property is the size of the LRU cache and is set to `0` by default, which disables the LRU cache (no LRU eviction is performed and the cache size is bounded only by the underlying `Map` stores). When the `lruSize` property is set to a value greater than `0`, it limits the number of keys in the cache and evicts the least recently used entries when full.

This simple in-memory cache uses one `Map` object by default. It has `expiration` and `lru` policies, and it can use more `Map` objects to hold more keys.

By default we use lazy expiration deletion which means on `get` and `getMany` type functions we look if it is expired and then delete it. If you want to have a more aggressive expiration policy you can set the `checkInterval` property to a value greater than `0` which will check for expired keys at the interval you set.

Here are some of the main features of `CacheableMemory`:
* High performance in-memory cache with a robust API and feature set. 🚀
* Can scale past the `16,777,216 (2^24) keys` limit of a single `Map` via `storeHashSize`. Default is `1` Map object.
* LRU (Least Recently Used) cache feature to limit the number of keys in the cache via `lruSize`. Limit to `16,777,216 (2^24) keys` total.
* Expiration policy to delete expired keys with lazy deletion or aggressive deletion via `checkInterval`.
* `Wrap` feature to memoize `sync` and `async` functions with stampede protection.
* Ability to do many operations at once such as `setMany`, `getMany`, `deleteMany`, and `takeMany`.
* Supports `raw` data retrieval with `getRaw` and `getManyRaw` methods to get the full metadata of the cache entry.

# Table of Contents
* [Getting Started](#getting-started)
* [CacheableMemory - In-Memory Cache](#cacheablememory---in-memory-cache)
* [CacheableMemory Store Hashing](#cacheablememory-store-hashing)
* [CacheableMemory LRU Feature](#cacheablememory-lru-feature)
* [CacheableMemory Performance](#cacheablememory-performance)
* [CacheableMemory Statistics](#cacheablememory-statistics)
* [CacheableMemory Hooks and Events](#cacheablememory-hooks-and-events)
* [CacheableMemory Options](#cacheablememory-options)
* [CacheableMemory - API](#cacheablememory---api)
* [Keyv Storage Adapter - KeyvCacheableMemory](#keyv-storage-adapter---keyvcacheablememory)
* [Wrap / Memoization for Sync and Async Functions](#wrap--memoization-for-sync-and-async-functions)
* [Get Or Set Memoization Function](#get-or-set-memoization-function)
* [v2 to v3 Changes](#v2-to-v3-changes)
* [How to Contribute](#how-to-contribute)
* [License and Copyright](#license-and-copyright)

# Getting Started

```bash
npm install @cacheable/memory
```

# Basic Usage

```javascript
import { CacheableMemory } from '@cacheable/memory';

const cacheable = new CacheableMemory();
await cacheable.set('key', 'value', 1000);
const value = await cacheable.get('key');
```

In this example, the `lruSize` option sets a limit on the number of keys:

```javascript
import { CacheableMemory } from '@cacheable/memory';

// The cache uses one Map object by default. The lruSize option sets the maximum number of keys.
const cache = new CacheableMemory({lruSize: 80000});

cache.set('key1', 'value1');
const result = cache.get('key1');
console.log(result); // 'value1' 
```

This is a more advanced example and not needed for most use cases.

# Shorthand for Time to Live (ttl)

By default `Cacheable` and `CacheableMemory` the `ttl` is in milliseconds but you can use shorthand for the time to live. Here are the following shorthand values:

* `ms`: Milliseconds such as (1ms = 1)
* `s`: Seconds such as (1s = 1000)
* `m`: Minutes such as (1m = 60000)
* `h` or `hr`: Hours such as (1h = 3600000)
* `d`: Days such as (1d = 86400000)

Here is an example of how to use the shorthand for the `ttl`:

```javascript
import { CacheableMemory } from 'cacheable';
const cache = new CacheableMemory({ ttl: '15m' }); //sets the default ttl to 15 minutes (900000 ms)
cache.set('key', 'value', '1h'); //sets the ttl to 1 hour (3600000 ms) and overrides the default
```

## Default ttl and ttl on a write

The same value has a different result as a default `ttl` and as the `ttl` of a write:

| Input | Default `ttl` | `ttl` on a write |
| --- | --- | --- |
| Omitted | The cache has no default. | The value gets the default. With no default, the value does not expire. |
| Positive number or string such as `'1h'` | Sets the default. | The value expires after that time. |
| `0`, `'0s'`, or a negative number | The cache keeps the current default and emits `warn`. | The cache deletes the key. |
| `undefined`, `null`, or `Infinity` | Clears the default. | The value does not expire, also when the cache has a default. |
| `NaN` | The cache keeps the current default and emits `warn`. | The write throws a `TypeError`. The value does not change. |

These rules apply to `set()`, `setMany()`, `wrap()`, and `getOrSet()`, and to the `ttl` property of a `SetOptions` object:

```javascript
import { CacheableMemory } from '@cacheable/memory';
const cache = new CacheableMemory({ ttl: '1h' });
cache.set('key', 'value'); // gets the default ttl of 1 hour
cache.set('key', 'value', '5m'); // expires after 5 minutes
cache.set('key', 'value', null); // does not expire
cache.set('key', 'value', deadline - Date.now()); // deletes the key if the deadline is in the past
```

An omitted `ttl` is different from an explicit `undefined`. Do not send a variable that can be `undefined` if you want the default:

```javascript
cache.set('key', 'value', options.ttl); // does not expire if options.ttl is undefined
cache.set('key', 'value', options.ttl ?? cache.ttl); // gets the default if options.ttl is undefined
```

The limit of [`maxTtl`](#maximum-time-to-live-maxttl) applies to each value, also to a value that you set with `null`.

You can change the default `ttl` after you make the cache. The `warn` event has an object of the form `{ message, ttl }`. If the constructor gets an incorrect `ttl`, the cache emits `warn` after the constructor returns, thus you can add a listener first:

```javascript
import { CacheableMemory } from '@cacheable/memory';
const cache = new CacheableMemory({ ttl: 0 }); // no default ttl, emits warn
cache.on('warn', ({ message }) => console.warn(message));
cache.ttl = '1h'; // sets the default ttl to 1 hour (3600000 ms)
cache.ttl = -1; // keeps the default of 1 hour, emits warn
console.log(cache.ttl); // '1h'
cache.ttl = undefined; // clears the default ttl
```

## Retrieving raw cache entries

The `getRaw` and `getManyRaw` methods return the full stored metadata (`StoredDataRaw<T>`) instead of just the value:

```typescript
import { CacheableMemory } from 'cacheable';

const cache = new CacheableMemory();

// store a value
await cache.set('user:1', { name: 'Alice' }, '1h'); // 1 hour

// default: only the value
const user = await cache.get<{ name: string }>('user:1');
console.log(user); // { name: 'Alice' }

// with raw: full record including expiration
const raw = await cache.getRaw('user:1');
console.log(raw.value);   // { name: 'Alice' }
console.log(raw.expires); // e.g. 1677628495000 or null
```

## CacheableMemory Store Hashing

`CacheableMemory` uses `Map` objects to store the keys and values. By default it uses one `Map` object. This is the fastest configuration, because the cache does not calculate a hash for each key. One `Map` object holds a maximum of `16,777,216 (2^24) keys`.

To hold more keys, set the `storeHashSize` option to the number of `Map` objects. The cache then calculates a hash of each key to select the `Map` object. This calculation makes each operation slower. The [performance tables](#cacheablememory-performance) show the difference. The default hashing algorithm is `djb2`. You can change it with the `storeHashAlgorithm` option. Supported algorithms include DJB2, FNV1, MURMER, and CRC32. DJB2 is the fastest algorithm, because the cache calculates it without a call to the hash library.

NOTE: if you use the LRU cache feature, the maximum `lruSize` is `16,777,216 (2^24) keys`. The number of `Map` objects does not change this limit.

Here is an example of how to set the number of `Map` objects:

```javascript
import { CacheableMemory } from '@cacheable/memory';
const cache = new CacheableMemory({
  storeHashSize: 32, // set the number of Map objects to 32
});
cache.set('key', 'value');
const value = cache.get('key'); // value
```

Here is an example of how to use the `storeHashAlgorithm` property with supported algorithms:

```javascript
import { CacheableMemory, HashAlgorithm } from '@cacheable/memory';

// Using DJB2 (default)
const cache = new CacheableMemory({ storeHashSize: 16, storeHashAlgorithm: HashAlgorithm.DJB2 });

// Or other non-cryptographic algorithms
const cache2 = new CacheableMemory({ storeHashSize: 16, storeHashAlgorithm: HashAlgorithm.FNV1 });
const cache3 = new CacheableMemory({ storeHashSize: 16, storeHashAlgorithm: HashAlgorithm.MURMER });
const cache4 = new CacheableMemory({ storeHashSize: 16, storeHashAlgorithm: HashAlgorithm.CRC32 });

cache.set('key', 'value');
const value = cache.get('key'); // value
```

**Available algorithms:** DJB2 (default), FNV1, MURMER, CRC32. Note: Cryptographic algorithms (SHA-256, SHA-384, SHA-512) are not recommended for store hashing due to performance overhead.

If you want to provide your own hashing function you can set the `storeHashAlgorithm` property to a function that takes an object and returns a `number` that is in the range of the amount of `Map` stores you have.

```javascript
import { CacheableMemory } from 'cacheable';
/**
 * Custom hash function that takes a key and the size of the store
 * and returns a number between 0 and storeHashSize - 1.
 * @param {string} key - The key to hash.
 * @param {number} storeHashSize - The size of the store (number of Map objects).
 * @returns {number} - A number between 0 and storeHashSize - 1.
 */
const customHash = (key, storeHashSize) => {
  // custom hashing logic
  return key.length % storeHashSize; // returns a number between 0 and 31 for 32 Map objects
};
const cache = new CacheableMemory({ storeHashAlgorithm: customHash, storeHashSize: 32 });
cache.set('key', 'value');
const value = cache.get('key'); // value
```

## CacheableMemory LRU Feature

You can enable the LRU (Least Recently Used) feature in `CacheableMemory` by setting the `lruSize` property in the options. This will limit the number of keys in the cache to the size you set. When the cache reaches the limit it will remove the least recently used keys from the cache. This is useful if you want to limit the memory usage of the cache.

When you set the `lruSize`, we use a doubly linked list to track the LRU order across the underlying `Map` stores. The items in the `Map` stores are the nodes of this list. Thus an operation needs only one `Map` lookup. The `lruSize` itself is capped at `16,777,216 (2^24) keys` — values above this limit are rejected and an `error` event is emitted. Setting `lruSize` does not change `storeHashSize`; the underlying stores keep whatever `storeHashSize` you configured (default `1`).

```javascript
import { CacheableMemory } from 'cacheable';
const cache = new CacheableMemory({ lruSize: 1 }); // sets the LRU cache size to 1 key
cache.set('key1', 'value1');
cache.set('key2', 'value2');
const value1 = cache.get('key1');
console.log(value1); // undefined if the cache is full and key1 is the least recently used
const value2 = cache.get('key2');
console.log(value2); // value2 if key2 is still in the cache
console.log(cache.size()); // 1
```

NOTE: if you set the `lruSize` property to `0` after it was enabled it will disable the LRU cache feature and will not limit the number of keys in the cache. This will remove the `16,777,216 (2^24) keys` limit of a single `Map` object and will allow you to store more keys in the cache.

## CacheableMemory Performance

We measure `CacheableMemory` and other cache libraries with [`@cacheable/benchmark`](https://github.com/jaredwray/cacheable/tree/main/packages/benchmark). The benchmark makes all keys and values before it starts the timer. Thus the results show only the time of the cache calls.

To make the tables again, run this command in `packages/memory`:

```bash
pnpm benchmark --markdown
```

The command without `--markdown` prints the full report with a table for each scenario.

The tables show the operations for each second. The mark `*` shows the best result of a column. The results are from Node v22.23.5 on linux x64 with an Intel(R) Xeon(R) Processor @ 2.30GHz (4 cores), on 2026-12-19. Compare only the results in one table, because a different computer gives different numbers.

*Standard suite: 10,000 keys, string values of 100 characters*

| library                                     | set (new) | set (overwrite) | get (hit) | get (miss) |    has | delete | set (ttl) | mixed 90/10 |
| :------------------------------------------ | --------: | --------------: | --------: | ---------: | -----: | -----: | --------: | ----------: |
| @cacheable/memory 2.2.2                     |     20.3M |           25.2M |     26.4M |      32.1M |  27.3M |  25.3M |    9.98M* |       22.2M |
| @cacheable/memory (storeHashSize: 16) 2.2.2 |     11.3M |           12.1M |     13.8M |      12.1M |  13.9M |  12.7M |     7.41M |       12.1M |
| Map (baseline)                              |    23.2M* |          32.3M* |    36.2M* |     35.4M* | 36.0M* | 26.2M* |         — |      36.2M* |
| node-cache 5.1.2                            |     6.17M |           3.74M |     7.22M |      25.8M |  28.9M |  11.7M |     3.98M |       8.55M |
| bentocache 1.6.1                            |      637K |            409K |      562K |       989K |   542K |   233K |      490K |        732K |

*LRU suite: a limit of 10,000 items, 100,000 keys*

| library                                     | set (under capacity) | set (evicting) | get (hit, full) | mixed 80/20 |
| :------------------------------------------ | -------------------: | -------------: | --------------: | ----------: |
| @cacheable/memory 2.2.2                     |                13.4M |          5.07M |           18.4M |       9.28M |
| @cacheable/memory (storeHashSize: 16) 2.2.2 |                9.22M |          3.40M |           10.9M |       6.83M |
| quick-lru 7.3.0                             |               16.1M* |         9.40M* |          26.6M* |       10.7M |
| lru.min 1.1.5                               |                15.6M |          9.18M |           24.9M |      14.4M* |
| bentocache 1.6.1                            |                 727K |           491K |            480K |        696K |
| reference LRU (baseline)                    |                15.7M |          7.53M |           25.0M |       13.9M |

*LRU behavior*

| library                                     | items held | get promotes | hit rate | vs exact LRU |
| :------------------------------------------ | ---------: | -----------: | -------: | -----------: |
| @cacheable/memory 2.2.2                     |     10,000 |          yes |    71.4% |      0.0 pts |
| @cacheable/memory (storeHashSize: 16) 2.2.2 |     10,000 |          yes |    71.4% |      0.0 pts |
| quick-lru 7.3.0                             |     15,000 |  approximate |    74.1% |     +2.7 pts |
| lru.min 1.1.5                               |     10,000 |          yes |    71.4% |      0.0 pts |
| bentocache 1.6.1                            |     10,000 |          yes |    71.4% |      0.0 pts |
| reference LRU (baseline)                    |     10,000 |          yes |    71.4% |      0.0 pts |

These results show:

* The default configuration uses one `Map` object and does not calculate a hash. It has approximately 60% to 95% of the speed of a `Map` in this benchmark.
* The default configuration is faster than `node-cache` for writes, deletes, and reads that find a value.
* With `storeHashSize: 16`, `CacheableMemory` calculates a hash for each key to select the `Map` object. It then has approximately 40% to 75% of the speed of the default configuration.
* A write with a time to live reads the system clock. Thus `set (ttl)` is slower than `set (overwrite)`.
* The LRU eviction of `CacheableMemory` is exact. The cache holds `lruSize` items, and a read keeps a key in the cache.
* In the LRU suite, `CacheableMemory` has approximately 55% to 85% of the speed of `quick-lru` and `lru.min`. `CacheableMemory` does more work for each operation, because it also has a time to live, hooks, statistics, and value clones.
* `CacheableMemory` calls its hooks only when a hook handler is registered. A cache that has no hook handler does not use time for hooks.

## Maximum Time to Live (maxTtl)

You can set a `maxTtl` option to enforce an upper bound on any TTL in the cache. When `maxTtl` is set:
- Any per-entry TTL that exceeds `maxTtl` will be capped to `maxTtl`.
- Entries with no TTL (that would otherwise live indefinitely) will be capped to `maxTtl`.
- The default TTL is still respected if it is within the `maxTtl` limit.

This is useful when you want to guarantee that no cache entry lives longer than a certain duration, regardless of what TTL is passed to individual `set()` calls.

```javascript
import { CacheableMemory } from '@cacheable/memory';

// No entry can live longer than 1 hour
const cache = new CacheableMemory({ maxTtl: '1h' });

cache.set('key1', 'value1', '2h'); // capped to 1 hour
cache.set('key2', 'value2');        // also capped to 1 hour (would otherwise be indefinite)
cache.set('key3', 'value3', '30m'); // 30 minutes is within maxTtl, so it stays as-is
```

You can also set `maxTtl` after construction:

```javascript
const cache = new CacheableMemory();
cache.maxTtl = 5000; // 5 seconds max
cache.maxTtl = '10m'; // 10 minutes max
cache.maxTtl = undefined; // disable maxTtl (no upper bound)
```

## CacheableMemory Statistics

`CacheableMemory` can track runtime statistics using the shared [`Stats`](https://cacheable.org/docs/utils/) implementation from `@cacheable/utils` (the same engine used by `cacheable` and `@cacheable/node-cache`). Statistics are disabled by default. Enable them with the `stats` option or by setting `cache.stats.enabled = true` at any time:

```javascript
import { CacheableMemory } from '@cacheable/memory';

const cache = new CacheableMemory({ stats: true });

cache.set('key', 'value');
cache.get('key');     // hit
cache.get('missing'); // miss

console.log(cache.stats.hits);     // 1
console.log(cache.stats.misses);   // 1
console.log(cache.stats.gets);     // 2
console.log(cache.stats.sets);     // 1
console.log(cache.stats.count);    // 1
console.log(cache.stats.hitRate);  // 0.5
```

The `stats` property exposes the following counters:

* `hits`: The number of reads that found a (non-expired) value.
* `misses`: The number of reads that did not find a value.
* `gets`: The number of read operations. Every key read counts as one get, so `getMany(['a', 'b'])` records two gets.
* `sets`: The number of writes. Every key written counts as one set, including overwrites.
* `deletes`: The number of keys removed via `delete`/`deleteMany`/`take`, as well as keys evicted by the LRU.
* `clears`: The number of times `clear()` was called.
* `count`: The number of keys currently tracked in the cache.
* `ksize`: The estimated byte size of the keys in the cache.
* `vsize`: The estimated byte size of the values in the cache.
* `hitRate` / `missRate`: The ratio of hits / misses to total lookups.

You can get a plain-object snapshot via `cache.stats.toJSON()` and reset all counters with `cache.stats.reset()`.

The `count`, `ksize`, and `vsize` values are kept in sync as entries are added, removed, overwritten, and lazily expired, so they reflect the current contents of the cache. (Expired entries are not counted as `deletes`, since their removal is not user-initiated.) Methods that perform a read internally — such as `has()`, `take()`, and the `wrap()` / `getOrSet()` memoization helpers — flow through `get`/`set`, so they update the statistics as well.

For accurate size counters, enable statistics before populating the cache: `count`/`ksize`/`vsize` only account for entries written while statistics were enabled, and are clamped at `0` so they never go negative if you enable stats after the cache already has data. A change to `storeHashSize` or `storeHashAlgorithm` clears all entries and the LRU list. The size counters go back to `0`.

## CacheableMemory Hooks and Events

`CacheableMemory` extends [`Hookified`](https://github.com/jaredwray/hookified), so you can register handlers that run around cache operations via the `CacheableMemoryHooks` enum and the `onHook()` method:

* `BEFORE_SET`: Called before `set()`. The handler receives `{ key, value, ttl }` and can reassign any of them to change what gets stored.
* `AFTER_SET`: Called after `set()` with the (possibly modified) `{ key, value, ttl }`.
* `BEFORE_SET_MANY`: Called before `setMany()` with the array of `CacheableItem`s. Items can be mutated.
* `AFTER_SET_MANY`: Called after `setMany()` with the array of items.
* `BEFORE_GET`: Called before `get()` with the `key`.
* `AFTER_GET`: Called after `get()` with `{ key, result }` (`result` is `undefined` on a cache miss).
* `BEFORE_GET_MANY`: Called before `getMany()` with the array of `keys`.
* `AFTER_GET_MANY`: Called after `getMany()` with `{ keys, result }`.
* `BEFORE_DELETE`: Called before `delete()` with the `key`.
* `AFTER_DELETE`: Called after `delete()` with the `key`.
* `BEFORE_DELETE_MANY`: Called before `deleteMany()` with the array of `keys`.
* `AFTER_DELETE_MANY`: Called after `deleteMany()` with the array of `keys`.
* `BEFORE_CLEAR`: Called before `clear()`.
* `AFTER_CLEAR`: Called after `clear()`.

An example of how to use these hooks:

```javascript
import { CacheableMemory, CacheableMemoryHooks } from '@cacheable/memory';

const cache = new CacheableMemory();

cache.onHook(CacheableMemoryHooks.BEFORE_SET, (item) => {
  console.log(`before set: ${item.key} ${item.value}`);
});

cache.onHook(CacheableMemoryHooks.AFTER_GET, (item) => {
  console.log(`after get: ${item.key} = ${item.result}`);
});
```

A `BEFORE_SET` handler can change the `key`, `value`, or `ttl` before the entry is stored. The `ttl` accepts a number (milliseconds), a [shorthand string](#shorthand-for-time-to-live-ttl), or a `SetOptions` object (`{ ttl, expire }`). The item has no `ttl` property when the caller omitted it. If a handler sets `ttl` to `undefined`, the value does not expire. If a handler sets `ttl` to `0`, the cache deletes the key:

```javascript
cache.onHook(CacheableMemoryHooks.BEFORE_SET, (item) => {
  item.key = `user:${item.key}`;
  item.ttl = '1h';
});
```

Hooks are dispatched synchronously via `hookSync`, which **skips `async` handler functions entirely** — an `async` handler will not run at all (not merely run un-awaited), so register only synchronous handlers.

> **TypeScript:** the hook payload types are exported so you can annotate your handlers — `CacheableMemoryHookItem`, `CacheableMemoryAfterGetItem`, and `CacheableMemoryAfterGetManyItem`. For example:
> ```ts
> cache.onHook(CacheableMemoryHooks.BEFORE_SET, (item: CacheableMemoryHookItem) => {
>   item.ttl = '1h';
> });
> ```

## CacheableMemory Options

* `ttl`: The [default time to live](#default-ttl-and-ttl-on-a-write) in milliseconds or in the shorthand format. Default is `undefined`, which means that a value does not expire.
* `maxTtl`: The maximum time to live for any cache entry. When set, TTLs exceeding this value are capped. Default is `undefined` (no maximum).
* `useClones`: If the cache should use clones for the values. Default is `true`.
* `lruSize`: The size of the LRU cache. Default is `0`, which disables the LRU cache (no LRU eviction is performed). Maximum is `16,777,216 (2^24)`.
* `checkInterval`: The interval to check for expired keys in milliseconds. Default is `0` which is disabled.
* `storeHashSize`: The number of `Map` objects to use for the cache. Default is `1`.
* `storeHashAlgorithm`: The hashing algorithm to use for the cache. Default is `djb2`. Supported: DJB2, FNV1, MURMER, CRC32.
* `stats`: Whether to track runtime statistics (`hits`, `misses`, `gets`, `sets`, `deletes`, `clears`, `count`, `ksize`, `vsize`). Default is `false`.

## CacheableMemory - API

A returned `undefined` means no value. The cache treats `0`, `false`, `""`, `null`, `NaN`, and `0n` as valid values.

* `set(key, value, ttl?)`: Sets a value in the cache. A `ttl` of zero or less [deletes the key](#default-ttl-and-ttl-on-a-write).
* `setMany([{key, value, ttl?}])`: Sets multiple values in the cache from `CacheableItem`. If a key is in more than one item, the last item wins.
* `get(key)`: Gets a value from the cache.
* `getMany([keys])`: Gets multiple values from the cache.
* `getRaw(key)`: Gets a value from the cache as `CacheableStoreItem`.
* `getManyRaw([keys])`: Gets multiple values from the cache as `CacheableStoreItem`.
* `has(key)`: Checks if a value exists in the cache.
* `hasMany([keys])`: Checks if multiple values exist in the cache.
* `delete(key)`: Deletes a value from the cache.
* `deleteMany([keys])`: Deletes multiple values from the cache.
* `take(key)`: Takes a value from the cache and deletes it.
* `takeMany([keys])`: Takes multiple values from the cache and deletes them.
* `wrap(function, WrapSyncOptions)`: Wraps a `sync` function in a cache.
* `clear()`: Clears the cache.
* `onHook(hook, handler)`: Registers a handler for a `CacheableMemoryHooks` event. See [CacheableMemory Hooks and Events](#cacheablememory-hooks-and-events).
* `ttl`: The [default time to live](#default-ttl-and-ttl-on-a-write) in milliseconds or in the shorthand format. Default is `undefined`, which means that a value does not expire.
* `maxTtl`: The maximum time to live for any cache entry. When set, TTLs exceeding this value are capped. Default is `undefined` (no maximum).
* `useClones`: If the cache should use clones for the values. Default is `true`.
* `lruSize`: The size of the LRU cache. Default is `0`, which disables the LRU cache (no LRU eviction is performed). Maximum is `16,777,216 (2^24)`.
* `size`: The number of keys in the cache.
* `checkInterval`: The interval to check for expired keys in milliseconds. Default is `0` which is disabled.
* `storeHashSize`: The number of `Map` objects to use for the cache. Default is `1`.
* `storeHashAlgorithm`: The hashing algorithm to use for the cache. Default is `djb2`. Supported: DJB2, FNV1, MURMER, CRC32.
* `stats`: The statistics for this instance which includes `hits`, `misses`, `gets`, `sets`, `deletes`, `clears`, `count`, `vsize`, and `ksize`. Disabled by default; enable via the `stats` option or `cache.stats.enabled = true`.
* `keys`: Get the keys in the cache. Not able to be set.
* `items`: Get the items in the cache as `CacheableStoreItem` example `{ key, value, expires? }`.
* `store`: The hash store for the cache which is an array of `Map` objects.
* `checkExpired()`: Checks for expired keys in the cache. This is used by the `checkInterval` property.
* `startIntervalCheck()`: Starts the interval check for expired keys if `checkInterval` is above 0 ms.
* `stopIntervalCheck()`: Stops the interval check for expired keys.

# Keyv Storage Adapter - KeyvCacheableMemory

`cacheable` comes with a built-in storage adapter for Keyv called `KeyvCacheableMemory`. This takes `CacheableMemory` and creates a storage adapter for Keyv. This is useful if you want to use `CacheableMemory` as a storage adapter for Keyv. Here is an example of how to use `KeyvCacheableMemory`:

```javascript
import { Keyv } from 'keyv';
import { KeyvCacheableMemory } from 'cacheable';

const keyv = new Keyv({ store: new KeyvCacheableMemory() });
await keyv.set('foo', 'bar');
const value = await keyv.get('foo');
console.log(value); // bar 
```

# Wrap / Memoization for Sync and Async Functions

`CacheableMemory` has a feature called `wrap` that allows you to wrap a function in a cache. This is useful for memoization and caching the results of a function. You can wrap a `sync` function in a cache. Here is an example of how to use the `wrap` function:

```javascript
import { CacheableMemory } from 'cacheable';
const syncFunction = (value: number) => {
  return value * 2;
};

const cache = new CacheableMemory();
const wrappedFunction = cache.wrap(syncFunction, { ttl: '1h', key: 'syncFunction' });
console.log(wrappedFunction(2)); // 4
console.log(wrappedFunction(2)); // 4 from cache
```

In this example we are wrapping a `sync` function in a cache with a `ttl` of `1 hour`. This will cache the result of the function for `1 hour` and then expire the value. You can also set the `key` property in the `wrap()` options to set a custom key for the cache.

When an error occurs in the function it will not cache the value and will return the error. This is useful if you want to cache the results of a function but not cache the error. If you want it to cache the error you can set the `cacheError` property to `true` in the `wrap()` options. This is disabled by default.

```javascript
import { CacheableMemory } from 'cacheable';
const syncFunction = (value: number) => {
  throw new Error('error');
};

const cache = new CacheableMemory();
const wrappedFunction = cache.wrap(syncFunction, { ttl: '1h', key: 'syncFunction', cacheError: true });
console.log(wrappedFunction()); // error
console.log(wrappedFunction()); // error from cache
```

If you would like to generate your own key for the wrapped function you can set the `createKey` property in the `wrap()` options. This is useful if you want to generate a key based on the arguments of the function or any other criteria.

```javascript
  const cache = new CacheableMemory();
  const options: WrapOptions = {
    cache,
    keyPrefix: 'test',
    createKey: (function_, arguments_, options: WrapOptions) => `customKey:${options?.keyPrefix}:${arguments_[0]}`,
  };

  const wrapped = wrap((argument: string) => `Result for ${argument}`, options);

  const result1 = wrapped('arg1');
  const result2 = wrapped('arg1'); // Should hit the cache

  console.log(result1); // Result for arg1
  console.log(result2); // Result for arg1 (from cache)
```

We will pass in the `function` that is being wrapped, the `arguments` passed to the function, and the `options` used to wrap the function. You can then use these to generate a custom key for the cache.

# Get Or Set Memoization Function

`CacheableMemory` also has a `getOrSet` method that implements the cache-aside pattern in a single synchronous call. It attempts to retrieve a value from the cache, and if it is not found it calls the provided function to compute the value, stores it, and returns it. This is the synchronous counterpart to the `getOrSet` method on `cacheable` and is backed by `getOrSetSync` from [@cacheable/utils](https://cacheable.org/docs/utils/).

```javascript
import { CacheableMemory } from '@cacheable/memory';

const cache = new CacheableMemory();

const getUser = () => ({ id: 1, name: 'Alice' });

// First call computes the value and stores it
const user1 = cache.getOrSet('user:1', getUser, { ttl: '1h' });
// Second call returns the cached value without calling getUser again
const user2 = cache.getOrSet('user:1', getUser, { ttl: '1h' });

console.log(user1); // { id: 1, name: 'Alice' }
console.log(user1 === user2); // true (served from cache)
```

The third argument accepts the following options:

```typescript
export type CacheableMemoryGetOrSetOptions = {
	ttl?: number | string | null;
	cacheErrors?: boolean;
	throwErrors?: boolean | 'function' | 'store';
};
```

* `ttl`: The time to live for the stored value. If omitted it falls back to the instance default `ttl`. The [rules for a write](#default-ttl-and-ttl-on-a-write) apply. Accepts milliseconds or the [shorthand](#shorthand-for-time-to-live-ttl) format such as `1h`.
* `cacheErrors`: When `true`, errors thrown by the function are cached so the function is not retried until the entry expires. Default is `false`.
* `throwErrors`: Controls whether errors are rethrown. `false` (default) emits errors on the `error` event and returns `undefined`; `true` rethrows any error; `'function'` only rethrows errors from the provided function; `'store'` only rethrows errors from reading/writing the cache.

Because `CacheableMemory` is synchronous there is no request coalescing — synchronous code runs to completion without interleaving, so concurrent callers cannot stampede the setter the way they can with the async `getOrSet` on `cacheable`.

You can also pass a function to compute the key:

```javascript
import { CacheableMemory, GetOrSetSyncKey } from '@cacheable/memory';

const cache = new CacheableMemory();

const generateKey: GetOrSetSyncKey = (options) => `user:${options?.ttl}`;

const value = cache.getOrSet(generateKey, () => Math.random() * 100, { ttl: '1h' });
```

# v2 to v3 Changes

Version 3 uses [Keyv](https://keyv.org) version 6. These changes apply to `KeyvCacheableMemory` and `createKeyv()`:

* **Node.js**: Node.js 22.19 or later is necessary.
* **Keyv 6 storage adapter**: `KeyvCacheableMemory` follows the storage adapter contract of Keyv 6. Use it with a Keyv 6 instance. Do not use it as the store of a Keyv 5 instance. Keyv 5 gives a time to live to `set()`, and each entry with a time to live then expires immediately.
* **`set(key, value, expires)`**: The third argument is the absolute expiry time, in milliseconds since the Unix epoch. In version 2, it was a time to live in milliseconds. If you call `set()` on the adapter, change this argument. With no third argument, the adapter uses its default `ttl`, as in version 2.
* **TTL of zero or less in `keyv.set()`**: Keyv 6.2.0 gives no expiry time to the adapter for a TTL of zero or less. The adapter then uses its default `ttl`. A TTL of zero gives the same result as in version 2. In version 2, an entry with a negative TTL expired immediately. A Keyv version with [this change](https://github.com/jaredwray/keyv/pull/2368) deletes the key.
* **No expiry in `keyv.set()`**: Keyv gives no expiry time to the adapter for an omitted TTL and also for a TTL with no expiry. The adapter then uses its default `ttl`.
* **Results**: `set()` returns `true`. `setMany()` and `deleteMany()` return one boolean for each key. `setMany()` takes entries of the form `{ key, value, expires }`.
* **Events**: `KeyvCacheableMemory` now extends `Hookified`. The `on()` function adds a listener to the adapter and returns the adapter with the type `IEventEmitter`. The adapter emits the `error` event of the `CacheableMemory` instance of each namespace. In version 2, `on()` added the listener to the `CacheableMemory` instance of the current namespace only.
* **`error` listener**: Keyv 6 throws the error when it emits `error` and no listener exists. `CacheableMemory` emits `error` only for an `lruSize` that is too large. If you set `lruSize` on the store of a Keyv instance, add a listener: `keyv.on('error', handler)`.
* **`createKeyv()`**: This function returns a Keyv 6 instance with `serialization` set to `false`. In version 2, it removed the `serialize` and `deserialize` functions of the Keyv 5 instance.
* **Keys with a namespace**: Version 2 stored the key `foo` as `ns:foo` in the `CacheableMemory` instance of the namespace `ns`. Version 3 stores the key as `foo`.
* **Hooks of the store**: When Keyv gives an expiry time, the `ttl` of each item in the `BEFORE_SET`, `AFTER_SET`, `BEFORE_SET_MANY`, and `AFTER_SET_MANY` hooks of `CacheableMemory` is an object of the form `{ expire }`. In version 2, it was a number.
* **`CacheableMemory.setMany()`**: The `ttl` of an item can now be a `SetOptions` object, as in `set()`.

Version 3 also changes the default [store hashing](#cacheablememory-store-hashing) of `CacheableMemory`:

* **Default `storeHashSize`**: The default is `1`. In version 2, it was `16`. The cache now uses one `Map` object and calculates no hash for a key, thus each operation is faster. The exported `defaultStoreHashSize` constant has the same change.
* **Maximum number of keys**: One `Map` object holds a maximum of `16,777,216 (2^24) keys`. To store more keys, set `storeHashSize`, for example to `16`.
* **Sequence of `keys` and `items`**: By default, the sequence is the sequence in which you first set each key. In version 2, a hash of each key set the sequence.

Version 3 also changes the [rules for the `ttl`](#default-ttl-and-ttl-on-a-write) of `CacheableMemory`:

* **`ttl` of `0` on a write**: The cache deletes the key. In version 2, the value did not expire. To keep a value with no expiration time, use `null`.
* **Negative `ttl` on a write**: The cache deletes the key immediately. In version 2, the value expired at the next read.
* **Explicit `undefined` or `null` on a write**: The value does not expire. In version 2, it got the default `ttl`. To get the default, omit the argument or the property. This also applies to `setMany()`, `wrap()`, and `getOrSet()`.
* **`SetOptions` object with no `ttl` and no `expire`**: The value gets the default `ttl`. In version 2, it did not expire.
* **`NaN` on a write**: The write throws a `TypeError`. In version 2, the value did not expire.
* **Default `ttl` of `0`, a negative number, or `NaN`**: The cache keeps the current default and emits `warn`. In version 2, the setter cleared the default. To clear the default, use `undefined`, `null`, or `Infinity`.
* **`BEFORE_SET` hook**: The item has no `ttl` property when the caller omitted the `ttl`.
* **`wrap()` with no `ttl`**: Each write uses the default `ttl` of that time. In version 2, `wrap()` kept the default from the time of the `wrap()` call.
* **`warn` event**: `KeyvCacheableMemory` and the Keyv instance from `createKeyv()` also emit the `warn` event of the cache.

| Version 2 | Version 3 |
| --- | --- |
| `cache.set('key', 'value', 0)` | `cache.set('key', 'value', null)` |
| `cache.set('key', 'value', { ttl: 0 })` | `cache.set('key', 'value', { ttl: null })` |
| `cache.set('key', 'value', undefined)` | `cache.set('key', 'value')` |
| `cache.ttl = 0` | `cache.ttl = undefined` |

Refer to the [Keyv v5 to v6 migration guide](https://keyv.org/docs/migration/v5-to-v6/) for the changes in Keyv.

# How to Contribute

[Open an issue](https://github.com/jaredwray/cacheable/issues/new/choose) to report a bug, request a feature, or suggest a correction.
Include the package name, version, and a small example.

Only maintainers and trusted collaborators can open pull requests.
[Read why Jared changed how he accepts open source contributions](https://jaredwray.com/blog/open-source-contributions).

See the [contribution guide](https://github.com/jaredwray/cacheable/blob/main/CONTRIBUTING.md) and [Code of Conduct](https://github.com/jaredwray/cacheable/blob/main/CODE_OF_CONDUCT.md).
To report a vulnerability in private, follow the [security policy](https://github.com/jaredwray/cacheable/blob/main/SECURITY.md).

# License and Copyright
[MIT © Jared Wray](./LICENSE)
