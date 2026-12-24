// The page tab's IPC contract (src/browser/calls.ts; plan-desktop-browser-2026-12-20, section 4.1): each check forged, each refused.
import assert from "node:assert/strict";
import { test } from "node:test";
import { admit, parseCall } from "../../dist/browser/calls.js";

const page = { name: "kiso's page" };
const main = { name: "main frame" };
const HOST = "http://127.0.0.1:4377";
const ok = { sender: page, mainUi: page, frame: main, mainFrame: main, frameOrigin: HOST, hostOrigin: HOST };
const PERSON = "t0123456789abcdef";
const MODEL = "tfedcba9876543210";
const owners = (id) => ({ [PERSON]: "person", [MODEL]: "model" })[id];
const call = (from, payload) => admit(from, payload, owners);
const refused = (from, payload, why) => {
	const r = call(from, payload);
	assert.equal(r.ok, false);
	assert.match(r.reason, why);
};

test("the right sender, frame, origin, shape and tab are admitted", () => {
	assert.deepEqual(call(ok, { op: "open", url: "https://example.com/" }), { ok: true, call: { op: "open", url: "https://example.com/" } });
	assert.equal(call(ok, { op: "bounds", tab: PERSON, rect: { x: 10, y: 20.5, width: 300, height: 200 } }).ok, true);
	for (const op of ["front", "back", "close"]) assert.equal(call(ok, { op, tab: PERSON }).ok, true);
});

