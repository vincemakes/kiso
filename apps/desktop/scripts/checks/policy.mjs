// The model partition's network policy, rule by rule (packages/browser/src/policy.ts; plan-desktop-browser-2026-12-20, section 4.3).
// Pure: no Electron. scripts/proofs/browser.mjs proves the same refusals through Chromium's own requests.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkEntry, decidePersonRequest, decideRequest, originKey } from "../../../../packages/browser/dist/policy.js";
import { setNames } from "../../../../packages/browser/dist/names.js";
import { KISO } from "../../dist/browser/names.js";

// the names the app sets (main.ts, host-process.ts), before anything says a sentence
setNames(KISO);

const context = { grants: new Set(["http://127.0.0.1:5173", "http://localhost:3000", "http://[::1]:8080"]), kisoPorts: new Set([4377]) };
const ask = (url, resourceType = "mainFrame", ctx = context) => decideRequest({ url, resourceType }, ctx);
const allowed = (url, type) => assert.equal(ask(url, type).allow, true, `${url} (${type}) should load`);
const refused = (url, type, why) => {
	const d = ask(url, type);
	assert.equal(d.allow, false, `${url} (${type}) should be refused`);
	if (why !== undefined) assert.match(d.reason, why);
};
const TYPES = ["mainFrame", "subFrame", "stylesheet", "script", "image", "font", "object", "xhr", "ping", "cspReport", "media", "webSocket", "other"];

test("a granted origin loads for every resource type", () => {
	for (const type of TYPES) allowed("http://127.0.0.1:5173/app.js?x=1", type);
	allowed("http://localhost:3000/", "mainFrame");
	allowed("http://[::1]:8080/", "xhr");
});

test("another port on loopback is refused: a fetch, a frame, a script", () => {
	for (const type of ["xhr", "subFrame", "script", "mainFrame"]) refused("http://127.0.0.1:5174/", type, /not granted/);
});

test("a grant is exact: another loopback name, scheme or default port is not the same origin", () => {
	refused("http://localhost:5173/", "xhr", /not granted/);
	refused("https://127.0.0.1:5173/", "xhr", /not granted/);
	refused("http://127.0.0.1/", "xhr", /not granted/);
	refused("http://[::1]:5173/", "xhr", /not granted/);
});

test("a WebSocket is judged as its server's origin", () => {
	allowed("ws://127.0.0.1:5173/hmr", "webSocket");
	refused("ws://127.0.0.1:5174/hmr", "webSocket", /not granted/);
	refused("wss://127.0.0.1:5173/hmr", "webSocket", /not granted/);
	refused("ws://example.com/", "webSocket", /not a literal loopback/);
});

test("an outside frame never loads", () => {
	refused("https://example.com/embed", "subFrame", /not a literal loopback/);
	refused("http://127.0.0.1:9999/", "subFrame", /not granted/);
});

