// A Work whose log cannot be read: its row says so, and where its conversation would be the page says why and names the file, with no box
// to send from. Repaired, it is a conversation again, without a reload.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, clientFor, launchApp, scratch, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("unreadable-ui");
const say = { events: [{ type: "text_delta", text: "Done." }, { type: "stop", reason: "end_turn" }] };
const data = scratch("ur-data");
const app = await launchApp({ data, workspace: scratch("ur-ws"), env: { KISO_WEB_SESSION: "fine" }, fauxScript: [say, say] });
for (const id of ["fine", "hurt"]) { const s = clientFor(app.host()).session(id); await s.run(`Work ${id}`); await waitUntil(async () => !(await s.state()).running); }
const path = join(data, "projects", readdirSync(join(data, "projects"))[0], "hurt.jsonl");
const good = readFileSync(path, "utf8");
writeFileSync(path, good.split("\n").with(1, '{"broken":true}').join("\n"));
await app.restart();
await app.evaluate("location.reload()");
const row = "[data-work=hurt]";
check(await waitUntil(async () => (await app.text(row)) === "Cannot be read: hurt", 20_000), `the row says it cannot be read (${await app.text(row)})`);
await app.click(row);
check(await waitUntil(async () => (await app.count("[data-kind=unreadable]")) === 1), "its conversation's place says so too");
const told = await app.text("[data-kind=unreadable]");
check(told.includes("line 2 is not a session record") && told.includes(path) && (await app.count("textarea")) === 0, `why, which file, and no box to send from (${told})`);
await app.click("[data-work=fine]");
check(await waitUntil(async () => (await app.count("[data-turn]")) === 1 && (await app.count("textarea")) === 1 && (await app.count("[data-kind=unreadable]")) === 0), "another Work opens as ever");
await app.click(row);
await waitUntil(async () => (await app.count("[data-kind=unreadable]")) === 1);
writeFileSync(path, good);
check(await waitUntil(async () => (await app.count("[data-kind=unreadable]")) === 0 && (await app.text("[data-kind=me]")) === "Work hurt" && (await app.count("textarea")) === 1, 20_000), "repaired, it is a conversation again, without a reload");
await app.close();
verdict();
process.exit(process.exitCode ?? 0);
