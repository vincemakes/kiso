// The model's actions in its page (src/browser/acts.ts), each checked against its snapshot before anything is sent: plan-desktop-browser-
// 2026-12-20, section 6. The page and its debugger are stood in for; what Chromium does with the input is scripts/proofs/browser-acts.mjs's.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const electron = "data:text/javascript,export const BaseWindow = 0, session = 0, shell = 0, WebContentsView = 0;";
registerHooks({ resolve: (name, context, next) => (name === "electron" ? { url: electron, shortCircuit: true } : next(name, context)) });
const { act, keyOf, kinds, remember } = await import("../../dist/browser/acts.js");
const { Lease } = await import("../../dist/browser/lease.js");

/** a page of three entries: a field, a button and a password field */
function page() {
	const state = {
		loader: "L1",
		url: "http://127.0.0.1:5000/",
		title: "Form",
		nodes: new Map([
			[4, { role: "button", name: "Send", tag: "BUTTON", type: "submit" }],
			[5, { role: "textbox", name: "Email", tag: "INPUT", type: "email" }],
			[6, { role: "textbox", name: "Password", tag: "INPUT", type: "password" }],
			[7, { role: "link", name: "Help", tag: "A" }],
		]),
		where: (id) => ({ x: 10 * id, y: 20, shown: true, off: false, on: true, field: id === 5 || id === 6, filled: id === 6 ? "password  pw pw" : id === 5 ? "email  email email" : "" }),
		input: [],
		canBack: false,
		back: 0,
	};
	const node = (id) => state.nodes.get(id) ?? (() => { throw new Error("No node with given id found"); })();
	const commands = {
		"Page.getFrameTree": () => ({ frameTree: { frame: { id: "F", loaderId: state.loader } } }),
		"DOM.describeNode": ({ backendNodeId }) => { const n = node(backendNodeId); return { node: { nodeName: n.tag, attributes: n.type === undefined ? [] : ["type", n.type] } }; },
		"Accessibility.getPartialAXTree": ({ backendNodeId }) => { const n = node(backendNodeId); return { nodes: [{ role: { value: n.role }, name: { value: n.name } }] }; },
		"DOM.scrollIntoViewIfNeeded": () => ({}),
		"Page.createIsolatedWorld": () => ({ executionContextId: 1 }),
		"DOM.resolveNode": ({ backendNodeId }) => (node(backendNodeId), { object: { objectId: `o${backendNodeId}` } }),
		"Runtime.callFunctionOn": ({ objectId, functionDeclaration }) => ({ result: { value: functionDeclaration.includes("getBoundingClientRect") ? state.where(Number(objectId.slice(1))) : undefined } }),
		"Runtime.evaluate": () => ({ result: { value: 0 } }),
	};
	const debug = { sendCommand: async (method, params = {}) => (method.startsWith("Input.") ? (state.input.push([method, params]), params.type === "mouseReleased" && state.clicked?.(), {}) : commands[method](params)) };
	const web = { debugger: debug, getURL: () => state.url, getTitle: () => state.title, isDestroyed: () => false, isLoading: () => false, navigationHistory: { canGoBack: () => state.canBack, goBack: () => state.back++ } };
	const tab = { id: "t1", page: web, lease: new Lease(), record: { secrets: new Set() }, size: { width: 1280 } };
	const lines = () => [...state.nodes].map(([id, n]) => `[e${id}] ${n.role} "${n.name}"`);
	const seen = async () => ({ doc: `F ${state.loader}`, lines: lines(), targets: await kinds(web, new Map([...state.nodes].map(([id, n]) => [id, { role: n.role, name: n.name }]))) });
	let sends = 0;
	const run = async (call) => {
		const snapshot = call.snapshot ?? (await snap()).id;
		return act(tab, { op: "act", page: "t1", snapshot, ...call }, () => sends++, seen);
	};
	const snap = async () => remember(tab, await seen());
	return { state, tab, run, snap, sends: () => sends };
}

test("a click on an entry that still stands: sent once at its centre, and the answer is what changed and a new snapshot", async () => {
	const p = page();
	const s = await p.snap();
	p.state.clicked = () => (p.state.title = "Thanks", p.state.nodes.set(8, { role: "heading", name: "Thanks", tag: "H1" }));
	const { text, error } = await p.run({ act: "click", target: "e4", snapshot: s.id });
	assert.equal(error, undefined, text);
	assert.equal(p.sends(), 1);
	assert.deepEqual(p.state.input.map(([, { type, x, y }]) => [type, x, y]), [["mouseMoved", 40, 20], ["mousePressed", 40, 20], ["mouseReleased", 40, 20]]);
	assert.match(text, /^Clicked e4\./);
	assert.match(text, /Now at http:\/\/127\.0\.0\.1:5000\/ "Thanks"/);
	assert.match(text, /\+ \[e8\] heading "Thanks"/);
	assert.match(text, new RegExp(`Snapshot s${Number(s.id.slice(1)) + 1} of t1\\.`));
});

test("a button made again with the same name is another node: STALE_SNAPSHOT, nothing sent", async () => {
	const p = page();
	const s = await p.snap();
	p.state.nodes.delete(4);
	p.state.nodes.set(9, { role: "button", name: "Send", tag: "BUTTON", type: "submit" });
	const { text, error } = await p.run({ act: "click", target: "e4", snapshot: s.id });
	assert.equal(error, "refused");
	assert.match(text, /^STALE_SNAPSHOT: e4 is gone/);
	assert.equal(p.sends(), 0);
	assert.equal(p.state.input.length, 0);
});

