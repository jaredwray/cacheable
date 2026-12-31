[<img align="center" src="https://cacheable.org/symbol.svg" alt="Cacheable" />](https://github.com/jaredwray/cacheable)

# cache-manager
[![codecov](https://codecov.io/gh/jaredwray/cacheable/branch/main/graph/badge.svg?token=lWZ9OBQ7GM)](https://codecov.io/gh/jaredwray/cacheable)
[![tests](https://github.com/jaredwray/cacheable/actions/workflows/tests.yml/badge.svg)](https://github.com/jaredwray/cacheable/actions/workflows/tests.yml)
[![npm](https://img.shields.io/npm/dm/cache-manager)](https://npmjs.com/package/cache-manager)
[![npm](https://img.shields.io/npm/v/cache-manager)](https://npmjs.com/package/cache-manager)
[![license](https://img.shields.io/github/license/jaredwray/cacheable)](https://github.com/jaredwray/cacheable/blob/main/LICENSE)

# Simple and fast NodeJS caching module.
A cache module for NodeJS that allows easy wrapping of functions in cache, tiered caches, and a consistent interface.
- Made with Typescript and compatible with [ESModules](https://nodejs.org/docs/latest-v14.x/api/esm.html).
- Easy way to wrap any function in cache, supports a mechanism to refresh expiring cache keys in background.
- Tiered caches -- data gets stored in each cache and fetched from the highest priority cache(s) first.
- `nonBlocking` option that optimizes how the system handles multiple stores.
- Use with any [Keyv](https://keyv.org/) compatible storage adapter.
- 100% test coverage via [vitest](https://github.com/vitest-dev/vitest).

We moved to using [Keyv](https://keyv.org/) which are more actively maintained and have a larger community.

A special thanks to [Tim Phan](https://github.com/timphandev) who took `cache-manager` v5 and ported it to [Keyv](https://keyv.org/) which is the foundation of v6. 🎉 Another special thanks to [Doug Ayers](https://github.com/douglascayers) who wrote `promise-coalesce` which was used in v5 and now embedded in v6.

# Migration from v7 to v8

`v8` uses [Keyv](https://keyv.org) version 6. Refer to the [Keyv v5 to v6 migration guide](https://keyv.org/docs/migration/v5-to-v6/) for the changes in Keyv. These changes apply to `cache-manager`:

* **Node.js**: Node.js 22.19 or later is necessary.
* **Stores**: The `stores` option has the Keyv 6 type. Use Keyv 6 instances with Keyv 6 storage adapters, for example `@keyv/redis` 6. A Keyv 5 instance operates as in `v7`, but TypeScript does not accept it without a cast.
* **Store errors**: Keyv 6 throws the error of a store when the Keyv instance has no `error` listener. `createCache()` adds an `error` listener to each store. Thus a store failure does not reject `set()`, `mset()`, `del()`, `mdel()`, `clear()`, or `wrap()`, as in `v7`. To get the error, add a listener to the store: `keyv.on('error', handler)`. A method rejects only when the Keyv instance throws the error, for example when you set `keyv.throwOnEmitError = true`. This property replaces `throwOnErrors` of Keyv 5. The listener stays on the Keyv instance. Thus other code that uses the same instance also gets no thrown error for a store failure.
* **Serialization**: Keyv 6 has no `serialize` and `deserialize` properties. To store each value with no serialization, use `new Keyv({ serialization: false })`. With the default JSON serialization, a `Map` or a `Uint8Array` does not come back as the same type.
* **Events for a read that fails**: Keyv 6 catches the error of a store read. Thus the cache does not emit the `ttl` event with an `error` for `ttl()`. The cache does not emit the `mget` event with an `error` when `getMany()` of the store fails. The store emits `error`.
* **`disconnect()`**: When the `disconnect()` function of a store fails, `disconnect()` does not reject. The store emits `error`. In `v7`, `disconnect()` rejected.
* **Empty key**: Keyv 6 does not store an entry for the key `''`. `set('', value)` resolves, but `get('')` returns `undefined`. In `v7`, the cache stored the entry.
* **Namespace**: Keyv 6 has no default namespace. Keyv 5 used the namespace `keyv` and stored the key `foo` as `keyv:foo`. Thus `cache.stores[0].namespace` of the default store is `undefined`. A store with no namespace does not find the entries that `v7` wrote. Refer to the Keyv migration guide for the key layout of your storage adapter.
* **Default store**: `cache.stores[0].store` of the default store is a `KeyvMemoryAdapter`. In `v7`, it was a `Map`.
* **Asynchronous writes**: Keyv 6 does more asynchronous steps for a write. With `nonBlocking: true`, a read that immediately follows `mset()` or `mdel()` can complete before the write, also for a store in memory. After a background refresh in `wrap()`, the subsequent `wrap()` call can return the old value one more time.
* **`wrap()` with `raw: true`**: The return type is `KeyvValue<T> | undefined`. Keyv 6 removed the `StoredDataRaw` type. The object has the same `value` and `expires` properties.
* **`KeyvAdapter`**: This class is now a Keyv 6 storage adapter and extends `Hookified`. Use it with a Keyv 6 instance. Do not use it as the store of a Keyv 5 instance.
  * The third argument of `set()` is the absolute expiry time, in milliseconds since the Unix epoch. In `v7`, it was a time to live. The adapter gives the time that remains to the legacy store as the time to live.
  * `setMany()` and `hasMany()` are new. `deleteMany()` returns one boolean for each key.
  * The adapter adds the namespace of Keyv to each key as `namespace:key`, as Keyv 5 did. To read the entries that `v7` wrote with no explicit namespace, set `namespace: 'keyv'` on the Keyv instance.
  * The `opts` property is removed.

`v8` also changes the [rules for the `ttl`](#default-ttl-and-ttl-on-a-write):

* **`ttl` of `0` on a write**: The cache deletes the key from each store. In `v7`, the value did not expire. To keep a value with no expiry time, use `null`.
* **Negative `ttl` on a write**: The cache deletes the key. In `v7`, the entry got an expiry time in the past.
* **Explicit `undefined` or `null` on a write**: The value does not expire. In `v7`, it got the default `ttl`. To get the default, omit the argument or the property. This also applies to the value that a `ttl` function in `wrap()` returns.
* **`wrap(key, fn, undefined, refreshThreshold)`**: The value does not expire, thus the cache does not refresh it. To get the default `ttl`, use `wrap(key, fn, { refreshThreshold })`.
* **`NaN` on a write**: `set()`, `mset()`, and `wrap()` reject with a `TypeError` and do not change the stores.
* **Default `ttl` of `0`, a negative number, or `NaN`**: `createCache()` ignores the value and emits `warn`. Each write with no `ttl` then uses the default `ttl` of the store.
* **Background refresh in `wrap()`**: If the `ttl` of the new value is zero or less, the cache deletes the key from each store, also when `refreshAllStores` is `false`.
* **Copy from a lower store in `wrap()`**: The copy does not live longer than the value in the lower store. In `v7`, the copy got the full `ttl`.
* **`mset()` result**: An entry in the result has no `ttl` property when no `ttl` applies. An explicit `undefined` or `null` stays in the entry.
* **`wrap()` with `raw: true`**: For a new value with no expiry time, `expires` is `undefined`. In `v7`, it was `NaN`.

| `v7` | `v8` |
|---|---|
| `cache.set('key', 'value', 0)` | `cache.set('key', 'value', null)` |
| `cache.set('key', 'value', undefined)` | `cache.set('key', 'value')` |
| `cache.mset([{ key, value, ttl: 0 }])` | `cache.mset([{ key, value, ttl: null }])` |
| `cache.wrap('key', fn, { ttl: 0 })` | `cache.wrap('key', fn, { ttl: null })` |
| `cache.wrap('key', fn, undefined, 3000)` | `cache.wrap('key', fn, { refreshThreshold: 3000 })` |
| `createCache({ ttl: 0 })` | `createCache()` |

# Migration from v6 to v7

`v7` has only one breaking change which is changing the return type from `null` to `undefined` when there is no data to return. This is to align with the [Keyv](https://keyv.org) API and to make it more consistent with the rest of the methods. Below is an example of how to migrate from `v6` to `v7`:

```ts
import { createCache } from 'cache-manager';

const cache = createCache();
const result = await cache.get('key');
// result will be undefined if the key is not found or expired
console.log(result); // undefined
```

# Migration from v5 to v6

`v6` is a major update and has breaking changes primarily around the storage adapters. We have moved to using [Keyv](https://keyv.org/) which are more actively maintained and have a larger community. Below are the changes you need to make to migrate from `v5` to `v6`. In `v5` the `memoryStore` was used to create a memory store, in `v6` you can use any storage adapter that Keyv supports. Below is an example of how to migrate from `v5` to `v6`:

```ts
import { createCache, memoryStore } from 'cache-manager';

// Create memory cache synchronously
const memoryCache = createCache(memoryStore({
  max: 100,
  ttl: 10 * 1000 /*milliseconds*/,
}));
```

In `v6` you can use any storage adapter that Keyv supports. Below is an example of using the in memory store with `Keyv`:

```ts
import { createCache } from 'cache-manager';

const cache = createCache();
```

If you would like to do multiple stores you can do the following:

```ts
import { createCache } from 'cache-manager';
import { createKeyv } from 'cacheable';
import { createKeyv as createKeyvRedis } from '@keyv/redis';

const memoryStore = createKeyv();
const redisStore = createKeyvRedis('redis://user:pass@localhost:6379');

const cache = createCache({
  stores: [memoryStore, redisStore],
});
```

When doing in memory caching and getting errors on `symbol` or if the object is coming back wrong like on `Uint8Array`, set the `serialization` option of Keyv to `false`. Without this option, Keyv does JSON serialization.

```ts
import { createCache } from "cache-manager";
import { Keyv } from "keyv";

const keyv = new Keyv({ serialization: false });

const memoryCache = createCache({
	stores: [keyv],
});
```
The other option is to set the serialization to something that is not `JSON.stringify`. You can read more about it here: https://keyv.org/docs/keyv/#custom-serializers

If you would like a more robust in memory storage adapter you can use `CacheableMemory` from Cacheable. Below is an example of how to migrate from `v5` to `v6` using `CacheableMemory`:

```ts
import { createCache } from 'cache-manager';
import { createKeyv } from 'cacheable';

const cache = createCache({
  stores: [createKeyv({ ttl: 60000, lruSize: 5000 })],
});
```

To learn more about `CacheableMemory` please visit: http://cacheable.org/docs/cacheable/#cacheablememory---in-memory-cache

If you are still wanting to use the legacy storage adapters you can use the `KeyvAdapter` to wrap the storage adapter. Below is an example of how to migrate from `v5` to `v6` using `cache-manager-redis-yet` by going to [Using Legacy Storage Adapters](#using-legacy-storage-adapters).

If you are looking for older documentation you can find it here:
* [v5 Documentation](https://github.com/jaredwray/cacheable/blob/main/packages/cache-manager/READMEv5.md)
* [v4 Documentation](https://github.com/jaredwray/cacheable/blob/main/packages/cache-manager/READMEv4.md)


## Table of Contents
* [Installation](#installation)
* [Quick start](#quick-start)
* [Using `CacheableMemory` or `lru-cache` as storage adapter](#using-cacheablememory-or-lru-cache-as-storage-adapter)
* [Options](#options)
  * [Default ttl and ttl on a Write](#default-ttl-and-ttl-on-a-write)
* [Methods](#methods)
  * [.set](#set)
  * [.mset](#mset)
  * [.get](#get)
  * [.mget](#mget)
  * [.ttl](#ttl)
  * [.del](#del)
  * [.mdel](#mdel)
  * [.clear](#clear)
  * [.wrap](#wrap)
  * [.disconnect](#disconnect)
* [Events](#events)
  * [.set](#set)
  * [.del](#del)
  * [.clear](#clear)
  * [.warn](#warn)
  * [.refresh](#refresh)
* [Properties](#properties)
  * [.cacheId](#cacheId)
  * [.stores](#stores)
* [Doing Iteration on Stores](#doing-iteration-on-stores)
* [Update on `redis` and `ioredis` Support](#update-on-redis-and-ioredis-support)
* [Using Legacy Storage Adapters](#using-legacy-storage-adapters)
* [Contribute](#contribute)
* [License](#license)

# Installation

```sh
npm install cache-manager
```

By default, everything is stored in memory; you can optionally also install a storage adapter; choose one from any of the storage adapters supported by Keyv:

```sh
npm install @keyv/redis
npm install @keyv/memcache
npm install @keyv/mongo
npm install @keyv/sqlite
npm install @keyv/postgres
npm install @keyv/mysql
npm install @keyv/etcd
```
In addition Keyv supports other storage adapters such as `lru-cache` and `CacheableMemory` from Cacheable (more examples below). Please read [Keyv document](https://keyv.org/docs/) for more information.

# Quick start
```typescript
import { Keyv } from 'keyv';
import { createCache } from 'cache-manager';

// Memory store by default
const cache = createCache()

// Single store which is in memory
const cache = createCache({
  stores: [new Keyv()],
})
```
Here is an example of doing layer 1 and layer 2 caching with the in-memory being `CacheableMemory` from Cacheable and the second layer being `@keyv/redis`:

```ts
import { Keyv } from 'keyv';
import KeyvRedis from '@keyv/redis';
import { CacheableMemory } from 'cacheable';
import { createCache } from 'cache-manager';

// Multiple stores
const cache = createCache({
  stores: [
    //  High performance in-memory cache with LRU and TTL
    new Keyv({
      store: new CacheableMemory({ ttl: 60000, lruSize: 5000 }),
    }),

    //  Redis Store
    new Keyv({
      store: new KeyvRedis('redis://user:pass@localhost:6379'),
    }),
  ],
})
```

Once it is created, you can use the cache object to set, get, delete, and wrap functions in cache.

```ts

// With default ttl and refreshThreshold
const cache = createCache({
  ttl: 10000,
  refreshThreshold: 3000,
})

await cache.set('foo', 'bar')
// => bar

await cache.get('foo')
// => bar

await cache.del('foo')
// => true

await cache.get('foo')
// => null

await cache.wrap('key', () => 'value')
// => value
```

# Using CacheableMemory or lru-cache as storage adapter

Because we are using [Keyv](https://keyv.org/), you can use any storage adapter that Keyv supports such as `lru-cache` or `CacheableMemory` from Cacheable. Below is an example of using `CacheableMemory`:

In this example we are using `CacheableMemory` from Cacheable which is a fast in-memory cache that supports LRU and and TTL expiration.

```ts
import { createCache } from 'cache-manager';
import { Keyv } from 'keyv';
import { KeyvCacheableMemory } from 'cacheable';

const store = new KeyvCacheableMemory({ ttl: 60000, lruSize: 5000 });
const keyv = new Keyv({ store });
const cache = createCache({ stores: [keyv] });
```

Here is an example using `lru-cache`:

```ts
import { createCache } from 'cache-manager';
import { Keyv } from 'keyv';
import { LRUCache } from 'lru-cache';

const keyv = new Keyv({ store: new LRUCache({ max: 5000, ttl: 60000 }) });
const cache = createCache({ stores: [keyv] });
```

Use `lru-cache` version 11.5.4 or later. With versions 11.3.0 to 11.5.3, Keyv 6.2.0 and earlier do not save a value that has a `ttl`.

## Options
- **stores**?: Keyv[]

    List of Keyv instance. Please refer to the [Keyv document](https://keyv.org/docs/#3.-create-a-new-keyv-instance) for more information.
- **ttl**?: number | null - [Default time to live](#default-ttl-and-ttl-on-a-write) in milliseconds.

    The time to live in milliseconds. This is the maximum amount of time that an item can be in the cache before it is removed.
- **refreshThreshold**?: number | (value:T) => number - Default refreshThreshold in milliseconds. You can also provide a function that will return the refreshThreshold based on the value.

    If the remaining TTL is less than **refreshThreshold**, the system will update the value asynchronously in background.
- **refreshAllStores**?: boolean - Default false

    If set to true, the system will update the value of all stores when the refreshThreshold is met. Otherwise, it will only update from the top to the store that triggered the refresh.

- **preventStaleWrapWrites**?: boolean - Default `false`.

    Set this option to `true` to protect explicit `set(key, value)` and `del(key)` calls from older `wrap()` operations on the same cache instance.
    The original caller still receives its result. A later `wrap()` can start a new loader for that key.
    The option also protects writes from a background refresh or a copy from a lower store.
    The cache emits a successful `refresh` event only if it saves the result.

    Store writes for the same key run in order. Other keys can proceed independently.
    With `nonBlocking: true`, a caller can return before its write completes. A subsequent `wrap()` for that key waits for the preceding writes.
    Bulk operations, `clear()`, and writes from other cache instances are outside the scope of this option.

- **nonBlocking**?: boolean - Default false

    If set to true, the system will not block when multiple stores are used. Here is how it affects the type of functions:
    * `set and mset` - will not wait for all stores to finish.
    * `get and mget` - will return the first (fastest) value found.
    * `del and mdel` - will not wait for all stores to finish.
    * `clear` - will not wait for all stores to finish.
    * `wrap` - will do the same as `get` and `set` (return the first value found and not wait for all stores to finish).

    A store write that fails in the background does not reject the call. To get the error, add a listener to the store: `keyv.on('error', handler)`.

- **cacheId**?: string - Defaults to random string

    Unique identifier for the cache instance. This is primarily used to not have conflicts when using `wrap` with multiple cache instances.

## Default ttl and ttl on a Write

The same value has a different result as the default `ttl` of `createCache()` and as the `ttl` of a write:

| Input | Default `ttl` | `ttl` on a write |
|---|---|---|
| Omitted | No default | Uses the default of the cache, and then the default of each store |
| Positive number | Sets the default in milliseconds | Stores the value for that time |
| `0` or a negative number | Ignores the value and emits `warn` | Deletes the key from each store |
| `undefined`, `null`, or `Infinity` | No default | Stores the value with no expiry time |
| `NaN` | Ignores the value and emits `warn` | Rejects with a `TypeError` and does not change the stores |

These rules apply to `set()`, `mset()`, and `wrap()`, and to the value that a `ttl` function in `wrap()` returns:

```ts
const cache = createCache({ ttl: 60000 });
await cache.set('key', 'value'); // gets the default ttl of 1 minute
await cache.set('key', 'value', 5000); // expires after 5 seconds
await cache.set('key', 'value', null); // does not expire
await cache.set('key', 'value', deadline - Date.now()); // deletes the key if the deadline is in the past
```

An omitted `ttl` is different from an explicit `undefined`. Do not send a variable that can be `undefined` if you want the default:

```ts
await cache.set('key', 'value', options.ttl); // does not expire if options.ttl is undefined
await cache.wrap('key', fn, undefined, 3000); // does not expire
await cache.wrap('key', fn, { refreshThreshold: 3000 }); // gets the default ttl
```

Keyv gives no expiry time to the storage adapter for a value with no expiry time. If the storage adapter has its own default, for example `new KeyvCacheableMemory({ ttl: 60000 })`, it then uses that default. To use `null`, set the default on `createCache()` or on the Keyv instance.

# Methods
## set
`set(key, value, [ttl]): Promise<value>`

Sets a key value pair. It is possible to define a ttl (in milliseconds). An error will be throw on any failed

```ts
await cache.set('key-1', 'value 1')

// expires after 5 seconds
await cache.set('key 2', 'value 2', 5000)

// deletes the key
await cache.set('key 2', 'value 2', 0)
```
A `ttl` of zero or less [deletes the key](#default-ttl-and-ttl-on-a-write).

See unit tests in [`test/set.test.ts`](./test/set.test.ts) for more information.

## mset

`mset(keys: [ { key, value, ttl } ]): Promise<true>`

Sets multiple key value pairs. It is possible to define a ttl (in milliseconds). An error will be throw on any failed

```ts
await cache.mset([
  { key: 'key-1', value: 'value 1' },
  { key: 'key-2', value: 'value 2', ttl: 5000 },
]);
```
The [rules for the `ttl`](#default-ttl-and-ttl-on-a-write) apply to each entry. If a key is in more than one entry, the last entry wins.

## get
`get(key): Promise<value>`

Gets a saved value from the cache. Returns a null if not found or expired. If the value was found it returns the value.

```ts
await cache.set('key', 'value')

await cache.get('key')
// => value

await cache.get('foo')
// => null
```
See unit tests in [`test/get.test.ts`](./test/get.test.ts) for more information.

## mget

`mget(keys: [key]): Promise<value[]>`

Gets multiple saved values from the cache. Returns a null if not found or expired. If the value was found it returns the value.

```ts
await cache.mset([
  { key: 'key-1', value: 'value 1' },
  { key: 'key-2', value: 'value 2' },
]);

await cache.mget(['key-1', 'key-2', 'key-3'])
// => ['value 1', 'value 2', null]
```

## ttl
`ttl(key): Promise<number | null>`

Gets the expiration time of a key in milliseconds. Returns a null if not found or expired.

```ts
await cache.set('key', 'value', 1000); // expires after 1 second

await cache.ttl('key'); // => the expiration time in milliseconds

await cache.get('foo'); // => null
```
See unit tests in [`test/ttl.test.ts`](./test/ttl.test.ts) for more information.

## del
`del(key): Promise<true>`

Delete a key, an error will be throw on any failed.

```ts
await cache.set('key', 'value')

await cache.get('key')
// => value

await cache.del('key')

await cache.get('key')
// => null
```
See unit tests in [`test/del.test.ts`](./test/del.test.ts) for more information.

## mdel

`mdel(keys: [key]): Promise<true>`

Delete multiple keys, an error will be throw on any failed. Cache manager makes one bulk deletion call per store, allowing adapters with native multi-delete support (such as `@keyv/redis`) to batch the work into fewer network round trips.

```ts
await cache.mset([
  { key: 'key-1', value: 'value 1' },
  { key: 'key-2', value: 'value 2' },
]);

await cache.mdel(['key-1', 'key-2'])
```

## clear
`clear(): Promise<true>`

Flush all data, an error will be throw on any failed.

```ts
await cache.set('key-1', 'value 1')
await cache.set('key-2', 'value 2')

await cache.get('key-1')
// => value 1
await cache.get('key-2')
// => value 2

await cache.clear()

await cache.get('key-1')
// => null
await cache.get('key-2')
// => null
```
See unit tests in [`test/clear.test.ts`](./test/clear.test.ts) for more information.

## wrap
`wrap(key, fn: async () => value, [ttl], [refreshThreshold]): Promise<value>`

Alternatively, with optional parameters as options object supporting a `raw` parameter:

`wrap(key, fn: async () => value, { ttl?: number, refreshThreshold?: number, raw?: true }): Promise<value>`

The `ttl` can be a number or a function `(value: T) => number`. The [rules for the `ttl`](#default-ttl-and-ttl-on-a-write) apply to the two forms.

Wraps a function in cache. The first time the function is run, its results are stored in cache so subsequent calls retrieve from cache instead of calling the function.

If `wrap` finds the value only in a lower store, it copies the value to the upper stores. The copy gets the shorter of the `ttl` and the time that the value has left in the lower store. If you omit the `ttl`, the default applies.

If `refreshThreshold` is set and the remaining TTL is less than `refreshThreshold`, the system will update the value asynchronously. In the meantime, the system will return the old value until expiration. You can also provide a function that will return the refreshThreshold based on the value `(value:T) => number`.

If the object format for the optional parameters is used, an additional `raw` parameter can be applied, changing the function return type to raw data including expiration timestamp as `{ value: [data], expires: [timestamp] }`.

```typescript
await cache.wrap('key', () => 1, 5000, 3000)
// call function then save the result to cache
// =>  1

await cache.wrap('key', () => 2, 5000, 3000)
// return data from cache, function will not be called again
// => 1

await cache.wrap('key', () => 2, { ttl: 5000, refreshThreshold: 3000, raw: true })
// returns raw data including expiration timestamp
// => { value: 1, expires: [timestamp] }

// wait 3 seconds
await sleep(3000)

await cache.wrap('key', () => 2, 5000, 3000)
// return data from cache, call function in background and save the result to cache
// =>  1

await cache.wrap('key', () => 3, 5000, 3000)
// return data from cache, function will not be called
// =>  2

await cache.wrap('key', () => 4, 5000, () => 3000);
// return data from cache, function will not be called
// =>  4

await cache.wrap('error', () => {
  throw new Error('failed')
})
// => error
```
**NOTES:**

* The store that will be checked for refresh is the one where the key will be found first (highest priority).
* If the threshold is low and the worker function is slow, the key may expire and you may encounter a racing condition with updating values.
* If no `ttl` is set for the key, the refresh mechanism will not be triggered.

See unit tests in [`test/wrap.test.ts`](./test/wrap.test.ts) for more information.

## disconnect

`disconnect(): Promise<void>`

Will disconnect from the relevant store(s). It is highly recommended to use this when using a [Keyv](https://keyv.org/) storage adapter that requires a disconnect. For each storage adapter, the use case for when to use disconnect is different. An example is that `@keyv/redis` should be used only when you are done with the cache.

```ts
await cache.disconnect();
```

See unit tests in [`test/disconnect.test.ts`](./test/disconnect.test.ts) for more information.

# Properties

## cacheId
`cacheId(): string`

Returns cache instance id. This is primarily used to not have conflicts when using `wrap` with multiple cache instances.

## stores
`stores(): Keyv[]`

Returns the list of Keyv instances. This can be used to get the list of stores and then use the Keyv API to interact with the store directly.

```ts
const cache = createCache({cacheId: 'my-cache-id'});
cache.cacheId(); // => 'my-cache-id'
```
See unit tests in [`test/cache-id.test.ts`](./test/cache-id.test.ts) for more information.

# Events
## set
Fired when a key has been added or changed.

```ts
cache.on('set', ({ key, value, error }) => {
	// ... do something ...
})
```

## del
Fired when a key has been removed manually.

```ts
cache.on('del', ({ key, error }) => {
	// ... do something ...
})
```

## clear
Fired when the cache has been flushed.

```ts
cache.on('clear', (error) => {
  if (error) {
    // ... do something ...
  }
})
```

## warn
Fired when `createCache()` ignores a [default `ttl`](#default-ttl-and-ttl-on-a-write) of zero, a negative number, or `NaN`. The event occurs after `createCache()` returns, thus you can add a listener first.

```ts
cache.on('warn', ({ message, ttl }) => {
	// ... do something ...
})
```

## refresh
Fired when the cache has been refreshed in the background.

```ts
cache.on('refresh', ({ key, value, error }) => {
  if (error) {
    // ... do something ...
  }
})
```

See unit tests in [`test/events.test.ts`](./test/events.test.ts) for more information.

# Doing Iteration on Stores

You can use the `stores` method to get the list of stores and then use the Keyv API to interact with the store directly. Below is an example of iterating over all stores and getting all keys:

```ts
import Keyv from 'keyv';
import { createKeyv } from '@keyv/redis';
import { createCache } from 'cache-manager';

const keyv = new Keyv();
const keyvRedis = createKeyv('redis://user:pass@localhost:6379');

const cache = createCache({
  stores: [keyv, keyvRedis],
});

// add some data
await cache.set('key-1', 'value 1');
await cache.set('key-2', 'value 2');

// get the store you want to iterate over. In this example we are using the second store (redis)
const store = cache.stores[1];

if(store?.iterator) {
  for await (const [key, value] of store.iterator()) {
    console.log(key, value);
  }
}
```

WARNING: Be careful when using `iterator` as it can cause major performance issues with the amount of data being retrieved. Also, Not all storage adapters support `iterator` so you may need to check the documentation for the storage adapter you are using.

# Update on redis and ioredis Support

We will not be supporting `cache-manager-ioredis-yet` or `cache-manager-redis-yet` in the future as we have moved to using `Keyv` as the storage adapter `@keyv/redis`.

# Using Legacy Storage Adapters

There are many storage adapters built for `cache-manager` and because of that we wanted to provide a way to use them with `KeyvAdapter`. Below is an example of using `cache-manager-redis-yet`:

```ts
import { createCache, KeyvAdapter } from 'cache-manager';
import { Keyv } from 'keyv';
import { redisStore } from 'cache-manager-redis-yet';

const adapter = new KeyvAdapter( await redisStore() );
const keyv = new Keyv({ store: adapter });
const cache = createCache({ stores: [keyv]});
```

This adapter will allow you to add in any storage adapter. If there are issues it needs to follow `CacheManagerStore` interface.

# Contribute

[Open an issue](https://github.com/jaredwray/cacheable/issues/new/choose) to report a bug, request a feature, or suggest a correction.
Include the package name, version, and a small example.

Only maintainers and trusted collaborators can open pull requests.
[Read why Jared changed how he accepts open source contributions](https://jaredwray.com/blog/open-source-contributions).

See the [contribution guide](https://github.com/jaredwray/cacheable/blob/main/CONTRIBUTING.md) and [Code of Conduct](https://github.com/jaredwray/cacheable/blob/main/CODE_OF_CONDUCT.md).
To report a vulnerability in private, follow the [security policy](https://github.com/jaredwray/cacheable/blob/main/SECURITY.md).

# License

[MIT © Jared Wray ](./LICENSE)
