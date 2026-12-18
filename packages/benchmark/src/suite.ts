import type { Check, Scenario } from "./types.js";
import { Workload, type WorkloadOptions } from "./workload.js";

export type SuiteOptions = {
	/** The name that the reports show. */
	name: string;
	/** A short description of the suite. */
	description?: string;
	/** The workload, or the options from which the suite makes the workload. */
	workload?: Workload | WorkloadOptions;
	/**
	 * The maximum number of items that each cache can hold.
	 * Omit this property for a cache that must not evict items.
	 */
	maxSize?: number;
	/** The scenarios, in report sequence. */
	scenarios?: Scenario[];
	/** The behavior tests that the benchmark does not time. */
	checks?: Check[];
	/** More parameters for the report header. */
	parameters?: Record<string, string | number>;
};

/**
 * Define a scenario with full type checks. The function returns the same object.
 * @param scenario The scenario.
 */
export function defineScenario(scenario: Scenario): Scenario {
	return scenario;
}

/**
 * A set of scenarios and checks that use the same workload.
 */
export class Suite {
	public readonly name: string;
	public readonly description?: string;
	public readonly workload: Workload;
	public readonly maxSize?: number;
	public readonly scenarios: Scenario[] = [];
	public readonly checks: Check[];
	public readonly parameters: Record<string, string | number>;

	constructor(options: SuiteOptions) {
		this.name = options.name;
		this.description = options.description;
		this.workload =
			options.workload instanceof Workload
				? options.workload
				: new Workload(options.workload);
		this.maxSize = options.maxSize;
		this.checks = [...(options.checks ?? [])];
		this.parameters = { ...options.parameters };
		for (const scenario of options.scenarios ?? []) {
			this.add(scenario);
		}
	}

	/**
	 * Add a scenario to the end of the suite.
	 * @param scenario The scenario to add.
	 * @returns The suite.
	 * @throws When the suite already has a scenario with the same name.
	 */
	public add(scenario: Scenario): this {
		if (this.scenarios.some((existing) => existing.name === scenario.name)) {
			throw new Error(
				`The suite "${this.name}" already has a scenario with the name "${scenario.name}".`,
			);
		}

		this.scenarios.push(scenario);
		return this;
	}
}
