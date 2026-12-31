// Signs gate: no sign on the page that iOS may draw as an emoji. A character with the Unicode Emoji property (beyond ASCII) is shipped
// only with its text form, U+FE0E, after it; one written as an emoji on purpose, U+FE0F, is refused too. Comments are not shipped.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const root = new URL("../../src/renderer/", import.meta.url).pathname;
const SIGN = /(?![\u0000-\u007F])\p{Emoji}(?!\uFE0E|\\uFE0E)/gu; // the text form, or its escape in the source
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
const files = walk(root).filter((f) => /\.(tsx?|css|html)$/.test(f));
const problems = [];
for (const file of files) {
	const text = readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, "")).replace(/(^|[\s;,{}()])\/\/.*$/gm, "$1");
	text.split("\n").forEach((line, i) => {
		for (const [c] of line.matchAll(SIGN)) problems.push(`${relative(root, file)}:${i + 1}: U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")} ${line.trim().slice(0, 80)}`);
	});
}
if (files.length === 0) problems.push("no file of the page was read");
if (problems.length > 0) {
	console.error(`[signs] FAIL: iOS may draw these as emoji; add U+FE0E after the sign, or use an icon\n${problems.join("\n")}`);
	process.exit(1);
}
console.log(`[signs] OK: ${files.length} files of the page ship no sign iOS may draw as an emoji`);
