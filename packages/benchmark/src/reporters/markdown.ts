import type { SuiteResult } from "../types.js";
import {
	buildReport,
	type FormatOptions,
	type ReportTable,
	toArray,
} from "./format.js";

function escapeCell(cell: string): string {
	return cell.replaceAll("|", "\\|");
}

function renderTable(table: ReportTable): string[] {
	const headers = table.headers.map((header) => escapeCell(header));
	const rows = table.rows.map((row) => row.map((cell) => escapeCell(cell)));
	const widths = headers.map((header, column) =>
		Math.max(3, header.length, ...rows.map((row) => row[column].length)),
	);
	const renderRow = (cells: string[]) =>
		`| ${cells
			.map((cell, column) =>
				table.align[column] === "left"
					? cell.padEnd(widths[column])
					: cell.padStart(widths[column]),
			)
			.join(" | ")} |`;
	const separator = `| ${widths
		.map((width, column) =>
			table.align[column] === "left"
				? `:${"-".repeat(width - 1)}`
				: `${"-".repeat(width - 1)}:`,
		)
		.join(" | ")} |`;

	return [
		`### ${table.title}`,
		"",
		...(table.description ? [table.description, ""] : []),
		renderRow(headers),
		separator,
		...rows.map((row) => renderRow(row)),
	];
}

/**
 * Format suite results as Markdown, for example for a README file.
 * @param results One result or an array of results.
 * @param options The format options.
 */
export function formatMarkdown(
	results: SuiteResult | SuiteResult[],
	options: FormatOptions = {},
): string {
	const blocks: string[] = [];
	for (const result of toArray(results)) {
		const document = buildReport(result, options);
		const lines = [
			`## ${document.title}`,
			"",
			...document.details.flatMap((detail) => [detail, ""]),
		];
		for (const table of document.tables) {
			lines.push(...renderTable(table), "");
		}

		if (document.failures.length > 0) {
			lines.push("### Failures", "");
			for (const failure of document.failures) {
				lines.push(`- ${failure}`);
			}

			lines.push("");
		}

		blocks.push(lines.join("\n"));
	}

	return blocks.join("\n");
}
