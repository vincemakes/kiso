// Who may act in a model's tab, and its one queue (packages/browser/src/lease.ts): plan-desktop-browser-2026-12-20, section 5.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Lease, queued } from "../../../../packages/browser/dist/lease.js";
import { setNames } from "../../../../packages/browser/dist/names.js";
import { KISO } from "../../dist/browser/names.js";

// the names the app sets (main.ts, host-process.ts), before anything says a sentence
setNames(KISO);

const later = (ms) => new Promise((ok) => setTimeout(ok, ms));
/** a call that sends at once and ends when told */
function held() {
	let end;
	const ended = new Promise((ok) => (end = ok));
	const log = [];
	return { log, end: (v = "done") => end(v), call: async (sent) => (sent(), log.push("sent"), ended) };
}

test("the calls run one after the other, never two at once", async () => {
	const lease = new Lease();
	let now = 0;
	let most = 0;
	const call = (i) => async (sent) => (now++, (most = Math.max(most, now)), sent(), await later(5), now--, i);
	const all = await Promise.all([1, 2, 3, 4].map((i) => lease.run(call(i))));
	assert.equal(most, 1);
	assert.deepEqual(all.map((e) => e.value), [1, 2, 3, 4]);
});

test("taken over while a call waits in the queue: it is refused, and never runs", async () => {
	const lease = new Lease();
	const first = held();
	const one = lease.run(first.call);
	let ran = false;
	const two = lease.run(async (sent) => ((ran = true), sent(), "x"));
	await later(5);
	const taking = lease.take();
	assert.deepEqual(await two, { kind: "refused", why: "the person took over before it was sent" });
	first.end();
	await taking;
	assert.equal((await one).kind, "done");
	await later(5);
	assert.equal(ran, false);
	assert.equal(lease.holder, "human");
});

test("taken over before the running call sent anything: it sends nothing", async () => {
	const lease = new Lease();
	let gate;
	const opened = new Promise((ok) => (gate = ok));
	let input = 0;
	const one = lease.run(async (sent) => (await opened, sent(), input++, "clicked"));
	await later(5);
	await lease.take();
	gate();
	assert.deepEqual(await one, { kind: "refused", why: "the person took over before it was sent" });
	assert.equal(input, 0);
});

test("taken over while a sent call runs: waited for, and uncertain when it does not end in time", async () => {
	const lease = new Lease(30);
	const slow = held();
	const one = lease.run(slow.call);
	await later(5);
	const t0 = Date.now();
	await lease.take();
	assert.ok(Date.now() - t0 >= 25, "it waited");
	assert.deepEqual(await one, { kind: "uncertain" });
	// a late result: no second answer, and the lease stays the person's
	slow.end("late");
	await later(5);
	assert.equal(lease.holder, "human");
});

test("a sent call that ends within the wait stands, and says the person took over", async () => {
	const lease = new Lease(200);
	const quick = held();
	const one = lease.run(quick.call);
	await later(5);
	const taking = lease.take();
	setTimeout(() => quick.end({ text: "Clicked e4." }), 20);
	await taking;
	const ended = await one;
	assert.equal(ended.kind, "done");
	assert.equal(ended.taken, true);
	assert.equal(lease.holder, "human");
});

test("in the words for the model: uncertain is never said to have done nothing, and is not repeated", async () => {
	const lease = new Lease(20);
	let sends = 0;
	const reply = queued("t1", lease, async (sent) => (sent(), sends++, await later(500), { text: "Clicked." }));
	await later(5);
	await lease.take();
	const { text, error } = await reply;
	assert.equal(error, "failed");
	assert.match(text, /may have taken effect/);
	assert.match(text, /does not repeat it/);
	assert.equal(sends, 1);
});

test("while the person has it, a new call waits without running; given back it runs under a new id", async () => {
	const lease = new Lease();
	await lease.take();
	const before = lease.id;
	let ran = 0;
	const waiting = lease.run(async (sent) => (ran++, sent(), lease.id));
	await later(30);
	assert.equal(ran, 0, "nothing spent while waiting");
	lease.give();
	const ended = await waiting;
	assert.equal(ran, 1);
	assert.equal(ended.value, before + 1);
	assert.equal(lease.holder, "agent");
});

test("each change of hands raises the id", async () => {
	const lease = new Lease();
	const ids = [lease.id];
	await lease.take();
	ids.push(lease.id);
	lease.give();
	ids.push(lease.id);
	assert.deepEqual(ids, [1, 2, 3]);
	lease.give();
	assert.equal(lease.id, 3, "giving back what the model holds changes nothing");
});

