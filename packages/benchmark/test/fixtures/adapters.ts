import type { CacheAdapter } from "../../src/types.js";

const adapters: CacheAdapter[] = [
	{ name: "first", create: () => new Map<string, unknown>() },
	{ name: "second", create: () => new Map<string, unknown>() },
];

export default adapters;
