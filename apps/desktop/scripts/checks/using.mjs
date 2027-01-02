// Using a page the person allowed only to be looked at (packages/browser/src/using.ts): when it needs a yes of its own, and when that yes holds.
import assert from "node:assert/strict";
import { test } from "node:test";
import { askedOther, asksToUse, needsYes, yesFor } from "../../../../packages/browser/dist/using.js";
import { setNames } from "../../../../packages/browser/dist/names.js";
import { KISO } from "../../dist/browser/names.js";

// the names the app sets (main.ts, host-process.ts), before anything says a sentence
setNames(KISO);

const url = new URL("http://localhost:4000/form");
const system = (pids) => ({ listeners: new Map([[4000, new Set(pids)]]) });
const facts = (over = {}) => ({ full: false, own: false, allowed: new Set([4000]), using: new Map(), ...over });

test("a port the person allowed to be looked at needs a yes to be used; the conversation's own pages and Full access need none", () => {
	assert.equal(needsYes(facts(), url, system([71])), true, "allowed to be looked at only");
	assert.equal(needsYes(facts({ own: true }), url, system([71])), false, "a server of its own commands, or a file of its folder");
	assert.equal(needsYes(facts({ full: true }), url, system([71])), false, "Full access");
	assert.equal(needsYes(facts({ allowed: new Set() }), url, system([71])), false, "not allowed at all: the look's own check refuses it");
});

test("the yes holds for the processes that listened then: another owner of the port, or no answer of the system, asks again", () => {
	const yes = yesFor(facts(), url, system([72, 71]));
	assert.deepEqual(yes, { origin: "http://localhost:4000", port: 4000, listeners: "71,72" });
	const given = facts({ using: new Map([[yes.port, yes.listeners]]) });
	assert.equal(needsYes(given, url, system([71, 72])), false, "the same processes");
	assert.equal(needsYes(given, url, system([90])), true, "the port changed hands");
	assert.equal(needsYes(given, url, null), true, "nothing is proved without the system's answer");
});

test("clicking, typing and keys ask; scrolling and going back never do", () => {
	assert.deepEqual(["click", "type", "press", "scroll", "back", "look", undefined].map(asksToUse), [true, true, true, false, false, false, false]);
});

test("the yes is for who listened when the person was asked: another program on the port since is refused, and asked anew", () => {
	const now = { origin: "http://127.0.0.1:4000", port: 4000, listeners: "222" };
	assert.equal(askedOther(new Map([[4000, "222"]]), now), undefined);
	for (const asked of [new Map([[4000, "111"]]), new Map(), new Map([[5000, "222"]])]) assert.equal(askedOther(asked, now), "The program listening at http://127.0.0.1:4000 changed while the person was asked, so their yes is not for it. Nothing was done: act again to ask them anew.");
});
