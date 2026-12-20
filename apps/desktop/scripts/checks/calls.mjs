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
	refused(ok, { op: "front", tab: MODEL }, /not the person's tab/);
});

test("a second server on 127.0.0.1, another port, is another origin", () => {
	for (const origin of ["http://127.0.0.1:4378", "http://127.0.0.1:80", "http://127.0.0.1", "https://127.0.0.1:4377", "http://127.0.0.1:43770"]) refused({ ...ok, frameOrigin: origin }, { op: "open", url: "https://example.com/" }, /origin/);
});
