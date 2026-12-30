// Kiso for iPhone's doors (ADR-0074): a code from the page pairs once; the device secret trades for a day's session; only an
// unknown phone hears unknown_device; a notice reaches the relay sealed, with the digest of the act; Deny from the phone is once-only;
// Allow is refused while it is off; the person's notice switches hold; a sign-out on the computer ends it all and tells the relay.
import { createDecipheriv, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { launch, clientFor, scratch, checker, sleep, waitUntil } from "./lib.mjs";
import { digestOf } from "../../dist/main/phones.js";

const { check, verdict } = checker("phones");
const relayed = [];
const relay = createServer((req, res) => {
	let body = "";
	req.on("data", (d) => (body += d)).on("end", () => (relayed.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: body === "" ? null : JSON.parse(body) }), res.writeHead(200).end("{}")));
});
await new Promise((r) => relay.listen(0, "127.0.0.1", r));
const shell = (callId) => ({ events: [{ type: "tool_call_end", callId, name: "shell", input: { command: "touch made.txt" } }, { type: "stop", reason: "tool_use" }] });
const ok = { events: [{ type: "text_delta", text: "Ok." }, { type: "stop", reason: "end_turn" }] };
const data = scratch("phones-data"), workspace = scratch("phones-ws");
const host = await launch({ data, workspace, fauxScript: [shell("a1"), ok, shell("a2"), ok], env: { KISO_WEB_MODE: "default", KISO_WEB_PHONE_DEV: "1", KISO_PUSH_RELAY: `http://127.0.0.1:${relay.address().port}` } });
const post = (path, body, headers = {}) => fetch(`${host.origin}${path}`, { method: "POST", headers: { origin: host.origin, ...headers }, body: JSON.stringify(body) });
const cookieOf = (r) => (r.headers.get("set-cookie") ?? "").split(";")[0];
const { code } = await (await fetch(`${host.origin}/auth/code`, { method: "POST", headers: { authorization: `Bearer ${host.token}` } })).json();
const page = { cookie: cookieOf(await post("/auth/connect", { code })) };

// the page's code: the text the QR code carries, never a link
const { pair } = await (await post("/desk/devices", { phone: true }, page)).json();
const { u, c } = JSON.parse(Buffer.from(pair.split(" ")[1], "base64url").toString());
check(pair.startsWith("KISO-PAIR-1 ") && u === host.origin && typeof c === "string", `the page makes a pairing text for this computer (${pair.slice(0, 20)}…)`);
const noticeKey = randomBytes(32), keyId = randomBytes(16).toString("base64url");
const asked = { name: "Test iPhone", keyId, noticeKey: noticeKey.toString("base64url"), relay: { id: "r1", sendSecret: "send-secret" } };
const wrong = await post("/auth/device", { ...asked, code: "nope" });
const paired = await post("/auth/device", { ...asked, code: c });
const phone = await paired.json();
const again = await post("/auth/device", { ...asked, code: c });
check(wrong.status === 401 && paired.status === 200 && typeof phone.deviceSecret === "string" && typeof phone.computer === "string" && again.status === 401, `a code pairs once: wrong ${wrong.status}, right ${paired.status}, again ${again.status}`);

const bad = await post("/auth/device-session", { deviceId: phone.deviceId, deviceSecret: "x".repeat(43) });
const traded = await post("/auth/device-session", { deviceId: phone.deviceId, deviceSecret: phone.deviceSecret });
const mine = { cookie: cookieOf(traded) };
check(bad.status === 401 && (await bad.json()).error === "unknown_device" && traded.status === 200 && /Max-Age=86400/.test(traded.headers.get("set-cookie") ?? ""), "a wrong secret is an unknown device; the right one trades for a day's session");
check((await fetch(`${host.origin}/desk/history`, { headers: mine })).status === 200, "the phone's session signs the page in as a browser's would");
const listed = (await (await fetch(`${host.origin}/desk/devices`, { headers: page })).json()).devices;
check(listed.filter((d) => d.phone === true).length === 1 && listed.find((d) => d.phone)?.name === "Test iPhone" && listed.length === 2, `Settings › Devices lists the phone once, not its sessions (${listed.length} rows)`);

