// The browser package's names (packages/browser/src/names.ts; ADR-0075): with Kiso's, every sentence is the one the app said before the
// package (the strings here are copied from 30a984b1); with another host's, no sentence, partition or literal of the package says Kiso's.
// Names are set once a process, so another host's run is a child of this file.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { KISO } from "../../dist/browser/names.js";

const dist = (file) => `../../../../packages/browser/dist/${file}.js`;
const OTHER = { product: "Other", pane: "the side panel", partitions: { person: "other-person", output: "other-output-", agent: "other-agent-", site: "other-site-" } };
const LEAK = /kiso|Browser tab/i;

/** What the package says through its own code, once the names are set. */
async function sentences(names) {
	const { setNames, productName, paneName, partitionNames } = await import(dist("names"));
	setNames(names);
	const { decidePersonRequest, decideRequest } = await import(dist("policy"));
	const { HIDDEN, cleaner, withNote } = await import(dist("redact"));
	const { refusals } = await import(dist("record"));
	const { stakes } = await import(dist("stakes"));
	return {
		hidden: HIDDEN,
		own: decideRequest({ url: "http://127.0.0.1:4317/", resourceType: "mainFrame" }, { grants: new Set(), kisoPorts: new Set([4317]) }).reason,
		person: decidePersonRequest({ url: "http://localhost:4317/", resourceType: "mainFrame" }, new Set([4317])).reason,
		note: withNote([`a ${HIDDEN}`]),
		refused: refusals([{ url: "http://127.0.0.1:9/x.js", at: 0 }], cleaner())[0],
		unread: stakes({ act: "click", target: "e1" }, null, "127.0.0.1").ask,
		names: [productName(), paneName(), ...Object.values(partitionNames())],
	};
}

if (process.argv[2] === "other") {
	console.log(JSON.stringify(await sentences(OTHER)));
	process.exit(0);
}

test("with Kiso's names, each sentence is the app's own from before the package", async () => {
	const said = await sentences(KISO);
	assert.equal(said.own, "kiso's own host is refused");
	assert.equal(said.person, "kiso's own host is refused");
	assert.equal(said.note, `a ${said.hidden}\n${said.hidden} stands where Kiso took out what looked like a password, a token or a card's data. It finds what it can, not all.`);
	assert.equal(said.refused, "The page is incomplete: Kiso refused these addresses. That is Kiso's limit, not a fault of the project.");
	assert.equal(said.unread, "Kiso could not read what it would act on");
	assert.deepEqual(said.names, ["Kiso", "the Browser tab", "kiso-person", "kiso-output-", "kiso-agent-", "kiso-site-"]);
});

test("with another host's names, nothing says Kiso's: the same sentences carry its own", () => {
	const env = { ...process.env };
	delete env.NODE_TEST_CONTEXT;
	const run = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "other"], { env, encoding: "utf8" });
	assert.equal(run.status, 0, run.stderr);
	const said = JSON.parse(run.stdout);
	for (const [what, text] of Object.entries(said)) assert.equal(LEAK.test(JSON.stringify(text)), false, `${what}: ${JSON.stringify(text)}`);
	assert.equal(said.own, "other's own host is refused");
	assert.equal(said.refused, "The page is incomplete: Other refused these addresses. That is Other's limit, not a fault of the project.");
	assert.equal(said.unread, "Other could not read what it would act on");
	assert.deepEqual(said.names, ["Other", "the side panel", "other-person", "other-output-", "other-agent-", "other-site-"]);
});

test("names are set once, before anything is said, and partitions stay in memory and apart", async () => {
	const names = await import(`${dist("names")}?fresh`);
	assert.throws(() => names.productName(), /not set/);
	assert.throws(() => names.partitionNames(), /not set/);
	assert.throws(() => names.setNames({ ...KISO, partitions: { ...KISO.partitions, person: "persist:kiso-person" } }), /persist:/);
	assert.throws(() => names.setNames({ ...KISO, partitions: { ...KISO.partitions, agent: "kiso-" } }), /starts with another's/);
	assert.throws(() => names.setNames({ ...KISO, partitions: { ...KISO.partitions, site: "kiso-person" } }), /starts with another's/);
	assert.throws(() => names.setNames({ ...KISO, product: "" }), /one line/);
	assert.throws(() => names.setNames({ ...KISO, pane: "the\nBrowser tab" }), /one line/);
	assert.throws(() => names.setNames({ product: "Kiso", pane: "the Browser tab" }), /one line/, "main sets every name, partitions too");
	assert.throws(() => names.productName(), /not set/, "a refused set keeps nothing");
	names.setNames({ product: "Kiso" });
	assert.throws(() => names.paneName(), /not set/, "the agent host's product alone");
	names.setNames(KISO);
	names.setNames(KISO);
	assert.throws(() => names.setNames({ product: "Other" }), /set once/);
	assert.throws(() => names.setNames({ ...KISO, partitions: { ...KISO.partitions, site: "kiso-sites-" } }), /set once/);
	assert.equal(names.productName(), "Kiso");
});

test("no text of the package names Kiso or its pane: every one is said through the names, in a template, where it is put in", () => {
	const ts = createRequire(import.meta.url)("typescript");
	const src = fileURLToPath(new URL("../../../../packages/browser/src", import.meta.url));
	const found = [];
	for (const file of readdirSync(src).filter((f) => f.endsWith(".ts"))) {
		const code = ts.createSourceFile(file, readFileSync(join(src, file), "utf8"), ts.ScriptTarget.Latest, true);
		const visit = (node) => {
			if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isLiteralTypeNode(node)) return;
			const quoted = (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && /\$\{\w+Name\(\)/.test(node.getText());
			if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) && (LEAK.test(node.getText()) || quoted)) found.push(`${file}:${code.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText().slice(0, 80)}`);
			ts.forEachChild(node, visit);
		};
		visit(code);
	}
	assert.deepEqual(found, []);
});

test("the classes are types of the entries, not values: a host makes the tabs and pages through openBrowser alone", () => {
	const values = (entry) => [...readFileSync(fileURLToPath(new URL(dist(entry), import.meta.url)), "utf8").matchAll(/^export (?:function (\w+)|\{ ([^}]+) \})/gm)].flatMap(([, fn, list]) => fn ?? list.split(",").map((n) => n.trim())).sort();
	assert.deepEqual(values("main"), ["READ_FIELDS", "cleaner", "hear", "inTime", "isSite", "keptAddress", "openBrowser", "plain", "secretsIn", "stakes", "waitsOn"]);
	assert.deepEqual(values("host"), ["BrowserTools", "DESCRIPTION", "PARAMETERS"]);
});
