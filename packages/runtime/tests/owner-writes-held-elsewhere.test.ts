/**
 * ADR-0067 rule 5: the sidecar fields that belong to the session's owner (the summary, the host's tool mark, the profile written with
 * the first event) are written only while this process holds the session's lock. A run whose first write is refused because another
 * live process holds the session used to write its row into that process's sidecar anyway, at the run's end. (A live foreign holder:
 * a child process, so the PTY pool.)
 */

import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFauxProvider } from "@vincemakes/kiso-evals";
import { createAgent, SessionStore } from "../src/index.js";

const children: ChildProcess[] = [];
afterEach(() => {
	for (const c of children.splice(0)) c.kill("SIGKILL");
});
const reply = () => createFauxProvider([{ events: [{ type: "text_delta", text: "ok" }, { type: "stop", reason: "end_turn" }] }]);

describe("ADR-0067 rule 5: owner writes need the lock", () => {
	it("a run refused by a live holder writes nothing into the sidecar", async () => {
		const root = mkdtempSync(join(tmpdir(), "kiso-owner-writes-"));
		const first = new SessionStore(root);
		const s1 = await createAgent({ model: "faux", store: first, tools: [], adapter: reply(), workspace: "/w" }).session({ id: "s" });
		for await (const _ of s1.run("fix the parser")) {
			/* drain */
		}
		await first.closeAll();

		const holder = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
		children.push(holder);
		const lock = join(root, "s.lock");
		writeFileSync(`${lock}.tmp`, JSON.stringify({ pid: holder.pid, token: "elsewhere" }));
		renameSync(`${lock}.tmp`, lock);
		const sidecar = join(root, "s.meta.json");
		const before = readFileSync(sidecar, "utf8");

		const second = new SessionStore(root);
		const s2 = await createAgent({ model: "faux", store: second, tools: [], adapter: reply(), workspace: "/w" }).session({ id: "s" });
		let refused: unknown = null;
		try {
			for await (const _ of s2.run("and the lexer")) {
				/* drain */
			}
		} catch (err) {
			refused = err;
		}
		expect(String(refused)).toMatch(/locked by another writer/);
		expect(readFileSync(sidecar, "utf8")).toBe(before);
		await second.closeAll();
	}, 30_000);
});
