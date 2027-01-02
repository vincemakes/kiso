// A page as text (packages/browser/src/outline.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { brief, clickables, clickText, MAX_ENTRIES, outlineOf } from "../../../../packages/browser/dist/outline.js";
import { setNames } from "../../../../packages/browser/dist/names.js";
import { KISO } from "../../dist/browser/names.js";

// the names the app sets (main.ts, host-process.ts), before anything says a sentence
setNames(KISO);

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

const said = (...texts) => lines(...texts.map((t) => ["paragraph", "", {}, ["StaticText", t]]));
const bytes = (out) => Buffer.byteLength(out.join("\n"));

test("a long text is read whole, up to 4,000 characters; past them it says how much is shown (finding W8)", () => {
	assert.deepEqual(said("x".repeat(2_000)), [`text: ${"x".repeat(2_000)}`]);
	assert.deepEqual(said("x".repeat(4_000)), [`text: ${"x".repeat(4_000)}`]);
	assert.deepEqual(said("x".repeat(5_240)), [`text: ${"x".repeat(4_000)}… (cut: 4000 of 5240 characters shown)`]);
});

test("what goes past 300 characters shares 8 KB for each outline, in bytes; a text after that is cut at 300", () => {
	const out = said(...Array.from({ length: 12 }, (_, i) => `${i} ${"x".repeat(3_000)}`));
	assert.equal(out.length, 12);
	assert.equal(out[0], `text: 0 ${"x".repeat(3_000)}`);
	assert.match(out[11], /^text: 11 x{297}… \(cut: 300 of 3003 characters shown\)$/);
	assert.ok(bytes(out) < 12 * 360 + 8_192, String(bytes(out)));
	// three bytes a character: as much as there is room for, never half a character
	const [wide] = said("\u4e2d".repeat(4_000));
	assert.match(wide, /^text: \u4e2d+… \(cut: 3030 of 4000 characters shown\)$/);
	assert.doesNotMatch(said(`${"x".repeat(299)}\u{1f600}${"\u{1f600}".repeat(4_000)}`)[0], /\ufffd|[\ud800-\udbff](?![\udc00-\udfff])/);
});

test("a secret far into a long text is taken out, and a name stays cut at 300", () => {
	const long = `${"a".repeat(1_500)}SECRETVALUE${"b".repeat(100)}`;
	const { lines: out } = outlineOf(nodes(["RootWebArea", "", {}, ["paragraph", "", {}, ["StaticText", long]], ["link", long]]), (s) => s.replace("SECRETVALUE", "[hidden]"), () => false);
	assert.equal(out[0], `text: ${"a".repeat(1_500)}[hidden]${"b".repeat(100)}`);
	assert.equal(out[1], `link "${"a".repeat(300)}\u2026"`);
});

test("a line that is gone from the page is told in short", () => {
	assert.equal(brief("text: short"), "text: short");
	assert.equal(brief(`text: ${"x".repeat(2_000)}`).length, 301);
});

test("a look that names an entry starts its outline there, its entries get ids, and a cut outline names where to read on", () => {
	const tree = nodes(["RootWebArea", "", {}, ...Array.from({ length: 900 }, (_, i) => ["button", `b${i}`])]);
	for (const [i, n] of tree.entries()) n.backendDOMNodeId = 1000 + i;
	const first = outlineOf(tree, ...as);
	assert.deepEqual([first.lines.length, first.left, first.next, first.lines[399]], [400, 500, 1401, '[e1400] button "b399"']);
	const second = outlineOf(tree, ...as, { from: 1401 });
	assert.deepEqual([second.lines[0], second.lines.length, second.left, second.next, second.gone], ['[e1401] button "b400"', 400, 100, 1801, false]);
	assert.equal(second.targets.has(1001), false, "an entry before the start has no id in it");
	const third = outlineOf(tree, ...as, { from: 1801 });
	assert.deepEqual([third.lines.length, third.left, third.next, third.targets.has(1851)], [100, 0, undefined, true]);
	// a start that is no longer on the page: from the top, and it says so
	const gone = outlineOf(tree, ...as, { from: 7 });
	assert.deepEqual([gone.gone, gone.lines[0]], [true, '[e1001] button "b0"']);
});

