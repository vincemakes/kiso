// Signed-in browsers (finding RS-1): each is listed and signed out on its own; a revoked or expired one keeps no open stream and starts
// no request, whether the page, the command or the clock ended it. No Chrome: each browser is a cookie, its streams raw requests.
import { spawn, spawnSync } from "node:child_process";
import { request } from "node:http";
import { networkInterfaces } from "node:os";
import { existsSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launch, clientFor, scratch, checker, waitUntil } from "./lib.mjs";
import { Auth, revokeSessions } from "../../dist/main/auth.js";

const { check, verdict } = checker("devices");
const cli = fileURLToPath(new URL("../../dist/main/headless.js", import.meta.url));
const data = scratch("dev-data");
const file = join(data, "web.json");
const web = () => JSON.parse(readFileSync(file, "utf8"));
const say = (text) => ({ events: [{ type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
const host = await launch({ data, workspace: scratch("dev-ws"), fauxScript: Array.from({ length: 8 }, (_, i) => say(`answer ${i}`)) });
const bearer = { authorization: `Bearer ${host.token}` };
const call = (path, headers = {}, body) => fetch(`${host.origin}${path}`, { method: body === undefined ? "GET" : "POST", headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const UA = {
	safari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
	chrome: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
	phone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
};
/** A browser signs in: its cookie. */
const signIn = async (ua) => {
	const { code } = await (await fetch(`${host.origin}/auth/code`, { method: "POST", headers: bearer })).json();
	const r = await call("/auth/connect", { origin: host.origin, "user-agent": ua }, { code });
	return { cookie: (r.headers.get("set-cookie") ?? "").split(";")[0], "user-agent": ua };
};
/** A stream of the Work "s": what it brought, and whether it still stands. */
const stream = async (headers) => {
	const s = { text: "", open: false };
	const req = request(`${host.origin}/v1/sessions/s/events`, { headers }, (res) => {
		s.open = res.statusCode === 200;
		res.on("data", (d) => (s.text += d)).on("close", () => (s.open = false)).on("error", () => {});
	});
	req.on("error", () => (s.open = false)).end();
	await waitUntil(() => s.open, 5_000, 20);
	return s;
};
const scripts = clientFor(host).session("s");
const runs = () => (call("/v1/sessions/s/state", bearer).then((r) => r.json()));
/** One more run, started by the scripts' token; resolves once its events are on every stream that stands. */
const run = async (watcher) => {
	const before = watcher.text.split("event: terminal").length + watcher.text.split('"type":"terminal"').length;
	await scripts.run("go on");
	await waitUntil(() => watcher.text.split("event: terminal").length + watcher.text.split('"type":"terminal"').length > before, 10_000, 20);
	await waitUntil(async () => !(await runs()).running, 5_000, 20);
};
const list = async (who) => ((await (await call("/desk/devices", who)).json()).devices ?? []);
const ended = (s) => waitUntil(() => !s.open, 5_000, 20);
const state = "/v1/sessions/s/state";

const [a, b, c] = [await signIn(UA.safari), await signIn(UA.chrome), await signIn(UA.phone)];
const token = await stream(bearer);
const [sa, sb] = [await stream(a), await stream(b)];
await run(token);
check(sa.open && sb.open && sa.text.includes("answer 0") && sb.text.includes("answer 0"), "two signed-in browsers each follow a run");

// the list: names a person can tell apart, and nothing that signs anyone in
const seen = await list(b);
const raw = await (await call("/desk/devices", b)).text();
check(seen.map((d) => d.name).sort().join() === "Chrome on Linux,Safari on iPhone,Safari on macOS" && seen.filter((d) => d.current).map((d) => d.name).join() === "Chrome on Linux", `each browser is listed by name and the one that asks is marked (${seen.map((d) => d.name)})`);
const secrets = [a, b, c].map((x) => x.cookie.split("=")[1]);
check(seen.length === 3 && ![...secrets, ...web().sessions.map((s) => s.hash), host.token].some((s) => raw.includes(s)) && !secrets.some((s) => readFileSync(file, "utf8").includes(s)), "the list holds no cookie, no hash of one and no token; the file holds no cookie");
const idA = seen.find((d) => d.name === "Safari on macOS")?.id ?? "none";
const idC = seen.find((d) => d.name === "Safari on iPhone")?.id ?? "none";

// the doors are behind the same guard as the rest
const refused = await Promise.all([call("/desk/devices"), call("/desk/devices", {}, { revoke: idA }), call("/desk/devices", { cookie: `${b.cookie}x` }, { revoke: idA }), call("/desk/devices", { ...b, origin: "http://127.0.0.1:9" }, { revoke: idA }), call("/desk/devices", { ...b, "sec-fetch-site": "same-site" }, { revoke: idA })]);
check(refused.map((r) => r.status).join() === "401,401,401,403,401" && (await call(state, a)).status === 200, `signed out, a wrong cookie, another origin, another port's page: no list and no revoke, though the id is right (${refused.map((r) => r.status)})`);
check((await call("/desk/devices", b, { revoke: "0".repeat(16) })).status === 404 && (await call("/desk/devices", b, {})).status === 404 && web().sessions.length === 3, "an id nobody has: 404, nothing revoked");

// a request half sent when its browser is revoked must not finish
let half = "open";
const slow = request(`${host.origin}/v1/sessions/late/run`, { method: "POST", headers: { ...a, "content-length": 100 } }, (res) => (half = `answered ${res.statusCode}`));
slow.on("error", () => (half = "cut")).write('{"input":"after the revoke');
await waitUntil(() => false, 200);
const gone = await call("/desk/devices", b, { revoke: idA });
check(gone.status === 200 && (await ended(sa)) && sb.open && token.open, "revoking one browser ends its open stream; another browser's and the scripts' stand");
check((await waitUntil(() => half !== "open", 3_000, 20)) && half === "cut", `a request it had half sent is cut, not served (${half})`);
slow.destroy();
const was = sa.text.length;
await run(token);
check(sa.text.length === was && sb.text.includes("answer 1"), "the revoked browser gets no later event; the other does");
check((await call(state, a)).status === 401 && (await call("/v1/sessions/s/events", a)).status === 401 && (await call("/v1/sessions/s/run", a, { input: "x" })).status === 401 && (await (await call("/auth/status", a)).json()).signedIn === false, "its next request, stream and run: 401");

// the same record, too old: the server says so, whatever the browser still sends
const sc = await stream(c);
const age = (id, createdAt) => writeFileSync(file, JSON.stringify({ ...web(), sessions: web().sessions.map((s, i, all) => (i === all.length - 1 ? { ...s, createdAt } : s)) }));
check(sc.open && (await call(state, c)).status === 200, "a third browser is signed in and follows");
age(idC, Date.now() - 366 * 86_400_000);
check((await ended(sc)) && (await call(state, c)).status === 401 && (await call("/v1/sessions/s/events", c)).status === 401, "its sign-in is over a year old: the stream ends and the cookie is refused");
check((await list(b)).length === 1, "an expired sign-in is not listed");
age(idC, "yesterday");
check((await call(state, c)).status === 401, "a record whose date is not a number is refused");

// a record an earlier version wrote: no name, still good
age(idC, Date.now() - 86_400_000);
writeFileSync(file, JSON.stringify({ sessions: web().sessions.map(({ hash, createdAt }) => ({ hash, createdAt })) }));
check((await call(state, c)).status === 200 && (await list(b)).length === 2, "a sign-in an earlier version recorded keeps working and is listed");

// last seen: written at most every five minutes, and never at the price of a revoke
const stamped = () => web().sessions.every((s) => Date.now() - (s.lastSeen ?? 0) < 60_000);
check((await waitUntil(stamped, 3_000)) && (statSync(file).mode & 0o777) === 0o600, "using it records when it was last seen; the file stays private");
const mtime = statSync(file).mtimeMs;
for (let i = 0; i < 5; i++) await call(state, b);
check(statSync(file).mtimeMs === mtime, "asking again writes nothing");

// the command, from another process: everyone out, streams too
const [sb2, sc2] = [await stream(b), await stream(c)];
const out = spawnSync(process.execPath, [cli, "--revoke-sessions"], { env: { ...process.env, KISO_HOME: data, KISO_WEB_DATA: data }, encoding: "utf8" });
check(out.status === 0 && /2 session\(s\) revoked/.test(out.stdout) && (await ended(sb2)) && (await ended(sc2)) && (await ended(sb)) && token.open, "--revoke-sessions ends every browser's open stream; the scripts' stands");
const length = sb2.text.length;
await run(token);
check(sb2.text.length === length && sc2.text.length === sb2.text.length && (await call(state, b)).status === 401, "and none gets a later event");

// signing oneself out: the answer arrives, then the stream ends
const d = await signIn(UA.safari);
const sd = await stream(d);
const self = await call("/desk/devices", d, { revoke: (await list(d)).find((x) => x.current)?.id });
check(self.status === 200 && (await self.json()).devices?.length === 0 && (await ended(sd)) && (await call(state, d)).status === 401, "a browser that signs itself out is answered, then its stream ends");

// a file that is not ours to read signs everyone out; the host stands
const e = await signIn(UA.chrome);
const se = await stream(e);
for (const text of ["{", "null", '{"sessions":{}}', '{"sessions":[null]}']) {
	writeFileSync(file, text);
	await waitUntil(() => false, 1_100, 100);
}
check(!se.open && (await call(state, e)).status === 401 && (await call(state, bearer)).status === 200, "a mangled web.json: everyone is signed out, the host goes on");

// still this computer only
const away = Object.values(networkInterfaces()).flat().find((n) => n !== undefined && n.family === "IPv4" && !n.internal)?.address;
if (away !== undefined) check(await fetch(`http://${away}:${host.port}/`, { signal: AbortSignal.timeout(2_000) }).then(() => false, () => true), "nothing answers on the machine's other address");
host.child.kill("SIGTERM");

// two processes writing at once lose no revoke: each signs out half of forty browsers, none comes back
const shared = scratch("dev-race");
const auth = new Auth(shared, 1);
for (let i = 0; i < 40; i++) auth.connect(auth.code(), UA.chrome);
const ids = (auth.list?.({ headers: {} }) ?? []).map((x) => x.id);
const half2 = (n) => new Promise((resolve) => {
	const code = `import { Auth } from ${JSON.stringify(new URL("../../dist/main/auth.js", import.meta.url).href)}; const a = new Auth(${JSON.stringify(shared)}, 1); for (const id of ${JSON.stringify(ids.filter((_, i) => i % 2 === n))}) a.revoke(id);`;
	spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: "inherit" }).once("exit", resolve);
});
check(ids.length === 40 && (await Promise.all([half2(0), half2(1)])).join() === "0,0" && JSON.parse(readFileSync(join(shared, "web.json"), "utf8")).sessions.length === 0, "two processes revoking at once: none of the forty comes back");
// a host that has read the file before the command empties it must not write its old copy back
const cookie = auth.connect(auth.code(), UA.chrome).split(";")[0];
const aged = JSON.parse(readFileSync(join(shared, "web.json"), "utf8"));
writeFileSync(join(shared, "web.json"), JSON.stringify({ sessions: aged.sessions.map((s) => ({ ...s, lastSeen: 1 })) }));
const me = { headers: { cookie } };
auth.signedIn(me);
revokeSessions(shared);
check(!auth.signedIn(me) && JSON.parse(readFileSync(join(shared, "web.json"), "utf8")).sessions.length === 0, "last seen is never written for a session revoked meanwhile");
// a lock a killed process left, its date in the future: waited out, not for ever
writeFileSync(join(shared, "web.json.lock"), "");
utimesSync(join(shared, "web.json.lock"), new Date(Date.now() + 1e9), new Date(Date.now() + 1e9));
const t0 = Date.now();
auth.connect(auth.code(), UA.chrome);
check(revokeSessions(shared) === 1 && Date.now() - t0 < 5_000 && !existsSync(join(shared, "web.json.lock")), "a lock left by a killed process is taken over");
verdict();
