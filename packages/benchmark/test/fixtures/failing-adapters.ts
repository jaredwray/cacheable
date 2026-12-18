import type { CacheAdapter } from "../../src/types.js";

const adapters: CacheAdapter[] = [
	{
		name: "broken",
		create: () => {
			throw new Error("cannot connect");
		},
	},
];

export default adapters;