test("forged: another webContents", () => {
	refused({ ...ok, sender: { name: "a site's view" } }, { op: "open", url: "https://example.com/" }, /not kiso's page/);
	refused({ ...ok, mainUi: undefined, sender: undefined }, { op: "open", url: "https://example.com/" }, /not kiso's page/);
});

test("forged: another frame of kiso's page", () => {
	refused({ ...ok, frame: { name: "a preview frame" } }, { op: "open", url: "https://example.com/" }, /main frame/);
	refused({ ...ok, frame: null }, { op: "open", url: "https://example.com/" }, /main frame/);
});

test("forged: another origin in the main frame", () => {
	for (const origin of ["http://127.0.0.1:5173", "http://localhost:4377", "null", "https://example.com", undefined]) refused({ ...ok, frameOrigin: origin }, { op: "open", url: "https://example.com/" }, /origin/);
	refused({ ...ok, hostOrigin: undefined, frameOrigin: undefined }, { op: "open", url: "https://example.com/" }, /origin/);
});

test("forged: a bad schema", () => {
	const bad = [
		null,
		"open",
		[],
		{},
		{ op: "eval", tab: PERSON },
		{ op: "open" },
		{ op: "open", url: "https://example.com/", extra: 1 },
		{ op: "open", url: "file:///etc/passwd" },
		{ op: "open", url: "javascript:alert(1)" },
		{ op: "open", url: `https://example.com/${"a".repeat(9000)}` },
		{ op: "open", url: 42 },
		{ op: "close", tab: 7 },
		{ op: "close", tab: "../../x" },
		{ op: "close", tab: PERSON, webContentsId: 3 },
		{ op: "bounds", tab: PERSON, rect: { x: 0, y: 0, width: -1, height: 10 } },
		{ op: "bounds", tab: PERSON, rect: { x: 0, y: 0, width: 1e9, height: 10 } },
		{ op: "bounds", tab: PERSON, rect: { x: Number.NaN, y: 0, width: 10, height: 10 } },
		{ op: "bounds", tab: PERSON, rect: { x: 0, y: 0, width: 10 } },
		{ op: "bounds", tab: PERSON, rect: { x: 0, y: 0, width: 10, height: 10, z: 1 } },
		{ op: "bounds", tab: PERSON, rect: [0, 0, 10, 10] },
		{ op: "navigate", tab: PERSON, url: "data:text/html,x" },
		Object.assign(Object.create({ inherited: true }), { op: "close", tab: PERSON }),
	];
	for (const payload of bad) {
		assert.equal(parseCall(payload), null, JSON.stringify(payload));
		refused(ok, payload, /not a valid call/);
	}
});

test("forged: an unknown tab id, and one of the model's", () => {
	refused(ok, { op: "close", tab: "t0000000000000000" }, /no such tab/);
	refused(ok, { op: "navigate", tab: MODEL, url: "https://example.com/" }, /not the person's tab/);
	refused(ok, { op: "close", tab: MODEL }, /not the person's tab/);
});

test("a model's page may be shown where its tab is, taken and given back, and nothing else; take and give are for the model's pages only", () => {
	for (const op of ["front", "back", "take", "give"]) assert.equal(admit(ok, { op, tab: MODEL }, owners).ok, true, op);
	assert.equal(admit(ok, { op: "bounds", tab: MODEL, rect: { x: 0, y: 0, width: 600, height: 375 } }, owners).ok, true);
	for (const payload of [{ op: "close", tab: MODEL }, { op: "navigate", tab: MODEL, url: "http://127.0.0.1:5000/" }, { op: "go", tab: MODEL, to: "reload" }, { op: "outside", tab: MODEL }]) refused(ok, payload, /not the person's tab/);
	for (const op of ["take", "give"]) refused(ok, { op, tab: PERSON }, /not the model's tab/);
	refused(ok, { op: "take", tab: MODEL, extra: 1 }, /not a valid call/);
	refused({ ...ok, frameOrigin: "http://127.0.0.1:4378" }, { op: "take", tab: MODEL }, /origin/);
});

test("kiso's page, as it starts listening, may ask to hear of every page of the model's as it is now; nothing else rides on that call", () => {
	assert.deepEqual(admit(ok, { op: "models" }, owners), { ok: true, call: { op: "models" } });
	refused(ok, { op: "models", tab: MODEL }, /not a valid call/);
	refused({ ...ok, frameOrigin: "http://127.0.0.1:4378" }, { op: "models" }, /origin/);
});

test("a second server on 127.0.0.1, another port, is another origin", () => {
	for (const origin of ["http://127.0.0.1:4378", "http://127.0.0.1:80", "http://127.0.0.1", "https://127.0.0.1:4377", "http://127.0.0.1:43770"]) refused({ ...ok, frameOrigin: origin }, { op: "open", url: "https://example.com/" }, /origin/);
});

const OUTPUT = "t00112233445566aa";
const withOutput = (id) => ({ [PERSON]: "person", [MODEL]: "model", [OUTPUT]: "output" })[id];

test("G1: history, outside, lift and outputs are admitted in their shapes", () => {
	for (const to of ["back", "forward", "reload", "stop"]) assert.equal(call(ok, { op: "go", tab: PERSON, to }).ok, true);
	assert.equal(call(ok, { op: "outside", tab: PERSON }).ok, true);
	for (const on of [true, false]) assert.equal(call(ok, { op: "lift", on }).ok, true);
	assert.equal(call(ok, { op: "output", url: "http://127.0.0.1:51234/page.html", key: "w-1" }).ok, true);
	assert.equal(admit(ok, { op: "go", tab: OUTPUT, to: "reload" }, withOutput).ok, true);
});

test("G1: bad shapes are refused", () => {
	for (const payload of [
		{ op: "go", tab: PERSON, to: "home" },
		{ op: "go", tab: PERSON },
		{ op: "lift", on: "yes" },
		{ op: "lift", on: true, tab: PERSON },
		{ op: "outside", tab: PERSON, url: "https://example.com/" },
		{ op: "output", url: "https://example.com/", key: "w" },
		{ op: "output", url: "http://192.168.1.2:8000/", key: "w" },
		{ op: "output", url: "http://127.0.0.1:51234/", key: 3 },
		{ op: "output", url: "http://127.0.0.1:51234/", key: "k".repeat(300) },
	])
		refused(ok, payload, /not a valid call/);
});

test("G1: an output stays on its page, and the model's tabs stay the model's", () => {
	for (const payload of [{ op: "navigate", tab: OUTPUT, url: "https://example.com/" }, { op: "outside", tab: OUTPUT }]) {
		const r = admit(ok, payload, withOutput);
		assert.equal(r.ok, false);
		assert.match(r.reason, /stays on its page/);
	}
	for (const payload of [{ op: "go", tab: MODEL, to: "back" }, { op: "outside", tab: MODEL }]) refused(ok, payload, /not the person's tab/);
	refused({ ...ok, frameOrigin: "http://127.0.0.1:4378" }, { op: "lift", on: true }, /origin/);
});

test("the comments' calls: on the person's tab and a model's page, in shape, and nothing else", () => {
	for (const tab of [PERSON, MODEL]) {
		assert.equal(call(ok, { op: "point", tab, x: 10, y: -4.5, keep: false }).ok, true);
		assert.equal(call(ok, { op: "pins", tab, ids: ["c1", "c22"] }).ok, true);
		assert.equal(call(ok, { op: "wheel", tab, x: 1, y: 2, dx: 0, dy: -120 }).ok, true);
		assert.equal(call(ok, { op: "picture", tab }).ok, true);
	}
	for (const bad of [
		{ op: "point", tab: PERSON, x: 1, y: 2 },
		{ op: "point", tab: PERSON, x: "1", y: 2, keep: true },
		{ op: "point", tab: PERSON, x: Number.NaN, y: 2, keep: true },
		{ op: "point", tab: PERSON, x: 1, y: 2, keep: "yes" },
		{ op: "pins", tab: PERSON, ids: "c1" },
		{ op: "pins", tab: PERSON, ids: ["c1", "kept.els"] },
		{ op: "pins", tab: PERSON, ids: Array.from({ length: 51 }, (_, i) => `c${i}`) },
		{ op: "wheel", tab: PERSON, x: 1, y: 2, dx: 1e9, dy: 0 },
		{ op: "picture", tab: PERSON, format: "png" },
	])
		assert.equal(parseCall(bad), null, JSON.stringify(bad).slice(0, 80));
	refused(ok, { op: "picture", tab: "t0000000000000000" }, /no such tab/);
});
