// Server ownership (src/browser/owner.ts): a listener belongs to a session when it descends from a command the session ran.
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { test } from "node:test";
import { descends, listenersOf, ownsPort } from "../../dist/browser/owner.js";

const table = [
	{ pid: 1, ppid: 0 },
	{ pid: 100, ppid: 1 }, // the host
	{ pid: 200, ppid: 100 }, // a command the session ran
	{ pid: 210, ppid: 200 }, // npm
	{ pid: 220, ppid: 210 }, // the dev server
	{ pid: 300, ppid: 1 }, // somebody else's server
	{ pid: 400, ppid: 401 }, // a loop
	{ pid: 401, ppid: 400 },
];

test("a server below the session's command belongs to it; another does not", () => {
	assert.equal(descends(220, new Set([200]), table), true);
	assert.equal(descends(200, new Set([200]), table), true);
	assert.equal(descends(300, new Set([200]), table), false);
	assert.equal(descends(100, new Set([200]), table), false);
	assert.equal(descends(400, new Set([200]), table), false);
	assert.equal(descends(999, new Set([200]), table), false);
});

test("a reused port with a new owner is no longer the session's", () => {
	assert.equal(descends(220, new Set([200]), table), true);
	// the dev server ended; another program took the port
	const after = [...table.filter((r) => r.pid !== 220), { pid: 220, ppid: 300 }];
	assert.equal(descends(220, new Set([200]), after), false);
	// a child that detached to launchd
	assert.equal(descends(220, new Set([200]), [...table.filter((r) => r.pid !== 220), { pid: 220, ppid: 1 }]), false);
});

test("the system is asked for the port's listener; with no roots nothing is owned", async () => {
	const server = createServer().listen(0, "127.0.0.1");
	await new Promise((ok) => server.once("listening", ok));
	const { port } = server.address();
	try {
		assert.deepEqual(await listenersOf(port), [process.pid]);
		assert.equal(await ownsPort(port, new Set([process.pid])), true);
		assert.equal(await ownsPort(port, new Set([process.ppid])), true);
		assert.equal(await ownsPort(port, new Set()), false);
		assert.equal(await ownsPort(port, new Set([999_999])), false);
	} finally {
		server.close();
	}
	assert.equal(await ownsPort(port, new Set([process.pid])), false);
});

test("a failed or slow question is no grant: fail closed, within the limit", async () => {
	const table = async () => [{ pid: 220, ppid: 200 }];
	const roots = new Set([200]);
	assert.equal(await ownsPort(1, roots, 500, { listenersOf: async () => [220], processTable: table }), true);
	assert.equal(await ownsPort(1, roots, 500, { listenersOf: () => Promise.reject(new Error("lsof failed")), processTable: table }), false);
	assert.equal(await ownsPort(1, roots, 500, { listenersOf: async () => [220], processTable: () => Promise.reject(new Error("ps failed")) }), false);
	const t0 = Date.now();
	assert.equal(await ownsPort(1, roots, 300, { listenersOf: () => new Promise(() => {}), processTable: table }), false);
	assert.ok(Date.now() - t0 < 1_000, "the limit holds");
	assert.equal(await ownsPort(1, roots, 500, { listenersOf: async () => [], processTable: table }), false);
});
