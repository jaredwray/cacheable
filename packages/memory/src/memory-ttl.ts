import { shorthandToMilliseconds } from "@cacheable/utils";

// The parse of a time string is slow. The cache keeps the results for the strings that it gets.
const parsedTimeLimit = 100;
const parsedTimes = new Map<string, number>();

/**
 * Converts a time to milliseconds. The time is a number of milliseconds or a string such as `1h`.
 * @param {number|string} time - The time
 * @returns {number} - The time in milliseconds
 */
export function timeToMilliseconds(time: number | string): number {
	if (typeof time === "number") {
		return time;
	}

	let milliseconds = parsedTimes.get(time);
	if (milliseconds === undefined) {
		milliseconds = shorthandToMilliseconds(time) as number;
		if (parsedTimes.size >= parsedTimeLimit) {
			parsedTimes.clear();
		}

		parsedTimes.set(time, milliseconds);
	}

	return milliseconds;
}

/**
 * Tells if a default ttl is zero, negative, or `NaN`. A string that is not a time is not in this group:
 * the first write that uses it throws an error.
 * @param {unknown} ttl - The default ttl
 * @returns {boolean} - `true` if the cache must ignore the default ttl
 */
export function isInvalidDefaultTtl(ttl: number | string): boolean {
	try {
		return !(timeToMilliseconds(ttl) > 0);
	} catch {
		return false;
	}
}
