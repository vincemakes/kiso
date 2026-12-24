// A page as text (src/browser/outline.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_ENTRIES, outlineOf } from "../../dist/browser/outline.js";

/** nothing taken out */
const as = [(s) => s, () => false];
let next = 0;
/** a tree written as [role, name, {properties, value, ignored}, ...children] to the debugger's flat list */
function nodes(tree, parentId) {
	const [role, name, more = {}, ...children] = tree;
	const nodeId = String(++next);
	const below = children.map((c) => nodes(c, nodeId));
	const properties = Object.entries(more.properties ?? {}).map(([key, value]) => ({ name: key, value: { value } }));
	return [{ nodeId, parentId, ignored: more.ignored, role: { value: role }, name: { value: name }, ...(more.value !== undefined ? { value: { value: more.value } } : {}), properties, childIds: below.map((b) => b[0].nodeId) }, ...below.flat()];
}
const lines = (...children) => outlineOf(nodes(["RootWebArea", "t", { properties: { focusable: true } }, ...children]), ...as).lines;

test("headings, links, buttons and fields, each once, with their states", () => {
	assert.deepEqual(
		lines(
			["heading", "Title", { properties: { level: 1 } }, ["StaticText", "Title"]],
			["paragraph", "", {}, ["StaticText", "Read "], ["link", "the guide", {}, ["StaticText", "the guide"]], ["StaticText", "."]],
			["button", "Save", { properties: { disabled: true } }],
			["checkbox", "Agree", { properties: { checked: "false" } }],
			["textbox", "Name", { value: "Ada", properties: { required: true } }, ["StaticText", "Ada"]],
			["button", ""],
		),
		['heading 1 "Title"', "text: Read", 'link "the guide"', "text: .", 'button "Save" (disabled)', 'checkbox "Agree" (off)', 'textbox "Name" = "Ada" (required)', "button (no name)"],
	);
});

test("the pieces of one line are joined, two blocks are not", () => {
	assert.deepEqual(lines(["paragraph", "", {}, ["StaticText", "a"], ["strong", "", {}, ["StaticText", "b"]]], ["paragraph", "", {}, ["StaticText", "c"]]), ["text: a b", "text: c"]);
});

test("a long page is cut, and says by how much; long words are cut", () => {
	const { lines: kept, left } = outlineOf(nodes(["RootWebArea", "", {}, ...Array.from({ length: MAX_ENTRIES + 7 }, (_, i) => ["button", `b${i}`])]), ...as);
	assert.equal(kept.length, MAX_ENTRIES);
	assert.equal(left, 7);
	assert.ok(lines(["button", "x".repeat(5_000)])[0].length < 400);
});

test("a tree as deep as a page can be, or with a loop, ends", () => {
	const deep = Array.from({ length: 50_000 }, (_, i) => ({ nodeId: String(i), ...(i > 0 ? { parentId: String(i - 1) } : {}), role: { value: "generic" }, childIds: [String(i + 1)] }));
	assert.deepEqual(outlineOf(deep, ...as).lines, []);
	assert.deepEqual(outlineOf([{ nodeId: "a", childIds: ["b"] }, { nodeId: "b", parentId: "a", childIds: ["a"] }], ...as).lines, []);
});

test("secrets are taken out before a long text is cut, and a secret field's value whatever it is", () => {
	const long = `${"a".repeat(290)}SECRETVALUE`;
	const tree = nodes(["RootWebArea", "", {}, ["paragraph", "", {}, ["StaticText", long]], ["button", long], ["textbox", "Name", { value: long }], ["textbox", "Digit", { value: "7" }], ["button", "7"]]);
	const { lines: out } = outlineOf(tree, (s) => s.replace("SECRETVALUE", "[hidden]"), (name) => name === "Digit");
	assert.doesNotMatch(out.join("\n"), /SEC/);
	assert.deepEqual(out.slice(3), ['textbox "Digit" = [hidden]', 'button "7"']);
});

test("what can be acted on has an id, the debugger's node; what is only read has none", () => {
	const tree = nodes(["RootWebArea", "t", {}, ["heading", "Form", { properties: { level: 1 } }], ["textbox", "Email", {}], ["button", "Send", {}], ["image", "Logo", {}], ["paragraph", "", {}, ["StaticText", "Hi"]]]);
	for (const [i, n] of tree.entries()) n.backendDOMNodeId = 100 + i;
	const { lines, targets } = outlineOf(tree, ...as);
	assert.deepEqual(lines, ['heading 1 "Form"', '[e102] textbox "Email"', '[e103] button "Send"', 'image "Logo"', "text: Hi"]);
	assert.deepEqual([...targets], [[102, { role: "textbox", name: "Email" }], [103, { role: "button", name: "Send" }]]);
});

test("what is in a frame is read and gets no id: Kiso acts in the page's own document only", () => {
	const tree = nodes(["RootWebArea", "t", {}, ["button", "Out", {}], ["Iframe", "Pay", {}, ["RootWebArea", "card", {}, ["textbox", "Card number", {}], ["button", "Pay now", {}]]]]);
	for (const [i, n] of tree.entries()) n.backendDOMNodeId = 100 + i;
	const { lines, targets } = outlineOf(tree, ...as);
	assert.ok(lines.includes('[e101] button "Out"'), lines.join("\n"));
	assert.ok(lines.some((l) => /^textbox "Card number"/.test(l)) && lines.some((l) => /^button "Pay now"/.test(l)), lines.join("\n"));
	assert.deepEqual([...targets.keys()], [101]);
});
