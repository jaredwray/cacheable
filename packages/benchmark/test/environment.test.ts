import os from "node:os";
import { afterEach, describe, expect, test, vi } from "vitest";
import packageJson from "../package.json" with { type: "json" };
import { getEnvironment } from "../src/environment.js";

describe("getEnvironment", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	test("gives the package version, the runtime, and the processor", () => {
		vi.spyOn(os, "cpus").mockReturnValue([
			{ model: "  Test CPU  " },
			{ model: "  Test CPU  " },
		] as os.CpuInfo[]);

		expect(getEnvironment()).toEqual({
			benchmark: packageJson.version,
			node: process.version,
			platform: process.platform,
			arch: process.arch,
			cpu: "Test CPU",
			cores: 2,
		});
	});

	test("gives an unknown processor when the system gives no processor data", () => {
		vi.spyOn(os, "cpus").mockReturnValue([]);

		expect(getEnvironment()).toMatchObject({ cpu: "unknown", cores: 0 });
	});
});
