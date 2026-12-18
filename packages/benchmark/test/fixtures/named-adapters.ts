import type { CacheAdapter } from "../../src/types.js";

export const adapters: CacheAdapter[] = [
	{ name: "named", create: () => new Map<string, unknown>() },
];