test("the tab gone (closed, a detached debugger, quit): what waits is refused, what was sent is uncertain, and nothing runs after", async () => {
	const lease = new Lease();
	const sent = held();
	const one = lease.run(sent.call);
	const two = lease.run(async () => "never");
	await later(5);
	lease.end("the page lost its debugger");
	assert.deepEqual(await one, { kind: "uncertain" });
	assert.deepEqual(await two, { kind: "refused", why: "the page lost its debugger" });
	assert.deepEqual(await lease.run(async () => "never"), { kind: "refused", why: "the page lost its debugger" });
	const waiting = new Lease();
	await waiting.take();
	const held2 = waiting.run(async () => "never");
	waiting.end("the page was closed");
	assert.deepEqual(await held2, { kind: "refused", why: "the page was closed" }, "a call that waited for the person ends with the tab");
});

test("a call that throws after it sent is uncertain, before it sent is refused", async () => {
	const lease = new Lease();
	assert.deepEqual(await lease.run(async (sent) => (sent(), Promise.reject(new Error("x")))), { kind: "uncertain" });
	assert.deepEqual(await lease.run(async () => Promise.reject(new Error("no node"))), { kind: "refused", why: "it failed: no node" });
});

test("a call stopped while it waits (behind another, or for the person) leaves the queue at once and never runs", async () => {
	const lease = new Lease();
	const first = held();
	void lease.run(first.call);
	const stop = new AbortController();
	let ran = false;
	const queuedOne = lease.run(async (sent) => ((ran = true), sent(), "clicked"), stop.signal);
	stop.abort();
	assert.deepEqual(await queuedOne, { kind: "refused", why: "it was stopped before it was sent" });
	first.end();
	await later(5);
	assert.equal(ran, false);
	await lease.take();
	const stop2 = new AbortController();
	const waiting = lease.run(async () => ((ran = true), "x"), stop2.signal);
	const after = lease.run(async (sent) => (sent(), "next"));
	await later(5);
	stop2.abort();
	assert.equal((await waiting).kind, "refused");
	lease.give();
	assert.equal((await after).value, "next", "and what came after it still runs once the lease is back");
	assert.equal(ran, false);
});

test("an open or a look the person cut short says so: the page is open, or the look was not finished; never that nothing was done", async () => {
	for (const [reads, words] of [["open", /^Page t1 is open, and the person took it over before Kiso looked at it\. Look at t1 once they give it back\.$/], ["look", /^The look at t1 was cut short: the person took it over\./]]) {
		const lease = new Lease();
		// taken while it runs, and while another waits behind it
		const running = queued("t1", lease, async () => (await later(30), { text: "Page t1: ..." }), undefined, reads);
		const waiting = queued("t1", lease, async () => ({ text: "Page t1: ..." }), undefined, reads);
		await later(5);
		await lease.take();
		for (const reply of [await running, await waiting]) assert.match(reply.text, words, reads);
	}
	// an action is unchanged: nothing was done
	const lease = new Lease();
	const act = queued("t1", lease, async () => (await later(30), { text: "Clicked." }));
	await later(5);
	await lease.take();
	assert.match((await act).text, /^Nothing was done: the person took over before it was sent\./);
});

test("every change of holder is told; the end is not, since the tab's closing says it and a later word would bring the page back", async () => {
	const lease = new Lease();
	const told = [];
	lease.onChange = () => told.push(lease.holder);
	await lease.take();
	lease.give();
	lease.end("the page was closed");
	assert.deepEqual(told, ["transferring", "human", "agent"]);
});

test("while the person has the page the model's call waits, sending nothing; it ends on Stop, when the page closes, and at quit", async () => {
	for (const how of ["stop", "closed", "quit"]) {
		const lease = new Lease();
		await lease.take();
		const stop = new AbortController();
		let ran = false;
		const waiting = queued("t1", lease, async (sent) => ((ran = true), sent(), { text: "Clicked." }), stop.signal);
		await later(30);
		assert.equal(ran, false, `${how}: it waits`);
		if (how === "stop") stop.abort();
		else lease.end(how === "closed" ? "the page was closed" : "Kiso quit");
		const reply = await waiting;
		assert.equal(ran, false, how);
		assert.match(reply.text, how === "stop" ? /stopped before it was sent/ : how === "closed" ? /the page was closed/ : /Kiso quit/, how);
	}
	// given back, it goes, under a new lease: a snapshot of before is stale (acts.mjs)
	const lease = new Lease();
	await lease.take();
	const id = lease.id;
	const waiting = queued("t1", lease, async (sent) => (sent(), { text: "Clicked." }));
	lease.give();
	assert.equal((await waiting).text, "Clicked.");
	assert.ok(lease.id > id);
});

test("Stop holds back what is still on its way: once stopped, the next part of a call that has begun is never sent", async () => {
	const lease = new Lease();
	const stop = new AbortController();
	const parts = [];
	const ended = lease.run(async (sent) => {
		sent();
		parts.push("hover");
		stop.abort();
		await new Promise((ok) => setTimeout(ok, 10));
		sent();
		parts.push("press");
	}, stop.signal);
	await ended;
	assert.deepEqual(parts, ["hover"]);
});
