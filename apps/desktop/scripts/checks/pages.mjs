// What main proves for the model's `browser` tool (packages/browser/src/pages.ts) when the system's answers come out of order. The pages in
// Chromium are scripts/proofs/pages.mjs's; here Electron and the tabs are stood in for, and each answer comes when a check gives it.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { createServer } from "node:net";
import { after, before, test } from "node:test";
import { setNames } from "../../../../packages/browser/dist/names.js";
import { KISO } from "../../dist/browser/names.js";

// the names the app sets (main.ts, host-process.ts), before anything says a sentence
setNames(KISO);

const electron = "data:text/javascript,export const BaseWindow = 0, session = 0, shell = 0, WebContentsView = 0;";
registerHooks({ resolve: (name, context, next) => (name === "electron" ? { url: electron, shortCircuit: true } : next(name, context)) });
const { ModelPages } = await import("../../../../packages/browser/dist/pages.js");

const HOST = 4242;
const server = createServer();
before(() => new Promise((ok) => server.listen(0, "127.0.0.1", ok)));
after(() => server.close());

/** `asked`: the questions to the system, each answered with whether the preview server is there, or null for no answer */
function made(t) {
	const asked = [];
	const port = server.address().port;
	const system = (there) => there === null ? null : { processes: new Map([[HOST, { pid: HOST, ppid: 1, started: "Mon" }]]), listeners: new Map(there ? [[port, new Set([HOST])]] : [[1, new Set([1])]]) };
	const state = { granted: [], opened: 0 };
	const tabs = { modelTabs: () => [], sites: () => new Set(), endSites: () => undefined, grant: (_work, origins) => (state.granted = origins), openModel: async () => (state.opened++, { error: "a stand-in" }) };
	const pages = new ModelPages(tabs, () => new Set(), () => HOST, () => new Promise((ok) => asked.push((there) => ok(system(there)))));
	t.after(() => pages.stop());
	const origin = `http://127.0.0.1:${port}`;
	const open = (file, full) => pages.answer("w", { op: "open", url: `${origin}/a.html`, file, allowed: false, scroll: 0, picture: false }, [], full);
	return { asked, state, origin, pages, open, judge: () => pages.answer("w", { op: "judge", url: "http://127.0.0.1:1/" }, [], true) };
}
const settled = () => new Promise((ok) => setTimeout(ok, 20));

test("a question asked before a file's server was there, answered after: the file still opens, in Full access as in Default", async (t) => {
	for (const full of [true, false]) {
		const { asked, state, origin, open, judge } = made(t);
		const early = judge();
		const file = open(true, full);
		await settled();
		asked[0](false);
		await early;
		asked[1](true);
		assert.match((await file).text, /a stand-in/);
		assert.equal(state.opened, 1);
		assert.ok(state.granted.includes(origin));
	}
});

test("a late answer does not take an open file's page its server, nor does a second open of it", async (t) => {
	const { asked, state, origin, open, judge } = made(t);
	const first = open(true, false);
	await settled();
	asked[0](true);
	await first;
	const early = judge();
	const again = open(true, false);
	await settled();
	asked[1](true);
	await early;
	assert.ok(state.granted.includes(origin));
	asked[2](true);
	assert.match((await again).text, /a stand-in/);
});

