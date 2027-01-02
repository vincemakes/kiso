// BrowserTabs with a stand-in for Electron: what main says of a model's tab, through the copies `modelTabs` hands out, reaches the event
// kiso's page hears (the desktop walk's W1, W2 and W4: on 2026-12-28 the writes went to the copy, and the page heard nothing of them).
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { setNames } from "../../../../packages/browser/dist/names.js";
import { KISO } from "../../dist/browser/names.js";

// the names the app sets (main.ts, host-process.ts), before anything says a sentence
setNames(KISO);

/** anything not asked for answers with more of itself, and is not a promise */
const any = () => new Proxy(function () {}, { get: (_t, key) => (key === "then" ? undefined : any()), apply: () => any(), construct: () => any() });
const ok = async () => ({});
class Contents {
	static n = 0;
	id = ++Contents.n;
	url = "";
	on = () => this;
	isDestroyed = () => false;
	setAudioMuted(on) {
		this.muted = on;
	}
	getURL = () => this.url;
	getTitle = () => "Drafts";
	loadURL = async (url) => void (this.url = url);
	setWindowOpenHandler = (opens) => void (this.opens = opens);
	setWebRTCIPHandlingPolicy = () => undefined;
	navigationHistory = { clear: () => undefined, canGoBack: () => false, canGoForward: () => false };
	debugger = { attach: () => undefined, on: () => undefined, isAttached: () => false, sendCommand: ok };
}
class View {
	webContents = new Contents();
	setBounds = () => undefined;
}
class Win {
	contentView = { children: [], addChildView: (v) => this.contentView.children.push(v), removeChildView: (v) => this.contentView.children.splice(this.contentView.children.indexOf(v), 1) };
	getContentBounds = () => ({ x: 0, y: 0, width: 1200, height: 800 });
	getContentSize = () => [1200, 800];
}
/** what each partition was told to listen for, in order */
const listened = [];
const store = () => new Proxy(function () {}, { get: (_t, key) => (key === "then" ? undefined : key === "on" ? (name, fn) => listened.push([name, fn]) : any()) });
globalThis.electronStandIn = { BaseWindow: Win, WebContentsView: View, shell: any(), session: { fromPartition: store } };
const electron = "data:text/javascript,const e = globalThis.electronStandIn; export const BaseWindow = e.BaseWindow, WebContentsView = e.WebContentsView, shell = e.shell, session = e.session;";
registerHooks({ resolve: (name, context, next) => (name === "electron" ? { url: electron, shortCircuit: true } : next(name, context)) });
const { BrowserTabs } = await import("../../../../packages/browser/dist/tabs.js");
const { originKey } = await import("../../../../packages/browser/dist/policy.js");
const { handOver, name } = await import("../../../../packages/browser/dist/live.js");

async function opened() {
	const heard = [];
	const tabs = new BrowserTabs(new Win(), new View(), () => new Set(), (event) => heard.push(event));
	tabs.grant("w1", [originKey("http://127.0.0.1:5173/")]);
	const made = await tabs.openModel("w1", "http://127.0.0.1:5173/");
	assert.ok("tab" in made, JSON.stringify(made));
	const [tab] = tabs.modelTabs("w1");
	return { tabs, tab, heard, last: () => heard.filter((e) => e.type === "model").at(-1) };
}

test("what main says of a call, said on the copy pages.ts holds, is in the event kiso's page hears, and on the tab", async () => {
	const { tabs, tab, last } = await opened();
	name(tab, { call: "c1", site: "127.0.0.1:5173", name: "Delete", undo: true });
	assert.deepEqual(last().named, [{ call: "c1", site: "127.0.0.1:5173", name: "Delete", undo: true }]);
	// as it runs, from another copy: a word only fills in what was not known
	name(tabs.modelTabs("w1")[0], { call: "c1", site: "127.0.0.1:5173", name: "Other" }, true);
	assert.equal(last().named.at(-1).name, "Delete");
	tabs.models();
	assert.equal(last().named.length, 1, "and the tab keeps it: kiso's page hears it again when it listens anew");
});

test("a hand-over, made on a copy, is one in the event, and the person has the page", async () => {
	const { tabs, tab, last } = await opened();
	assert.equal(last().handed, 0);
	handOver(tab);
	await new Promise((done) => setTimeout(done, 20));
	assert.equal(last().handed, 1);
	assert.equal(last().holder, "human");
	tabs.models();
	assert.equal(last().handed, 1, "counted once, on the tab itself");
});

test("a page that opens a new tab, or tries a download, says so at its next read", async () => {
	const { tabs, tab } = await opened();
	const page = tabs.get(tab.id).view.webContents;
	assert.deepEqual(page.opens({ url: "http://127.0.0.1:5173/b" }), { action: "deny" });
	await new Promise((done) => setTimeout(done, 20));
	const other = tabs.modelTabs("w1")[1];
	assert.ok(other !== undefined, "it is a tab of its own");
	assert.deepEqual(tab.said, [`It opened page ${other.id} in a new tab`]);
	let prevented = 0;
	for (const [name, fn] of listened) if (name === "will-download") fn({ preventDefault: () => prevented++ }, { getFilename: () => "invoice.pdf" }, page);
	assert.ok(prevented >= 1, "and the download is refused");
	assert.deepEqual(tab.said.slice(1), ["It tried to download invoice.pdf, which is refused"]);
});

test("a new tab the page asks for and Kiso refuses is said at the next read, so the act that asked for it does not read as nothing", async () => {
	const { tabs, tab } = await opened();
	const page = tabs.get(tab.id).view.webContents;
	assert.deepEqual(page.opens({ url: "http://127.0.0.1:9/elsewhere" }), { action: "deny" });
	await new Promise((done) => setTimeout(done, 20));
	assert.equal(tabs.modelTabs("w1").length, 1, "no tab is made");
	assert.equal(tab.said.length, 1, JSON.stringify(tab.said));
	assert.match(tab.said[0], /^It asked for a new tab, which was refused: .*127\.0\.0\.1:9.* is not granted$/);
	// one refused for the number of tabs is said too
	for (let n = 1; n < 6; n++) assert.ok("tab" in (await tabs.openModel("w1", "http://127.0.0.1:5173/")));
	page.opens({ url: "http://127.0.0.1:5173/c" });
	await new Promise((done) => setTimeout(done, 20));
	assert.equal(tab.said.at(-1), "It asked for a new tab, which was refused: at most 6 tabs");
});