test("a window that ends in text names that text as where to read on, and the 8 KB of long texts go to the lines shown", () => {
	const tree = nodes(["RootWebArea", "", {}, ...Array.from({ length: 410 }, (_, i) => ["paragraph", "", {}, ["StaticText", `${i} ${"x".repeat(i >= 400 ? 3_000 : 10)}`]])]);
	for (const [i, n] of tree.entries()) n.backendDOMNodeId = 5000 + i;
	const first = outlineOf(tree, ...as);
	assert.equal(first.left, 10);
	const rest = outlineOf(tree, ...as, { from: first.next });
	assert.match(rest.lines[0], /^text: 400 x{3000}$/, "the first line left out begins it, and the long texts before it took none of its room");
	assert.equal(rest.lines.length, 10);
});

/** the debugger's DOM snapshot of a list of [tag or #text, parent index, {pointer, listens, text}] */
function dom(list) {
	const strings = [];
	const at = (s) => (strings.includes(s) ? strings.indexOf(s) : strings.push(s) - 1);
	const nodes = { parentIndex: [], nodeType: [], nodeName: [], nodeValue: [], backendNodeId: [], isClickable: { index: [] } };
	const layout = { nodeIndex: [], styles: [] };
	for (const [i, [tag, parent, more = {}]] of list.entries()) {
		nodes.parentIndex.push(parent);
		nodes.nodeType.push(tag === "#document" ? 9 : tag === "#text" ? 3 : 1);
		nodes.nodeName.push(at(tag));
		nodes.nodeValue.push(tag === "#text" ? at(more.text) : -1);
		nodes.backendNodeId.push(100 + i);
		if (more.listens) nodes.isClickable.index.push(i);
		if (tag !== "#document") (layout.nodeIndex.push(i), layout.styles.push([at(more.pointer ? "pointer" : "auto")]));
	}
	return { strings, documents: [{ nodes, layout }] };
}

test("a card, row or box a person can click and that has no role is found: a pointer its parent lacks, or a listener of its own", () => {
	const snapshot = dom([
		["#document", -1], ["HTML", 0], ["BODY", 1, { listens: true }],
		["DIV", 2, { pointer: true }], ["#text", 3, { text: "Order 1" }], ["SPAN", 3, { pointer: true }], ["#text", 5, { text: "shipped" }],
		// holds an entry: the link reaches it
		["DIV", 2, { listens: true }], ["A", 7, { pointer: true }], ["#text", 8, { text: "Read" }],
		// its style is not its name
		["DIV", 2, { listens: true }], ["STYLE", 10], ["#text", 11, { text: ".x{color:red}" }], ["#text", 10, { text: "Toggle" }],
		// no text, nothing to name it by
		["DIV", 2, { pointer: true }],
		// inside an entry
		["BUTTON", 2, { pointer: true }], ["SPAN", 15, { listens: true }], ["#text", 16, { text: "Save" }],
	]);
	assert.deepEqual([...clickables(snapshot, new Set([108, 115]))], [[103, "Order 1 shipped"], [110, "Toggle"]]);
	// read again before an act, the same way: its drawn words, not its style
	assert.equal(clickText(snapshot, 103), "Order 1 shipped");
	assert.equal(clickText(snapshot, 110), "Toggle");
	assert.equal(clickText(snapshot, 999), "", "a node no longer there has no words");
});

test("such an element is an entry of its own, named by its text, its children still read; acted on by its own role and name", () => {
	const tree = nodes(["RootWebArea", "", {}, ["generic", "", {}, ["StaticText", "Order 1"], ["generic", "", {}, ["StaticText", "shipped"]]], ["button", "Save"]]);
	for (const [i, n] of tree.entries()) n.backendDOMNodeId = 200 + i;
	const { lines: out, targets } = outlineOf(tree, ...as, { clickable: new Map([[201, "Order 1 shipped"]]) });
	assert.deepEqual(out, ['[e201] clickable "Order 1 shipped"', "text: Order 1", "text: shipped", '[e205] button "Save"']);
	assert.deepEqual(targets.get(201), { role: "generic", name: "", text: "Order 1 shipped" }, "its text is kept: an act checks it, as a name is checked");
});