test("a change elsewhere on the page refuses nothing", async () => {
	const p = page();
	const s = await p.snap();
	p.state.nodes.delete(7);
	p.state.nodes.set(10, { role: "link", name: "New", tag: "A" });
	const { text, error } = await p.run({ act: "click", target: "e4", snapshot: s.id });
	assert.equal(error, undefined, text);
	assert.match(text, /\+ \[e10\] link "New"/);
	assert.match(text, /- \[e7\] link "Help"/);
});

test("the same node with another role, name or kind is stale", async () => {
	for (const change of [{ role: "link" }, { name: "Delete" }, { type: "button" }]) {
		const p = page();
		const s = await p.snap();
		p.state.nodes.set(4, { ...p.state.nodes.get(4), ...change });
		const { text } = await p.run({ act: "click", target: "e4", snapshot: s.id });
		assert.match(text, /^STALE_SNAPSHOT/, JSON.stringify(change));
		assert.equal(p.sends(), 0);
	}
});

test("another document, another lease, a snapshot not kept, an entry not in it: stale", async () => {
	const p = page();
	const s = await p.snap();
	p.state.loader = "L2";
	assert.match((await p.run({ act: "click", target: "e4", snapshot: s.id })).text, /^STALE_SNAPSHOT: The page is another document/);
	const q = page();
	const t = await q.snap();
	await q.tab.lease.take();
	q.tab.lease.give();
	assert.match((await q.run({ act: "click", target: "e4", snapshot: t.id })).text, /^STALE_SNAPSHOT: The person had control/);
	assert.match((await q.run({ act: "click", target: "e4", snapshot: "s99" })).text, /^STALE_SNAPSHOT: s99 is not a snapshot/);
	assert.match((await q.run({ act: "click", target: "e77" })).text, /^STALE_SNAPSHOT: e77 is not an entry/);
	assert.match((await q.run({ act: "click", target: "button" })).text, /^STALE_SNAPSHOT/);
	assert.equal(p.sends() + q.sends(), 0);
});

test("hidden, disabled, or covered at its centre: NOT_ACTIONABLE, nothing sent", async () => {
	for (const [state, why] of [[{ shown: false }, /not shown/], [{ off: true }, /disabled/], [{ on: false }, /covered/]]) {
		const p = page();
		const plain = p.state.where;
		p.state.where = (id) => ({ ...plain(id), ...state });
		const { text, error } = await p.run({ act: "click", target: "e4" });
		assert.equal(error, "refused");
		assert.match(text, new RegExp(`^NOT_ACTIONABLE: e4 is ${why.source}`));
		assert.equal(p.state.input.length, 0);
	}
});

test("typing: in place of what the field held; into a password field it is never in the answer", async () => {
	const p = page();
	const typed = await p.run({ act: "type", target: "e5", text: "ana@example.com" });
	assert.equal(typed.error, undefined, typed.text);
	assert.deepEqual(p.state.input.at(-1), ["Input.insertText", { text: "ana@example.com" }]);
	const secret = await p.run({ act: "type", target: "e6", text: "hunter2-secret" });
	assert.equal(secret.error, undefined, secret.text);
	assert.ok(!secret.text.includes("hunter2"), secret.text);
	assert.match(secret.text, /Typed 14 characters into e6 \(a secret field/);
	assert.ok(p.tab.record.secrets.has("hunter2-secret"), "and the page's words are cleaned of it from now on");
	const empty = await p.run({ act: "type", target: "e5", text: "" });
	assert.equal(empty.error, undefined);
	assert.equal(p.state.input.at(-1)[1].key, "Backspace", "an empty text empties the field");
	assert.match((await p.run({ act: "type", target: "e4", text: "x" })).text, /^NOT_ACTIONABLE: e4 is not a field/);
});

test("keys: Enter submits, a chord has no text, an unknown name is refused before anything is sent", async () => {
	assert.deepEqual(keyOf("Enter"), { key: "Enter", code: 13, modifiers: 0, text: "\r" });
	assert.deepEqual(keyOf("Shift+Tab"), { key: "Tab", code: 9, modifiers: 8 });
	assert.deepEqual(keyOf("Control+a"), { key: "a", code: 65, modifiers: 2 });
	assert.deepEqual(keyOf("x"), { key: "x", code: 88, modifiers: 0, text: "x" });
	assert.equal(keyOf("Hyper+x"), null);
	assert.equal(keyOf("Enterr"), null);
	const p = page();
	assert.match((await p.run({ act: "press", key: "Enterr" })).text, /^NOT_ACTIONABLE: `Enterr` is not a key/);
	assert.equal(p.state.input.length, 0);
	const { error } = await p.run({ act: "press", key: "Enter", target: "e5" });
	assert.equal(error, undefined);
	assert.deepEqual(p.state.input.map(([, e]) => e.type), ["keyDown", "keyUp"]);
});

test("the wheel at a target or the page's middle; back only when there is a page before", async () => {
	const p = page();
	assert.equal((await p.run({ act: "scroll", by: 600 })).error, undefined);
	assert.deepEqual(p.state.input.at(-1)[1], { type: "mouseWheel", x: 640, y: 400, deltaX: 0, deltaY: 600 });
	assert.match((await p.run({ act: "back" })).text, /^NOT_ACTIONABLE: There is no page before this one/);
	p.state.canBack = true;
	assert.equal((await p.run({ act: "back" })).error, undefined);
	assert.equal(p.state.back, 1);
});

test("taken over between the checks and the input: nothing is sent", async () => {
	const p = page();
	const s = await p.snap();
	const ended = await p.tab.lease.run(async (sent) => {
		await p.tab.lease.take();
		return act(p.tab, { op: "act", page: "t1", snapshot: s.id, act: "click", target: "e4" }, sent, async () => ({ doc: "x", lines: [], targets: new Map() }));
	});
	assert.equal(ended.kind, "refused");
	assert.equal(p.state.input.length, 0);
});
