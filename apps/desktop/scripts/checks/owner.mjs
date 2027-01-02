// Server ownership (packages/browser/src/owner.ts): a port is a conversation's when all of its listeners descend from commands it runs.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { after, before, test } from "node:test";
import { leftBy, leftIn, ownedPorts, readSystem, rootOf, Roots, systemOf } from "../../../../packages/browser/dist/owner.js";
import { setNames } from "../../../../packages/browser/dist/names.js";
import { KISO } from "../../dist/browser/names.js";

// the names the app sets (main.ts, host-process.ts), before anything says a sentence
setNames(KISO);

// A machine where nothing else listens is one that did not answer (readSystem): kiso's host always does, and here this stands for it.
const always = createServer();
before(() => new Promise((ok) => always.listen(0, "127.0.0.1", ok)));
after(() => always.close());

const rows = (...list) => new Map(list.map(([pid, ppid, started = "Mon"]) => [pid, { pid, ppid, started }]));
const base = [[1, 0], [100, 1], [200, 100], [210, 200], [220, 210], [300, 1], [400, 401], [401, 400]];
const system = (listeners, list = base) => ({ listeners: new Map(Object.entries(listeners).map(([port, pids]) => [Number(port), new Set(pids)])), processes: rows(...list) });
const rootsOf = (...pids) => {
	const roots = new Roots();
	roots.set(pids.map((pid) => (typeof pid === "number" ? { pid } : pid)));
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

test("what an ended command left is its group's, by number and start time", () => {
	const table = " 220   200 Mon Jan  5 10:00:00 2026 \n 230   230 Mon Jan  5 10:00:00 2026\n 300     1 Mon Jan  5 09:00:00 2026\n";
	assert.deepEqual(leftIn(200, table), [{ pid: 220, started: "Mon Jan  5 10:00:00 2026" }]);
	// a process of the group's own number: the number was taken again
	assert.deepEqual(leftIn(200, `${table} 200   200 Tue Jan  6 10:00:00 2026\n`), []);
	assert.deepEqual(leftIn(999, table), []);
	const left = rootsOf({ pid: 220, started: "Mon" });
	const orphan = [...base.filter(([pid]) => pid !== 220 && pid !== 200), [220, 1], [221, 220]];
	assert.deepEqual(ports(left, system({ 5173: [220], 5174: [221] }, orphan)), [5173, 5174], "it and what it runs");
	const again = rootsOf({ pid: 220, started: "Sun" });
	assert.deepEqual(ports(again, system({ 5173: [220] }, orphan)), [], "another process with its number is not it, from the first look on");
});

test("the system says what a real command left, with the same start time as the process table's", async () => {
	const shell = spawn("sleep 30 >/dev/null 2>&1 & echo $!", { shell: true, detached: true, stdio: ["ignore", "pipe", "ignore"] });
	const child = Number(String((await once(shell.stdout, "data"))[0]));
	if (shell.exitCode === null) await once(shell, "exit");
	try {
		const left = await leftBy(shell.pid);
		assert.deepEqual(left.map((c) => c.pid), [child]);
		assert.equal((await readSystem()).processes.get(child).started, left[0].started);
	} finally {
		process.kill(child, "SIGKILL");
	}
});

test("no listener at all, or no process, is a question that failed", () => {
	const table = "  10     1 Mon Jan  5 10:00:00 2026\n";
	assert.deepEqual([...systemOf("p10\nn127.0.0.1:80\n", table).listeners.keys()], [80]);
	assert.equal(systemOf("", table), null);
	assert.equal(systemOf("p10\nn127.0.0.1:80\n", ""), null);
});

test("a look at the system from before a command started says nothing of it", () => {
	const roots = new Roots();
	const earlier = base.filter(([pid]) => pid !== 200 && pid !== 210 && pid !== 220);
	roots.set([{ pid: 200 }], 4);
	assert.deepEqual([...ownedPorts(roots, system({ 5173: [300] }, earlier), 4).keys()], []);
	assert.deepEqual([...ownedPorts(roots, system({ 5173: [220] }), 5).keys()], [5173], "it is not taken for gone");
});