test("an answer from after it that has no such server takes the permission, and so does none", async (t) => {
	for (const [there, says] of [[false, /Nothing answers|Kiso's own|not started by/], [null, /did not say whose server/]]) {
		const { asked, state, origin, open } = made(t);
		const first = open(true, false);
		await settled();
		asked[0](true);
		await first;
		assert.ok(state.granted.includes(origin));
		const again = open(true, false);
		await settled();
		asked[1](there);
		assert.match((await again).text, says);
		assert.ok(!state.granted.includes(origin));
		assert.equal(state.opened, 1);
	}
});

test("the host's own server that no file was opened from is refused as Kiso's own", async (t) => {
	const { asked, open } = made(t);
	const other = open(false, true);
	await settled();
	asked[0](true);
	assert.match((await other).text, /Kiso's own address/);
});

test("an address that is none is refused in words", async (t) => {
	const reply = await made(t).pages.answer("w", { op: "open", url: "http://[", file: false, allowed: false, scroll: 0, picture: false }, [], true);
	assert.equal(reply.error, "refused");
	assert.match(reply.text, /is not an HTML file of the folder or an http address/);
});

test("a page that could not be opened says why, though closing it ends its lease: a download, and a server that never answers", async (t) => {
	const { Lease } = await import("../../../../packages/browser/dist/lease.js");
	for (const [failed, words] of [["ERR_ABORTED", /could not be opened: it answered with no page \(a download is refused\)\./], ["no answer in 10 seconds", /could not be opened: no answer in 10 seconds\./]]) {
		const { asked, origin, pages } = made(t);
		const lease = new Lease();
		const tab = { id: "t1", owner: "model", lease, refused: [], use: { calls: 1, at: 0 }, page: { getURL: () => `${origin}/a.html` } };
		let open = true;
		const tabs = { modelTabs: () => (open ? [tab] : []), sites: () => new Set(), endSites: () => undefined, grant: () => undefined, openModel: async () => ({ tab: "t1", failed }), close: () => ((open = false), lease.end("the page was closed")) };
		const mine = new ModelPages(tabs, () => new Set(), () => HOST, () => new Promise((ok) => asked.push(ok)));
		t.after(() => mine.stop());
		const reply = mine.answer("w", { op: "open", url: `${origin}/a.html`, allowed: true, scroll: 0, picture: false }, [], true);
		await settled();
		while (asked.length > 0) asked.shift()({ processes: new Map([[77, { pid: 77, ppid: 1, started: "Mon" }]]), listeners: new Map([[server.address().port, new Set([77])]]) });
		const said = await reply;
		assert.match(said.text, words, said.text);
		assert.equal(open, false, "and it is closed");
	}
});

/** Stand-in tabs: conversation "a" holds `held` and pages in use; `closed` is what was closed, and why. */
function heldTabs(t, holder, inUse) {
	const closed = [];
	const page = { session: {}, getURL: () => "http://127.0.0.1:1/", isDestroyed: () => false, getTitle: () => "" };
	const held = { id: "t-held", page, lease: { holder }, use: { calls: 0, at: 0 } };
	const busy = Array.from({ length: inUse }, (_, i) => ({ id: `t${i}`, page, lease: { holder: "agent" }, use: { calls: 1, at: 10 + i } }));
	const tabs = { modelTabs: (of) => (of === "a" ? [held, ...busy] : []), sites: () => new Set(), endSites: () => undefined, grant: () => undefined, close: (id, why) => closed.push([id, why ?? "closed"]), owner: () => "a", openModel: async () => ({ error: "a stand-in" }) };
	const port = server.address().port;
	const pages = new ModelPages(tabs, () => new Set(), () => HOST, async () => ({ processes: new Map([[HOST, { pid: HOST, ppid: 1, started: "Mon" }]]), listeners: new Map([[port, new Set([HOST])]]) }));
	t.after(() => pages.stop());
	return { pages, closed, origin: `http://127.0.0.1:${port}` };
}

test("a page the person holds is not closed by the model, and is closed once it is the model's again", async (t) => {
	for (const holder of ["human", "transferring"]) {
		const { pages, closed } = heldTabs(t, holder, 0);
		const reply = await pages.answer("a", { op: "close", page: "t-held" }, [], false);
		assert.equal(reply.error, "refused", holder);
		assert.match(reply.text, /^t-held is the person's now: it can be closed once they return control\. Nothing was closed\.$/, holder);
		assert.deepEqual(closed, [], holder);
	}
	const { pages, closed } = heldTabs(t, "agent", 0);
	assert.equal((await pages.answer("a", { op: "close", page: "t-held" }, [], false)).text, "Closed t-held.");
	assert.deepEqual(closed, [["t-held", "closed"]]);
});

test("making room for another conversation's page never closes one the person holds: it counts as in use", async (t) => {
	for (const holder of ["human", "transferring"]) {
		const { pages, closed, origin } = heldTabs(t, holder, 11);
		await pages.answer("a", { op: "judge", url: "http://127.0.0.1:1/" }, [], false);
		const reply = await pages.answer("b", { op: "open", url: `${origin}/a.html`, file: true, allowed: false, scroll: 0, picture: false }, [], false);
		assert.deepEqual(closed, [], holder);
		assert.match(reply.text, /12 pages are open over all conversations, and every one that could make room is in use now/, holder);
	}
	// the same page, the model's: it is the one closed
	const { pages, closed, origin } = heldTabs(t, "agent", 11);
	await pages.answer("a", { op: "judge", url: "http://127.0.0.1:1/" }, [], false);
	await pages.answer("b", { op: "open", url: `${origin}/a.html`, file: true, allowed: false, scroll: 0, picture: false }, [], false);
	assert.deepEqual(closed, [["t-held", "room"]]);
});
