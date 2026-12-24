// The remote address (ADR-0066): `--remote` with one name and one login, a proxy on this machine in front. Each lock refuses alone, with
// all the others right; a device is paired by a link that works once; nothing it can ask for tells a secret or opens a preview; with the
// flag unset none of this exists. No Chrome, and no real tailscale: `proxy` does to a request what its source says `tailscale serve` does.
import { spawnSync } from "node:child_process";
import { createServer, request } from "node:http";
import { networkInterfaces } from "node:os";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launch, scratch, checker, waitUntil } from "./lib.mjs";
import { Auth } from "../../dist/main/auth.js";
import { parseRemote } from "../../dist/main/remote.js";

const { check, verdict } = checker("remote");
const cli = fileURLToPath(new URL("../../dist/main/headless.js", import.meta.url));
const NAME = "desk.tail0000.ts.net";
const AT = `https://${NAME}`;
const LOGIN = "person@github";
const flags = ["--remote", AT, "--remote-user", LOGIN];
// the Work's folder holds the kiso home, as a home folder does: its secrets are one path away
const workspace = scratch("re-ws");
const data = join(workspace, "kiso-home");
mkdirSync(data);
writeFileSync(join(workspace, "page.html"), "<p>page</p>");
const previewLog = join(scratch("re-log"), "previews");
const say = (text, ms = 0) => ({ events: [{ type: "delay", ms }, { type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
const host = await launch({ data, workspace, args: flags, env: { KISO_WEB_PREVIEW_LOG: previewLog, KISO_WEB_PICKER: "/usr/bin/false" }, fauxScript: [say("one"), say("two", 1500), say("three"), say("four")] });
process.on("exit", () => host.child.kill("SIGTERM"));
const state = "/v1/sessions/s/state";

/** One request, every header as given (Host too). `port`: the host's own, or the proxy's. */
const ask = (path, headers = {}, body, { name = "127.0.0.1", port = host.port, method = body === undefined ? "GET" : "POST" } = {}) =>
	new Promise((resolve, reject) => {
		const req = request({ host: name, port, path, method, headers }, (res) => {
			let text = "";
			const done = () => resolve({ status: res.statusCode, text, headers: res.headers, json: () => JSON.parse(text) });
			// a stream that was let in never ends: its status is the answer
			if (String(res.headers["content-type"]).startsWith("text/event-stream")) return done(), req.destroy();
			res.on("data", (d) => (text += d)).on("end", done);
		});
		req.on("error", reject).end(body === undefined ? undefined : JSON.stringify(body));
	});
/** As `tailscale serve` (its source, ipnlocal/serve.go): what a client wrote in these headers is dropped, its Host is passed on as it came. */
let peer = { login: LOGIN };
const proxy = createServer((req, res) => {
	const headers = Object.fromEntries(Object.entries(req.headers).filter(([n]) => !/^(tailscale-|x-forwarded|forwarded$)/.test(n)));
	Object.assign(headers, { "x-forwarded-host": req.headers.host, "x-forwarded-proto": "https", "x-forwarded-for": "100.64.0.9" }, peer.funnel ? { "tailscale-funnel-request": "?1" } : peer.login ? { "tailscale-user-login": peer.login } : {});
	const out = request({ host: "127.0.0.1", port: host.port, path: req.url, method: req.method, headers }, (r) => (res.writeHead(r.statusCode, r.headers), r.pipe(res), r.on("error", () => res.destroy()).on("close", () => res.destroy())));
	out.on("error", () => res.destroy());
	res.on("close", () => out.destroy());
	req.pipe(out);
}).listen(0, "127.0.0.1");
await new Promise((r) => proxy.once("listening", r));
const via = { port: proxy.address().port };
const through = (path, headers, body, o) => ask(path, { host: NAME, ...headers }, body, { ...via, ...o });

// this computer's page signs in and makes the link; a device opens it
const here = { host: `127.0.0.1:${host.port}` };
const cookieOf = (r) => (r.headers["set-cookie"]?.[0] ?? "").split(";")[0];
const desk = { ...here, cookie: cookieOf(await ask("/auth/connect", { ...here, origin: host.origin }, { code: new URL(host.connect).hash.slice(3) })) };
const link = async () => (await ask("/desk/devices", desk, { pair: true })).json().link;
const pair = (code, headers = {}) => through("/auth/connect", { origin: AT, "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Version/18.0 Mobile/15E148 Safari/604.1", ...headers }, { code });
const made = await link();
check(made.startsWith(`${AT}/#c=`) && host.pair.startsWith(`${AT}/#c=`) && made !== host.pair, "a signed-in page here makes a link, and the command prints one: the code is in the fragment");
const code = made.split("#c=")[1];
const paired = await pair(code);
check(paired.status === 200 && /^__Host-kiso_web=[\w-]{43}; Secure; HttpOnly; SameSite=Strict; Path=\/; Max-Age=2592000$/.test(paired.headers["set-cookie"][0]), "a device trades it for a cookie of its own: Secure, HttpOnly, SameSite=Strict, this host only, 30 days");
const phone = { cookie: cookieOf(paired) };
const right = { host: NAME, "tailscale-user-login": LOGIN, "x-forwarded-proto": "https", origin: AT, ...phone };
check((await ask(state, right)).status === 200 && (await through(state, phone)).status === 200, "with everything right it is served, straight and through the proxy");

// each lock alone: everything else is right
const { cookie: _c, ...noCookie } = right;
const { "tailscale-user-login": _l, ...noLogin } = right;
const { "x-forwarded-proto": _p, ...noProto } = right;
const alone = [
	["no cookie", noCookie, 401],
	["a wrong cookie", { ...right, cookie: `${phone.cookie}x` }, 401],
	["this computer's cookie, under either name", { ...right, cookie: `${desk.cookie}; __Host-kiso_web=${desk.cookie.split("=")[1]}` }, 401],
	["a request another site made", { ...right, "sec-fetch-site": "cross-site" }, 401],
	["no tailnet login (a tagged device)", noLogin, 403],
	["another login", { ...right, "tailscale-user-login": "other@github" }, 403],
	["two logins", { ...right, "tailscale-user-login": [LOGIN, "other@github"] }, 403],
	["the public-funnel mark", { ...right, "tailscale-funnel-request": "?1" }, 403],
	["the scripts' token beside the cookie", { ...right, authorization: `Bearer ${host.token}` }, 403],
	["the scripts' token for the cookie", { ...noCookie, authorization: `Bearer ${host.token}` }, 403],
	["another Host", { ...right, host: "other.tail0000.ts.net" }, 403],
	["another Origin", { ...right, origin: "https://other.tail0000.ts.net" }, 403],
	["this computer's Origin", { ...right, origin: host.origin }, 403],
	["plain http at the proxy", noProto, 403],
];
const routes = [state, "/v1/sessions/s/events", "/desk/settings", "/w/none/v1/sessions/s/state"];
for (const [label, headers, want] of alone) {
	const got = [];
	for (const path of routes) got.push((await ask(path, headers)).status);
	got.push((await ask("/v1/sessions/s/run", headers, { input: "x" })).status);
	check(got.every((s) => s === want), `${want} ${label}, all else right: snapshot, stream, desk, another folder, run (${got})`);
}
// the repository's memory notes (ADR-0065): a device may list, edit and delete them as it may run a shell, and nobody with a lock missing may
const notes = (await through("/desk/memory", phone)).json().folder;
const note = (text) => `---\ntype: pointer\n---\n${text}\n`;
mkdirSync(notes, { recursive: true });
for (const f of ["a.md", "b.md"]) writeFileSync(join(notes, f), note("old"));
const edits = [undefined, { save: "a.md", text: note("new"), was: note("old") }, { forget: "b.md" }];
const kept = [];
for (const [, headers, want] of alone) for (const body of edits) kept.push((await ask("/desk/memory", headers, body)).status === want);
check(kept.every(Boolean) && ["a.md", "b.md"].every((f) => readFileSync(join(notes, f), "utf8") === note("old")), `the memory notes: to list, edit and delete, each lock refuses alone and no note is touched (${kept.length} asked)`);
const did = [];
for (const body of edits) did.push((await through("/desk/memory", body === undefined ? phone : { ...phone, origin: AT }, body)).status);
check(did.join() === "200,200,200" && readFileSync(join(notes, "a.md"), "utf8") === note("new") && !existsSync(join(notes, "b.md")), `with the device's own cookie all three are done (${did})`);
// Send now's move to the background (a person's running command): each lock refuses alone; with the device's cookie it is reached
const moves = [];
for (const [, headers, want] of alone) moves.push((await ask("/desk/background", headers, { session: "none" })).status === want);
check(moves.every(Boolean) && (await through("/desk/background", { ...phone, origin: AT }, { session: "none" })).status === 404, `the move to the background: each lock refuses alone; the device itself reaches it (a session not there: 404)`);
const open = [];
for (const [, headers, want] of alone.filter(([, , w]) => w === 403)) for (const path of ["/", "/auth/status"]) open.push((await ask(path, headers)).status === want);
check(open.every(Boolean), "the doors that need no sign-in (the page, the status) refuse the same 403 ones");
// a device writes this computer's Host: the proxy passes it on. Even with this computer's own cookie, or the token, it is refused
const posing = [];
for (const h of [here, { host: `localhost:${host.port}` }]) for (const extra of [{ cookie: desk.cookie }, { authorization: `Bearer ${host.token}` }]) posing.push((await ask(state, { ...h, ...extra }, undefined, via)).status);
check(posing.join() === "403,403,403,403" && (await ask(state, desk)).status === 200, `a device that writes Host: 127.0.0.1 through the proxy is not this computer (${posing})`);
peer = { funnel: true };
check((await through(state, phone)).status === 403 && (await through(state, { ...phone, "tailscale-user-login": LOGIN })).status === 403, "public traffic with the cookie, the login written by the client: refused");
peer = { login: LOGIN };

// pairing: once, two minutes, for that address, from this computer only
check((await pair(code)).status === 401 && (await pair("made-up")).status === 401, "the code works once; a made-up one not at all");
const forDesk = (await ask("/auth/code", { ...here, authorization: `Bearer ${host.token}` }, {})).json().code;
check((await pair(forDesk)).status === 401 && (await ask("/auth/connect", { ...here, origin: host.origin }, { code: (await link()).split("#c=")[1] })).status === 401, "a code made for one address signs nobody in at the other");
check((await ask(state, { ...here, cookie: `kiso_web_${host.port}=${phone.cookie.split("=")[1]}` })).status === 401, "a device's cookie is worth nothing on this computer");
check((await through("/desk/devices", phone, { pair: true })).status === 403 && (await through("/auth/code", phone, {})).status === 401 && (await ask("/desk/devices", here, { pair: true })).status === 401, "a device makes no link, and neither does a page that is not signed in");
const clock = new Auth(scratch("re-clock"), 1, parseRemote(AT, LOGIN));
const now = Date.now;
const aged = async (ms) => { const c = clock.code(AT); Date.now = () => now() + ms; try { return await clock.connect(c, { headers: { host: NAME } }); } finally { Date.now = now; } };
check((await aged(119_000)) !== null && (await aged(121_000)) === null, "a code is good for two minutes: at 119 s yes, at 121 s no");

// a device is listed, followed live, and revoked like any other
const devices = async (who = desk) => (await ask("/desk/devices", who)).json().devices;
const listed = await devices();
check(listed.length === 2 && listed[0].name === "Safari on iPhone" && listed[0].at === AT && listed[1].at === undefined, "the device is in the list, with its address");
const s = { text: "", open: false };
const follow = request({ host: "127.0.0.1", port: via.port, path: "/v1/sessions/s/events", headers: { host: NAME, ...phone } }, (res) => ((s.open = res.statusCode === 200), res.on("data", (d) => (s.text += d)).on("close", () => (s.open = false)).on("error", () => {})));
follow.on("error", () => (s.open = false)).end();
await waitUntil(() => s.open, 5_000, 20);
check((await through("/v1/sessions/s/run", { ...phone, origin: AT }, { input: "go" })).status === 202 && (await waitUntil(() => s.text.includes("event: terminal"), 10_000, 20)), "through the proxy a device starts a run and follows it");
const zipped = [];
for (const [who, o] of [[{ host: NAME, ...phone }, via], [desk, {}]]) zipped.push((await ask("/v1/sessions/s/events", { ...who, "accept-encoding": "gzip" }, undefined, o)).headers["content-encoding"] ?? "plain");
check(zipped.join() === "gzip,plain", `a device's stream is compressed, this computer's is not (${zipped})`);
check((await ask("/desk/devices", desk, { revoke: listed[0].id })).status === 200 && (await waitUntil(() => !s.open, 5_000, 20)) && (await through(state, phone)).status === 401 && (await ask(state, desk)).status === 200, "signed out from this computer: its stream ends, its next request is 401, this computer's page stands");
const again = { cookie: cookieOf(await pair((await link()).split("#c=")[1])) };
const file = join(data, "web.json");
const edit = (age) => writeFileSync(file, JSON.stringify({ sessions: JSON.parse(readFileSync(file, "utf8")).sessions.map((x) => ({ ...x, createdAt: Date.now() - age * 86_400_000 })) }));
edit(29);
const month = [(await through(state, again)).status, (await ask(state, desk)).status];
edit(31);
month.push((await through(state, again)).status, (await ask(state, desk)).status);
check(month.join() === "200,200,401,200", `a device signs in again after 30 days, this computer's browser does not (${month})`);
const third = { cookie: cookieOf(await pair((await link()).split("#c=")[1])) };

// what it may not open, and what nothing tells it
const refused = [];
for (const [path, body] of [["/desk/login", { profile: "x", key: "k" }], ["/desk/pick-folder", {}], ["/desk/env-open", {}], ["/desk/output-open", { path: "page.html", door: "open" }], ["/desk/preview", { path: "page.html" }], ["/desk/preview-close", {}]]) refused.push((await through(path, { ...third, origin: AT }, body)).status);
check(refused.every((r) => r === 403), `a key, a window or an app opened here, a preview: refused (${refused})`);
// the tiers are a device's to choose, full access too (the owner, 2026-12-14); with any lock missing nobody sets one
const tierOf = async (who, path = "/desk/settings") => (await ask(path, who)).json();
const unset = [];
for (const [, headers, want] of alone) unset.push((await ask("/desk/settings", { ...headers, ...(headers.cookie === phone.cookie ? third : {}) }, { mode: "full-access" })).status === want);
const offered = [(await through("/desk/settings", third)).json(), await tierOf(desk)];
check(unset.every(Boolean) && offered.every((x) => x.mode === "default") && JSON.stringify(offered[0]) === JSON.stringify(offered[1]) && offered[0].modes.some((m) => m.value === "full-access"), `a device is offered what this computer is, full access included; with any lock missing it is not set (${unset.length} asked)`);
const set = [];
for (const mode of ["plan", "accept-edits", "full-access"]) for (const session of [undefined, "s"]) {
	const r = await through("/desk/settings", { ...third, origin: AT }, { mode, ...(session === undefined ? {} : { session }) });
	set.push(r.status === 200 && (await tierOf(desk, session === undefined ? undefined : "/desk/settings?session=s")).mode === mode);
}
check(set.every(Boolean), "a device sets every tier, for new Works and for one Work, and this computer's page reads it");
for (const session of [undefined, "s"]) await ask("/desk/settings", { ...desk, origin: host.origin }, { mode: "default", ...(session === undefined ? {} : { session }) });
const preview = new URL((await ask("/desk/preview", desk, { path: "page.html" })).json().url);
const asked = [];
for (const headers of [{ host: NAME, ...third }, { host: preview.host, ...third }]) asked.push((await ask("/page.html", headers, undefined, via)).status);
check((await ask("/page.html", { host: preview.host }, undefined, { name: preview.hostname, port: Number(preview.port) })).status === 200 && (await ask("/page.html", { host: NAME }, undefined, { name: preview.hostname, port: Number(preview.port) })).status === 403 && asked.join() === "404,403", `a preview open on this computer: served here, not through the remote address, by its name or by its port's (${asked})`);
check(/frame-src 'none'/.test((await through("/", {})).headers["content-security-policy"]), "the page served there frames nothing of the device's own localhost");
const hashes = JSON.parse(readFileSync(file, "utf8")).sessions.map((x) => x.hash);
const record = `kiso-home/web-host-${host.port}.json`;
const secrets = [host.token, ...hashes, ...[desk, again, third].map((x) => x.cookie.split("=")[1])];
check(existsSync(join(workspace, record)) && readFileSync(join(workspace, record), "utf8").includes(host.token), "(the token's file is in the Work's folder, where a careless door would find it)");
symlinkSync(join(workspace, record), join(notes, "linked.md")); // a note that is a link to the token's file
const said = [];
for (const path of ["/", "/auth/status", state, "/v1/sessions/s", "/v1/sessions/s/replay", "/desk/settings", "/desk/devices", "/desk/memory", "/desk/history", "/desk/env?session=s", "/desk/context?session=s", "/desk/git", "/desk/at-files?session=s", "/desk/recent", "/desk/dirs", "/desk/update", "/desk/notices", "/desk/fs/tree", "/desk/fs/tree?path=kiso-home", "/desk/fs/file?path=kiso-home/web.json", `/desk/fs/file?path=${record}`, `/${record}`, "/..%2fweb.json"]) {
	const r = await through(path, third);
	said.push([path, secrets.some((x) => (r.text + JSON.stringify(r.headers)).includes(x)), r.status]);
}
check(said.every(([, told]) => !told) && said.filter(([p]) => /file\?path|kiso-home/.test(p)).every(([, , st]) => st >= 400), `no door tells a device the token, a cookie or a hash (${said.length} asked; ${said.filter(([, t]) => t).map(([p]) => p)})`);

const wrong = [];
for (let i = 0; i < 10; i++) wrong.push((await pair(`no-${i}`)).status);
check(wrong.includes(429) && (await pair((await link()).split("#c=")[1])).status === 429 && (await through(state, third)).status === 200 && (await ask("/auth/connect", { ...here, origin: host.origin }, { code: (await ask("/auth/code", { ...here, authorization: `Bearer ${host.token}` }, {})).json().code })).status === 200, "after ten wrong codes in two minutes the remote address takes none; a signed-in device and this computer go on");
const other = Object.values(networkInterfaces()).flat().find((n) => n !== undefined && n.family === "IPv4" && !n.internal)?.address;
if (other !== undefined) check(await fetch(`http://${other}:${host.port}/`, { signal: AbortSignal.timeout(2_000) }).then(() => false, () => true), "still 127.0.0.1 only: nothing answers on the machine's other address");
const env = { ...process.env, KISO_HOME: data, KISO_WEB_DATA: data };
const run = (...args) => spawnSync(process.execPath, [cli, "--no-open", ...args], { env, encoding: "utf8", timeout: 20_000 });
const second = run("--port", String(host.port), ...flags);
check(second.status === 1 && /already running/.test(second.stderr), "--remote for a host already running: an error, not a silent start without it");
run("--revoke-sessions");
check((await through(state, third)).status === 401 && (await ask(state, desk)).status === 401, "--revoke-sessions signs the devices out too");
const bad = [["--remote", AT], ["--remote-user", LOGIN], ["--remote", "--remote-user", LOGIN], ...["http://desk.tail0000.ts.net", "https://*.ts.net/x", "https://example.com", "https://desk.tail0000.ts.net.evil.example", "https://127.0.0.1", "0.0.0.0", `${AT}/path`, `${AT}?q`, `https://a:b@${NAME}`].map((a) => ["--remote", a, "--remote-user", LOGIN])].map((args) => run("--port", "0", ...args).status);
check(bad.every((x) => x === 1), `an address that is not one https name on a tailnet, or no login: nothing starts (${bad})`);
host.child.kill("SIGTERM");
proxy.close();

// the flag unset: no remote address, whatever the headers say
const off = await launch({ data: scratch("re-off"), workspace, fauxScript: [] });
const o = { port: off.port };
const own = { host: `127.0.0.1:${off.port}`, authorization: `Bearer ${off.token}` };
check((await ask("/", { ...right }, undefined, o)).status === 403 && (await ask("/desk/devices", own, { pair: true }, o)).status === 404 && JSON.stringify((await ask("/desk/devices", own, undefined, o)).json()) === '{"devices":[]}' && off.pair === undefined, "with the flag unset the name is an unknown Host and no link can be made");
const marked = { ...own, "tailscale-funnel-request": "?1", "tailscale-user-login": LOGIN, "x-forwarded-proto": "https", "x-forwarded-host": NAME };
const plain = [await ask(state, own, undefined, o), await ask(state, marked, undefined, o)];
check(plain[0].status === 200 && plain[0].text === plain[1].text, "and the proxy's headers mean nothing: the token on this computer is served as before");
off.child.kill("SIGTERM");
verdict();
