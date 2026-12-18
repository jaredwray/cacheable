import type { SuiteResult } from "../types.js";
import {
	buildReport,
	type FormatOptions,
	type ReportTable,
	toArray,
} from "./format.js";

function renderTable(table: ReportTable): string[] {
	const widths = table.headers.map((header, column) =>
		Math.max(header.length, ...table.rows.map((row) => row[column].length)),
	);
	const renderRow = (cells: string[]) =>
		`  ${cells
			.map((cell, column) =>
				table.align[column] === "left"
					? cell.padEnd(widths[column])
					: cell.padStart(widths[column]),
			)
			.join("   ")}`.trimEnd();

	return [
		table.description ? `${table.title} — ${table.description}` : table.title,
		renderRow(table.headers),
		...table.rows.map((row) => renderRow(row)),
	];
}

/**
 * Format suite results as plain text for a terminal.
 * @param results One result or an array of results.
 * @param options The format options.
 */
export function formatConsole(
	results: SuiteResult | SuiteResult[],
	options: FormatOptions = {},
): string {
	const blocks: string[] = [];
	for (const result of toArray(results)) {
		const document = buildReport(result, options);
		const lines = [document.title, ...document.details];
		for (const table of document.tables) {
			lines.push("", ...renderTable(table));
		}

		if (document.failures.length > 0) {
			lines.push("", "Failures");
			for (const failure of document.failures) {
				lines.push(`  ${failure}`);
			}
		}

		blocks.push(lines.join("\n"));
	}

	return `${blocks.join("\n\n")}\n`;
}
