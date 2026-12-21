// Server ownership (src/browser/owner.ts): a port is a conversation's when all of its listeners descend from commands it runs.
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { test } from "node:test";
import { ownedPorts, readSystem, rootOf, Roots } from "../../dist/browser/owner.js";

const rows = (...list) => new Map(list.map(([pid, ppid, started = "Mon"]) => [pid, { pid, ppid, started }]));
const base = [[1, 0], [100, 1], [200, 100], [210, 200], [220, 210], [300, 1], [400, 401], [401, 400]];
const system = (listeners, list = base) => ({ listeners: new Map(Object.entries(listeners).map(([port, pids]) => [Number(port), new Set(pids)])), processes: rows(...list) });
const rootsOf = (...pids) => {
	const roots = new Roots();
	roots.set(pids);
	return roots;
};
const ports = (roots, sys) => [...ownedPorts(roots, sys).keys()];

test("a process below the command is the command's; another is not, and a loop ends", () => {
	const table = rows(...base);
	const of = (pid) => rootOf(pid, new Set([200]), table);
	assert.equal(of(220), 200);
	assert.equal(of(200), 200);
	for (const pid of [300, 100, 400, 999]) assert.equal(of(pid), undefined);
});

test("a port taken by another program between two looks is no longer the conversation's", () => {
	const roots = rootsOf(200);
	assert.deepEqual(ports(roots, system({ 5173: [220] })), [5173]);
	assert.deepEqual(ports(roots, system({ 5173: [300] })), []);
	// shared with another program: not all of its listeners are the conversation's
	assert.deepEqual(ports(roots, system({ 5173: [220, 300] })), []);
	// a child that detached
	assert.deepEqual(ports(roots, system({ 5173: [220] }, [...base.filter(([pid]) => pid !== 220), [220, 1]])), []);
});

test("a reused process number is not the command", () => {
	const roots = rootsOf(200);
	assert.deepEqual(ports(roots, system({ 5173: [220] })), [5173]);
	const reused = base.map((row) => (row[0] === 200 ? [200, 100, "Tue"] : row));
	assert.deepEqual(ports(roots, system({ 5173: [220] }, reused)), [], "the same number with another start time");
	const late = rootsOf(200);
	assert.deepEqual(ports(late, system({ 5173: [220] }, base.filter(([pid]) => pid !== 200))), []);
	assert.deepEqual(ports(late, system({ 5173: [220] })), [], "gone once is gone for good");
});

test("a conversation with no command owns nothing, and a command that ended is dropped", () => {
	const roots = rootsOf(200);
	roots.set([]);
	assert.deepEqual(ports(roots, system({ 5173: [220] })), []);
	assert.deepEqual(ports(rootsOf(300), system({ 5173: [220] })), []);
});

test("the system names this process as the listener of a port it opened", async () => {
	const server = createServer().listen(0, "127.0.0.1");
	await new Promise((ok) => server.once("listening", ok));
	const { port } = server.address();
	try {
		const now = await readSystem();
		assert.deepEqual([...now.listeners.get(port)], [process.pid]);
		assert.ok(ports(rootsOf(process.pid), now).includes(port));
		assert.ok(ports(rootsOf(process.ppid), now).includes(port));
		assert.ok(!ports(rootsOf(999_999), now).includes(port));
	} finally {
		server.close();
	}
	assert.ok(!(await readSystem()).listeners.has(port));
});
