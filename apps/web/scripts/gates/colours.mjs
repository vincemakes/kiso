// Colour gate: a colour is written in styles/tokens.css and nowhere else in the stylesheets. One written into a rule has no dark half.
// A mask's black is not a colour but "keep this", so masks are left out.
import { readdirSync, readFileSync } from "node:fs";

const folder = new URL("../../src/renderer/styles/", import.meta.url);
const COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\(|(?<=[:\s,(])(?:white|black|gray|grey|silver|red|green|blue|orange|yellow|purple)(?=[\s;,)])/i;
const files = readdirSync(folder).filter((f) => f.endsWith(".css") && f !== "tokens.css");
const problems = [];
for (const file of files) {
	const text = readFileSync(new URL(file, folder), "utf8").replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, "")).replace(/mask-image:[^;}]*/g, "");
	text.split("\n").forEach((line, i) => {
		for (const [, value] of line.matchAll(/[\w-]+:([^;{}]*)(?=[;}])/g)) if (COLOUR.test(`:${value};`)) problems.push(`${file}:${i + 1}:${value}`);
	});
}
if (files.length === 0) problems.push("no stylesheet was read");
if (problems.length > 0) {
	console.error(`[colours] FAIL: a colour belongs in styles/tokens.css, with its dark half\n${problems.join("\n")}`);
	process.exit(1);
}
console.log(`[colours] OK: ${files.length} stylesheets hold no colour of their own`);
