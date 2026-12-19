import { detectKeyv } from "keyv";

/**
 * Checks if a value is a Keyv 6 instance. The check does not use `instanceof`. Thus a Keyv
 * instance from a different copy of the `keyv` module also gives `true`. A Keyv 5 instance
 * gives `false`.
 * @param keyv - The value to check.
 * @returns {boolean} `true` if the value has the methods and properties of a Keyv 6 instance.
 */
// biome-ignore lint/suspicious/noExplicitAny: type format
export function isKeyvInstance(keyv: any): boolean {
	return detectKeyv(keyv).compatible;
}
