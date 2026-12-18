import { describe, expect, test } from "vitest";
import { summarize } from "../src/statistics.js";

describe("summarize", () => {
	test("calculates the mean and the margin of error with the t-distribution", () => {
		const summary = summarize([1, 2, 3, 4]);

		expect(summary.count).toBe(4);
		expect(summary.mean).toBe(2.5);
		expect(summary.p99).toBe(4);
		// Standard error 0.6455, critical value 3.182 for 3 degrees of freedom.
		expect(summary.marginPercent).toBeCloseTo(82.16, 1);
	});

	test("uses the normal distribution for a large number of samples", () => {
		const samples = Array.from({ length: 100 }, (_, i) =>
			i % 2 === 0 ? 1 : 3,
		);
		const summary = summarize(samples);

		expect(summary.mean).toBe(2);
		// Standard error 0.1005, critical value 1.96.
		expect(summary.marginPercent).toBeCloseTo(9.85, 1);
	});

	test("gives the 99th percentile, not the maximum", () => {
		const samples = Array.from({ length: 200 }, (_, i) => 200 - i);

		expect(summarize(samples).p99).toBe(198);
	});

	test("gives a margin of 0 for one sample", () => {
		expect(summarize([5])).toEqual({
			count: 1,
			mean: 5,
			p99: 5,
			marginPercent: 0,
		});
	});
});