// an approval waits while nobody looks: the relay gets it sealed, and only the phone's key opens it
const s = clientFor(host).session("w");
const open = (k) => {
	const b = Buffer.from(k.c, "base64url"), d = createDecipheriv("aes-256-gcm", noticeKey, Buffer.from(k.n, "base64url")).setAAD(Buffer.from(`kiso-notice/1/${keyId}`)).setAuthTag(b.subarray(-16));
	return JSON.parse(Buffer.concat([d.update(b.subarray(0, -16)), d.final()]).toString());
};
const notices = () => relayed.filter((r) => r.url === "/v1/phones/r1/notices");
await s.run("Make the file.");
await waitUntil(() => notices().length === 1, 15_000);
const first = notices()[0], seen = open(first.body.k);
const pending = (await s.state()).pendingApprovals[0];
const key = (await (await fetch(`${host.origin}/desk/history`, { headers: page })).json()).current.key;
check(first.auth === "Bearer send-secret" && first.body.kind === "approval" && first.body.k.d === keyId && first.body.collapse.length === 22 && !JSON.stringify(first.body).includes("touch"), "the relay gets the notice sealed, with the send secret: no command in the clear");
check(seen.kind === "approval" && seen.shows === "touch made.txt" && seen.decision === pending.decisionId && seen.digest === digestOf("shell", pending.input, realpathSync(workspace)), `the phone opens it: the command, its decision and the digest of the act (${seen.digest?.slice(0, 8)}…)`);

const answer = (body, who = mine) => post("/desk/device-answer", { key, session: "w", decision: pending.decisionId, ...body }, who);
const allow = await answer({ verdict: "allow", digest: seen.digest });
const stray = await answer({ verdict: "deny", decision: "not-this-one" });
const browser = await answer({ verdict: "deny" }, page);
check(allow.status === 409 && (await allow.json()).failed === "allow_off" && stray.status === 409 && browser.status === 401 && (await browser.json()).error === "unknown_device", "Allow is refused while it is off; another decision, or a browser's session, is refused");
const denied = await answer({ verdict: "deny" });
const twice = await answer({ verdict: "deny" });
await waitUntil(async () => !(await s.state()).running, 15_000);
const log = readFileSync(join(data, "projects", key, "w.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).event);
check(denied.status === 200 && twice.status === 409 && log.filter((e) => e.type === "permission_decided").map((e) => e.decision).join() === "denied", `Deny from the phone decides it once (${denied.status}, then ${twice.status})`);
await waitUntil(async () => notices().some((n) => n.body.kind === "answered"), 5_000).catch(() => undefined);
check(notices().find((n) => n.body.kind === "answered")?.body.collapse === first.body.collapse && (await fetch(`${host.origin}/auth/device-anything`, { method: "POST", headers: { origin: host.origin }, body: "{}" })).status === 404, "the answered question is replaced under its collapse id; only the three doors answer");

// the person turned approval notices off on the phone: the next approval is not sent; the same command asks again, no rule was saved
check((await post("/desk/device-notices", { approval: false, done: true }, mine)).status === 200, "the phone sets which notices it gets");
const before = notices().length;
await s.run("Make it again.");
await waitUntil(async () => (await s.state()).pendingApprovals.length === 1, 15_000);
await sleep(2_500);
check(notices().length === before && (await s.state()).pendingApprovals[0].input.command === "touch made.txt", `the same command asks again; with approval notices off, none is sent (${notices().length - before})`);

// signed out on the computer: the row, its sessions and the relay row go
const out = await post("/desk/devices", { revoke: phone.deviceId }, page);
const after = await post("/auth/device-session", { deviceId: phone.deviceId, deviceSecret: phone.deviceSecret });
check(out.status === 200 && (await fetch(`${host.origin}/desk/history`, { headers: mine })).status === 401 && after.status === 401 && relayed.some((r) => r.method === "DELETE" && r.url === "/v1/phones/r1" && r.auth === "Bearer send-secret"), "a sign-out on the computer ends the phone's session, its pairing and its relay row");
check(!JSON.stringify(JSON.parse(readFileSync(join(data, "web.json"), "utf8")).phones ?? []).includes(phone.deviceId), "web.json keeps no row for it");

host.child.kill();
relay.close();
verdict();
