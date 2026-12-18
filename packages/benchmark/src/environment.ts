import os from "node:os";
import process from "node:process";
import packageJson from "../package.json" with { type: "json" };
import type { Environment } from "./types.js";

/**
 * Get the computer and the software that run the benchmark.
 */
export function getEnvironment(): Environment {
	const cpus = os.cpus();
	return {
		benchmark: packageJson.version,
		node: process.version,
		platform: process.platform,
		arch: process.arch,
		cpu: cpus[0]?.model.trim() ?? "unknown",
		cores: cpus.length,
	};
}
