/**
 * The summary of a set of samples.
 */
export type Summary = {
	/** The number of samples. */
	count: number;
	/** The arithmetic mean. */
	mean: number;
	/** The 99th percentile. */
	p99: number;
	/** The relative margin of error of the mean, in percent, for a confidence of 95%. */
	marginPercent: number;
};

/**
 * The critical values of the Student t-distribution for a two-sided confidence of 95%.
 * The index is the degrees of freedom minus 1.
 */
const T_TABLE = [
	12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201,
	2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086, 2.08, 2.074,
	2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042,
];
const T_INFINITY = 1.96;

/**
 * Calculate the summary of a set of samples.
 * @param samples One or more samples.
 */
export function summarize(samples: number[]): Summary {
	const count = samples.length;
	let total = 0;
	for (const sample of samples) {
		total += sample;
	}

	const mean = total / count;
	const sorted = [...samples].sort((a, b) => a - b);
	const p99 = sorted[Math.ceil(count * 0.99) - 1];

	if (count < 2) {
		return { count, mean, p99, marginPercent: 0 };
	}

	let squares = 0;
	for (const sample of samples) {
		squares += (sample - mean) ** 2;
	}

	const standardError = Math.sqrt(squares / (count - 1) / count);
	const critical = T_TABLE[count - 2] ?? T_INFINITY;
	return {
		count,
		mean,
		p99,
		marginPercent: ((standardError * critical) / mean) * 100,
	};
}
