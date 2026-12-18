import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		slowTestThreshold: 750,
		coverage: {
			reporter: ["json", "text", "lcov"],
			exclude: [
				"src/index.ts",
				"src/bin.ts",
				"src/types.ts",
				"test/**",
				"vitest.config.ts",
				"dist",
				"node_modules",
			],
		},
	},
});
