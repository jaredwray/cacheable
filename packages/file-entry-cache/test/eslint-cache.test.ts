import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "vitest";

// These tests run ESLint with its cache. ESLint loads the build in `dist`, not the source.
// Run `pnpm build` before you run these tests.

const fileNames = ["a.js", "b.js", "c.js"];
const message = "ESLint examined this file.";

describe("the cache of ESLint", () => {
	let directory: string;
	// The names of the files that ESLint examined, and did not get from its cache
	let examined: string[];

	const plugin: ESLint.Plugin = {
		meta: { name: "eslint-plugin-record", version: "1.0.0" },
		rules: {
			record: {
				create(context) {
					return {
						Program(node) {
							examined.push(path.basename(context.filename));
							context.report({ node, message });
						},
					};
				},
			},
		},
	};

	/**
	 * Run a new ESLint instance on the source files, as a new `eslint --cache` command does.
	 * @returns the names of the files that ESLint examined, and the names of the files that have the
	 * message of the rule in their result
	 */
	async function lint(cacheStrategy: "metadata" | "content") {
		examined = [];
		const eslint = new ESLint({
			cwd: directory,
			cache: true,
			cacheLocation: path.join(directory, ".eslintcache"),
			cacheStrategy,
			overrideConfigFile: true,
			overrideConfig: [
				{ plugins: { test: plugin }, rules: { "test/record": "error" } },
			],
		});
		const results = await eslint.lintFiles(["src"]);
		const reported = results
			.filter((result) => result.messages[0]?.message === message)
			.map((result) => path.basename(result.filePath));
		return { examined: examined.sort(), reported: reported.sort() };
	}

	const sourceFile = (fileName: string) =>
		path.join(directory, "src", fileName);

	/** Change the modification time of a file. The content and the size stay the same. */
	function changeModificationTime(fileName: string) {
		const later = new Date(Date.now() + 60_000);
		fs.utimesSync(sourceFile(fileName), later, later);
	}

	beforeAll(() => {
		const require = createRequire(import.meta.url);
		const eslintRequire = createRequire(require.resolve("eslint"));
		const loaded = fs.realpathSync(eslintRequire.resolve("file-entry-cache"));
		const build = fileURLToPath(new URL("../dist/index.cjs", import.meta.url));
		expect(
			loaded,
			"ESLint must load the file-entry-cache build of this workspace",
		).toBe(build);
	});

	beforeEach(() => {
		// The directory is not in the working directory of the process, as with the `cwd` option of ESLint
		directory = fs.mkdtempSync(
			path.join(fs.realpathSync(os.tmpdir()), "file-entry-cache-eslint-"),
		);
		fs.mkdirSync(path.join(directory, "src"));
		for (const fileName of fileNames) {
			fs.writeFileSync(sourceFile(fileName), "const value = 1;\n");
		}
	});

	afterEach(() => {
		fs.rmSync(directory, { recursive: true, force: true });
	});

	test("the metadata strategy examines only a file with a new modification time", async () => {
		expect(await lint("metadata")).toEqual({
			examined: fileNames,
			reported: fileNames,
		});

		// The results come from the cache file
		expect(await lint("metadata")).toEqual({
			examined: [],
			reported: fileNames,
		});

		changeModificationTime("b.js");
		expect(await lint("metadata")).toEqual({
			examined: ["b.js"],
			reported: fileNames,
		});

		// The cache file has the new modification time
		expect(await lint("metadata")).toEqual({
			examined: [],
			reported: fileNames,
		});
	});

	test("the content strategy examines only a file with new content", async () => {
		expect(await lint("content")).toEqual({
			examined: fileNames,
			reported: fileNames,
		});

		changeModificationTime("b.js");
		expect(await lint("content")).toEqual({
			examined: [],
			reported: fileNames,
		});

		fs.writeFileSync(sourceFile("b.js"), "const value = 2;\n");
		expect(await lint("content")).toEqual({
			examined: ["b.js"],
			reported: fileNames,
		});
	});
});
