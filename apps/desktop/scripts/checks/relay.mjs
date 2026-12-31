// The app names Kiso's relay to its host (ADR-0074 § 5); a relay the person named, or an empty one, wins.
import assert from "node:assert/strict";
import { test } from "node:test";
import { RELAY, withRelay } from "../../dist/relay.js";

test("the host gets Kiso's relay when the person named none", () => {
	assert.equal(RELAY, "https://relay.kiso.work");
	assert.deepEqual(withRelay({ PATH: "/usr/bin" }), { PATH: "/usr/bin", KISO_PUSH_RELAY: RELAY });
});

test("a relay the person named is kept, and an empty one keeps notices off", () => {
	assert.equal(withRelay({ KISO_PUSH_RELAY: "https://relay.example" })["KISO_PUSH_RELAY"], "https://relay.example");
	assert.equal(withRelay({ KISO_PUSH_RELAY: "" })["KISO_PUSH_RELAY"], "");
});

test("the environment given is not changed", () => {
	const env = Object.freeze({ PATH: "/usr/bin" });
	withRelay(env);
	assert.deepEqual(env, { PATH: "/usr/bin" });
});
