#!/usr/bin/env node
import process from "node:process";
import { main } from "./cli.js";

main(process.argv.slice(2)).then((code) => {
	process.exitCode = code;
});
