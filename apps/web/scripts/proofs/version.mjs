// An upgrade under a running host (findings #52 and #53): the host tells the release it runs and the one in its package folder now, read
// for each answer; the page decides from the two what is left to do. A refusal is told in words, never as a status. No Chrome.
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
import { checker, installedCopy, launch, scratch, waitUntil } from "./lib.mjs";
import { apart, ready } from "../../dist/shared/update.js";
import { said, worded } from "../../dist/renderer/state/said.js";

const { check, verdict } = checker("version");
const pkg = installedCopy();
const V = pkg.version;
let latest = "99.0.0";
const registry = createServer((_, res) => res.end(JSON.stringify({ latest }))).listen(0, "127.0.0.1");
await new Promise((r) => registry.once("listening", r));
const env = { KISO_UPDATE_ENDPOINT: `http://127.0.0.1:${registry.address().port}/`, KISO_NO_UPDATE_CHECK: "0" };
const data = scratch("ver-data");
const start = () => launch({ data, workspace: scratch("ver-ws"), env, pkg });
let host = await start();
process.on("exit", () => host.child.kill("SIGTERM"));
const update = async (body) => {
	const r = await fetch(`${host.origin}/desk/update`, { headers: { authorization: `Bearer ${host.token}` }, ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) });
	return r.status === 200 ? r.json() : { status: r.status };
};
const pageText = async () => fetch(`${host.origin}${/src="(\/assets\/[^"]+\.js)"/.exec(await (await fetch(host.origin)).text())[1]}`).then((r) => r.text());

await waitUntil(async () => (await update()).latest === latest);
let u = await update();
check(u.current === V && u.installed === V && u.newer, "nothing installed since the start: running and installed are one release");
check(ready(u, V) === null, "the newer release is not installed: the card tells how to install it");
check((await pageText()).includes(V) && apart(V, u.current) === null, "the page carries the release it was built for, and it is the host's: no line");

pkg.install("99.0.0");
u = await update();
check(u.current === V && u.installed === "99.0.0" && u.newer, "upgraded on disk: the next answer tells it, and the host is still the release it was");
check(ready(u, V) === "99.0.0", "a page open since before: the release is installed, only the restart is left");
check((await pageText()).includes("99.0.0") && apart("99.0.0", u.current) === "restart", "a page loaded now is the new release, and knows its host is not");
const { installed: _, ...older } = u;
check(ready(older, "99.0.0") === "99.0.0" && ready(older, V) === null, "a host that does not tell what is installed: the page's own release does");
latest = "99.1.0";
check(ready(await update({ check: true }), "99.0.0") === null, "a release newer than the installed one: the install is named again");
writeFileSync(pkg.json, '{ "version": "99.');
u = await update();
check(u.current === V && u.installed === null, "package.json half written: not known, and the host answers");

pkg.install("99.0.0");
host.child.kill("SIGTERM");
await new Promise((r) => host.child.once("exit", r));
host = await start();
u = await update();
check(u.current === "99.0.0" && u.installed === "99.0.0" && apart("99.0.0", u.current) === null, "restarted: one release again");
check(apart(V, u.current) === "reload", "a page still open from before the restart is the older one: a reload, not a restart");

const missing = await fetch(`${host.origin}/desk/no-such-door`, { headers: { authorization: `Bearer ${host.token}` } });
check(missing.status === 404 && /^The kiso web that is running/.test(said(404, (await missing.json()).message)), "a door the host does not have: a sentence");
const { createClient } = await import("@vincemakes/kiso-client");
const old = createClient({ baseUrl: `${host.origin}/w/no-such-folder/v1/sessions`, fetch: worded, headers: () => ({ authorization: `Bearer ${host.token}` }) });
const refused = await old.session("s").run("x").catch((e) => e);
check(refused.status === 404 && refused.message === said(404), "the session client on a door the host does not have: the same sentence under the composer");
check(/\w+ \w+/.test(said(500)) && said(409, "in words") === "in words", "any other refusal: the host's words, else a sentence");
registry.close();
host.child.kill("SIGTERM");
verdict();
