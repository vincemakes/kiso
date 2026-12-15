// ADR-0067: a Work's title whose write is refused (the name file's lock held by another process past the 3 s wait) is skipped, never
// an unhandled rejection that ends the host; the title is asked again when a later run settles. The proof takes the lock itself, as
// the runtime does (a directory naming a live pid: this process), right after the first run's own last write (its summary), so the
// title asked when that run settles is the only write that meets it; it lets the lock go 6 s later.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, clientFor, launch, scratch, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("title-busy");
const say = (ms, text) => ({ events: [{ type: "delay", ms }, { type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
const [data, workspace] = [scratch("tb-data"), scratch("tb-ws")];
const h = await launch({ data, workspace, fauxScript: [say(500, "Done."), say(1500, "Ledger fix"), say(0, "Done again."), say(0, "Ledger fix")], env: { KISO_AUTO_TITLE: "on" } });
const dir = () => join(data, "projects", readdirSync(join(data, "projects"))[0]);
const meta = () => { try { return JSON.parse(readFileSync(join(dir(), "tb.meta.json"), "utf8")); } catch { return {}; } };
const requests = () => { try { return readFileSync(join(dir(), "traces", "tb.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((l) => l.kind === "request").map((l) => l.purpose ?? "run"); } catch { return []; } };
const alive = () => h.child.exitCode === null && h.child.signalCode === null;
const tb = clientFor(h).session("tb");
await tb.run("the ledger subtracts wrong, fix it");
await waitUntil(async () => meta().summary?.state === "completed", 10_000, 10);
const lock = join(dir(), "tb.meta.json.lock");
// the host may be inside a write of its own this instant: take the lock as soon as it is free
for (const end = Date.now() + 5_000; ; await new Promise((r) => setTimeout(r, 2))) {
	try {
		mkdirSync(lock);
		break;
	} catch (e) {
		if (e.code !== "EEXIST" || Date.now() > end) throw e;
	}
}
writeFileSync(join(lock, "owner"), String(process.pid));
const lockedAt = Date.now();
setTimeout(() => rmSync(lock, { recursive: true, force: true }), 6_000);
check(await waitUntil(async () => requests().includes("title"), 10_000), `the title was asked when the run settled, while the lock was held (requests: ${requests().join()})`);
await new Promise((r) => setTimeout(r, Math.max(0, lockedAt + 5_700 - Date.now()))); // the 3 s wait has run out; the lock goes at 6 s
check(alive(), "the host is still running after the title's write was refused");
check(meta().name === undefined, "the refused title was not written");
await waitUntil(async () => !existsSync(lock), 5_000);
if (!alive()) {
	verdict();
	process.exit(1);
}
await tb.run("and add a test");
check(await waitUntil(async () => !(await tb.state()).running && meta().summary?.turns === 2, 15_000), "the next run carried on to its end");
check(await waitUntil(async () => meta().name === "Ledger fix", 15_000), "the title was asked again when that run settled, and written");
check(alive(), "the host is still running");
h.child.kill("SIGTERM");
verdict();
process.exit(process.exitCode ?? 0);