test("each redirect hop is a request of its own: one refused hop stops the chain", () => {
	const chain = ["http://127.0.0.1:5173/go", "http://127.0.0.1:5173/next", "http://127.0.0.1:6000/away", "http://127.0.0.1:5173/back"];
	assert.deepEqual(chain.map((url) => ask(url, "mainFrame").allow), [true, true, false, true]);
	refused("https://example.com/", "mainFrame");
	refused("http://localhost:4377/", "xhr", /kiso's own host/);
});

test("only the literal loopback names are hosts: nothing is looked up", () => {
	for (const host of ["localhost.", "LOCALHOST.localdomain", "127.0.0.2", "0.0.0.0", "[::ffff:127.0.0.1]", "example.com", "foo.localhost", "kiso.test", "[::]"]) refused(`http://${host}:5173/`, "xhr");
	// the URL standard writes these as the literal names: still exact grants after that
	assert.equal(originKey("http://LOCALHOST:3000/a"), "http://localhost:3000");
	assert.equal(originKey("http://127.1:5173/"), "http://127.0.0.1:5173");
	assert.equal(originKey("http://0x7f.0.0.1:5173/"), "http://127.0.0.1:5173");
	assert.equal(originKey("ws://[0:0:0:0:0:0:0:1]:8080/"), "http://[::1]:8080");
	assert.equal(originKey("http://example.com/"), null);
});

test("kiso's own host is refused under every name, even when granted", () => {
	const both = { grants: new Set(["http://127.0.0.1:4377", "http://localhost:4377"]), kisoPorts: new Set([4377]) };
	for (const url of ["http://127.0.0.1:4377/", "http://localhost:4377/api", "http://[::1]:4377/", "ws://127.0.0.1:4377/events", "http://127.1:4377/"]) assert.match(ask(url, "xhr", both).reason, /kiso's own host/);
});

test("forbidden schemes: file:, javascript:, data: documents, custom protocols", () => {
	for (const type of TYPES) refused("file:///etc/passwd", type);
	refused("javascript:alert(1)", "mainFrame");
	assert.equal(checkEntry("javascript:alert(1)", context).allow, false);
	assert.equal(checkEntry("file:///private/", context).allow, false);
	for (const url of ["kiso://x", "chrome://settings", "devtools://devtools/", "ftp://127.0.0.1:5173/", "filesystem:http://127.0.0.1:5173/temporary/x", "view-source:http://127.0.0.1:5173/"]) refused(url, "mainFrame");
	refused("about:srcdoc", "subFrame");
	refused("about:config", "mainFrame");
	allowed("about:blank", "mainFrame");
	allowed("about:blank", "subFrame");
});

test("data: only for pictures, fonts and media", () => {
	for (const type of ["image", "font", "media"]) allowed("data:image/png;base64,AAAA", type);
	for (const type of ["mainFrame", "subFrame", "script", "stylesheet", "xhr", "webSocket", "object", "other"]) refused("data:text/html,<b>x</b>", type, /data: is refused/);
});

test("blob: only from a granted origin", () => {
	allowed("blob:http://127.0.0.1:5173/0b5e6c3a-1111-2222-3333-444455556666", "xhr");
	refused("blob:http://127.0.0.1:5174/0b5e6c3a-1111-2222-3333-444455556666", "xhr", /blob/);
	refused("blob:https://example.com/0b5e6c3a", "mainFrame", /blob/);
	refused("blob:null/0b5e6c3a", "xhr", /blob/);
	refused("blob:http://127.0.0.1:4377/0b5e", "xhr", /blob/);
});

test("no user name or password in an address", () => {
	refused("http://user:pw@127.0.0.1:5173/", "mainFrame", /user name/);
});

test("with no grants nothing on loopback loads", () => {
	const none = { grants: new Set(), kisoPorts: new Set() };
	assert.equal(ask("http://127.0.0.1:5173/", "mainFrame", none).allow, false);
	assert.equal(ask("about:blank", "mainFrame", none).allow, true);
});

test("the person's partition refuses kiso's own host under every loopback name and port form", () => {
	const kiso = new Set([4377]);
	for (const url of ["http://127.0.0.1:4377/", "http://localhost:4377/api", "http://LOCALHOST:4377/", "http://localhost.:4377/", "http://[::1]:4377/", "http://[0:0:0:0:0:0:0:1]:4377/", "http://127.1:4377/", "http://0x7f.0.0.1:4377/", "http://2130706433:4377/", "http://0.0.0.0:4377/", "http://127.0.0.2:4377/", "http://foo.localhost:4377/", "http://rebind.example:4377/", "ws://127.0.0.1:4377/events", "https://127.0.0.1:4377/", "http://127.0.0.1:04377/"]) {
		for (const type of ["mainFrame", "subFrame", "xhr", "webSocket", "image"]) {
			const d = decidePersonRequest({ url, resourceType: type }, kiso);
			assert.equal(d.allow, false, `${url} (${type}) should be refused`);
			assert.match(d.reason, /kiso's own host/);
		}
	}
});

test("the person's partition opens any other site, and no file: or custom scheme", () => {
	const kiso = new Set([4377]);
	for (const url of ["https://example.com/", "http://127.0.0.1:5173/", "http://localhost:3000/", "ws://127.0.0.1:5173/hmr", "about:blank", "data:image/png;base64,AAAA", "blob:https://example.com/0b5e"]) assert.equal(decidePersonRequest({ url, resourceType: "xhr" }, kiso).allow, true, url);
	for (const url of ["file:///etc/hosts", "javascript:alert(1)", "chrome://settings", "kiso://x", "ftp://example.com/"]) assert.equal(decidePersonRequest({ url, resourceType: "mainFrame" }, kiso).allow, false, url);
});
