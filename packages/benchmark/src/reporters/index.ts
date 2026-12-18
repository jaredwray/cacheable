import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { SuiteResult } from "../types.js";
import { formatConsole } from "./console.js";
import type { FormatOptions } from "./format.js";
import { formatMarkdown } from "./markdown.js";

export type ConsoleReportOptions = FormatOptions & {
	/** A function that receives the report text. Default: `console.log`. */
	write?: (text: string) => void;
};

export type FileReportOptions = {
	/** The path of the file to write. The reporter makes the parent directory. */
	file?: string;
};

export type MarkdownReportOptions = FormatOptions & FileReportOptions;

/**
 * Format suite results as JSON. The JSON has the full result data.
 * @param results One result or an array of results.
 */
export function formatJson(results: SuiteResult | SuiteResult[]): string {
	return `${JSON.stringify(results, null, 2)}\n`;
}

/**
 * Write a report to a file. The function makes the parent directory.
 * @param text The report text.
 * @param file The path of the file.
 */
export async function saveReport(text: string, file: string): Promise<void> {
	await mkdir(path.dirname(path.resolve(file)), { recursive: true });
	await writeFile(file, text, "utf8");
}

async function save(text: string, file: string | undefined): Promise<string> {
	if (file) {
		await saveReport(text, file);
	}

	return text;
}

/**
 * The reporters. Each reporter accepts one result or an array of results.
 */
export const report = {
	/**
	 * Print the results as plain text.
	 * @returns The report text.
	 */
	console(
		results: SuiteResult | SuiteResult[],
		options: ConsoleReportOptions = {},
	): string {
		const text = formatConsole(results, options);
		const write = options.write ?? ((output: string) => console.log(output));
		write(text);
		return text;
	},

	/**
	 * Format the results as Markdown and, optionally, write them to a file.
	 * @returns The report text.
	 */
	async markdown(
		results: SuiteResult | SuiteResult[],
		options: MarkdownReportOptions = {},
	): Promise<string> {
		return save(formatMarkdown(results, options), options.file);
	},

	/**
	 * Format the results as JSON and, optionally, write them to a file.
	 * @returns The report text.
	 */
	async json(
		results: SuiteResult | SuiteResult[],
		options: FileReportOptions = {},
	): Promise<string> {
		return save(formatJson(results), options.file);
	},
};

export { formatConsole } from "./console.js";
export { formatMarkdown } from "./markdown.js";
