// Kiso for iPhone's viewer (ADR-0074 § 9): only a paired phone's session gets a ticket, for a page, a PDF or a video inside the Work's
// folder; the ticket serves that file's folder to that session alone, with the previews' refusals and ranges, and never redirects.
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { launch, scratch, checker } from "./lib.mjs";

const { check, verdict } = checker("viewer");
const data = scratch("viewer-data"), workspace = scratch("viewer-ws"), outside = scratch("viewer-out");
mkdirSync(join(workspace, "site/css"), { recursive: true }), mkdirSync(join(workspace, "site/node_modules"), { recursive: true });
for (const [f, text] of [["site/index.html", "<h1>Hi</h1>"], ["site/css/a.css", "h1{}"], ["site/.env", "KEY=1"], ["site/id_rsa", "k"], ["site/node_modules/x.js", "1"], ["site/clip.mp4", "0123456789"], ["site/clip.webm", "w"], ["site/song.flac", "f"], ["notes.md", "# n"]]) writeFileSync(join(workspace, f), text);
writeFileSync(join(outside, "secret.txt"), "s"), symlinkSync(outside, join(workspace, "site/out"));
const host = await launch({ data, workspace, fauxScript: [], env: { KISO_WEB_PHONE_DEV: "1" } });
const post = (path, body, headers = {}) => fetch(`${host.origin}${path}`, { method: "POST", headers: { origin: host.origin, ...headers }, body: JSON.stringify(body) });
const cookieOf = (r) => ({ cookie: (r.headers.get("set-cookie") ?? "").split(";")[0] });
const { code } = await (await fetch(`${host.origin}/auth/code`, { method: "POST", headers: { authorization: `Bearer ${host.token}` } })).json();
const page = cookieOf(await post("/auth/connect", { code }));
const { pair } = await (await post("/desk/devices", { phone: true }, page)).json();
const { c } = JSON.parse(Buffer.from(pair.split(" ")[1], "base64url").toString());
const paired = await (await post("/auth/device", { name: "Test iPhone", keyId: "k".repeat(22), noticeKey: Buffer.alloc(32).toString("base64url"), code: c })).json();
const pairPhone = async (name) => {
	const { pair } = await (await post("/desk/devices", { phone: true }, page)).json();
	const { c } = JSON.parse(Buffer.from(pair.split(" ")[1], "base64url").toString());
	const p = await (await post("/auth/device", { name, keyId: randomBytes(16).toString("base64url"), noticeKey: Buffer.alloc(32).toString("base64url"), code: c })).json();
	return { id: p.deviceId, cookie: cookieOf(await post("/auth/device-session", { deviceId: p.deviceId, deviceSecret: p.deviceSecret })) };
};
const phone = cookieOf(await post("/auth/device-session", { deviceId: paired.deviceId, deviceSecret: paired.deviceSecret }));

const browser = await post("/desk/device-viewer", { path: "site/index.html" }, page);
const got = await post("/desk/device-viewer", { path: "site/index.html" }, phone), { ticket, name, kind } = await got.json();
const webm = await (await post("/desk/device-viewer", { path: "site/clip.webm" }, phone)).json();
check(webm.error === "iPhone cannot play a .webm file", `a video iPhone cannot play is refused in plain words (${webm.error})`);
const flac = await (await post("/desk/device-viewer", { path: "site/song.flac" }, phone)).json();
check(flac.kind === "audio", `a .flac opens in the viewer as a sound, which iPhone plays (${flac.kind ?? flac.error})`);
const md = await post("/desk/device-viewer", { path: "notes.md" }, phone), out = await post("/desk/device-viewer", { path: join(outside, "secret.txt") }, phone);
check(browser.status === 401 && got.status === 200 && ticket.length === 22 && name === "index.html" && kind === "page" && md.status === 400 && out.status >= 400, `a ticket only for a phone's session, for a page, a PDF, a video or a sound inside the folder (browser ${browser.status}, phone ${got.status} ${kind}, .md ${md.status}, outside ${out.status})`);

const get = (rel, headers = phone, t = ticket) => fetch(`${host.origin}/desk/viewer/${t}/${rel}`, { headers, redirect: "manual" });
const [file, css, other, unknown] = [await get("index.html"), await get("css/a.css"), await get("index.html", page), await get("index.html", phone, "x".repeat(22))];
check(file.status === 200 && (await file.text()) === "<h1>Hi</h1>" && css.status === 200 && other.status === 404 && unknown.status === 404, `the ticket serves the folder's files to its session, and nothing to another or under another ticket (${file.status} ${css.status} ${other.status} ${unknown.status})`);
// opened straight at kiso's origin with a valid session and ticket, a page still runs in an opaque origin, under the previews' policy
const csp = file.headers.get("content-security-policy") ?? "";
check(csp.startsWith("sandbox allow-scripts allow-forms; default-src 'self'") && csp.includes("frame-ancestors 'none'"), `the page carries the previews' sandbox policy itself (${csp})`);
const refused = await Promise.all([".env", "id_rsa", "node_modules/x.js", "out/secret.txt", "%2e%2e%2fnotes.md", ""].map((r) => get(r).then((x) => x.status)));
check(refused.join() === "403,403,403,403,403,404", `the previews' refusals hold: a dot-file, a key-like name, node_modules, a link out, a step up, no listing (${refused.join()})`);
const v = (await (await post("/desk/device-viewer", { path: "site/clip.mp4" }, phone)).json()).ticket;
const part = await get("clip.mp4", { ...phone, range: "bytes=2-5" }, v);
check(part.status === 206 && part.headers.get("content-range") === "bytes 2-5/10" && (await part.text()) === "2345", `a video is served by ranges (${part.status} ${part.headers.get("content-range")})`);
// another phone never reads this one's ticket; a phone signed out on the computer reads none, its own included
const second = await pairPhone("Second iPhone"), third = await pairPhone("Third iPhone");
const thirds = (await (await post("/desk/device-viewer", { path: "site/index.html" }, third.cookie)).json()).ticket;
const byOther = await get("index.html", second.cookie);
const signedOut = await post("/desk/devices", { revoke: third.id }, page);
const [revoked, revokedAsk] = [await get("index.html", third.cookie, thirds), await post("/desk/device-viewer", { path: "site/index.html" }, third.cookie)];
check(byOther.status === 404 && signedOut.status === 200 && [401, 404].includes(revoked.status) && revokedAsk.status === 401, `a second phone's session gets 404 for the first one's ticket (${byOther.status}); a revoked phone's ticket gives ${revoked.status}, and a new one ${revokedAsk.status}`);
const all = [file, css, other, unknown, part];
check(all.every((r) => r.headers.get("location") === null && r.status < 300 || r.status >= 400), "nothing redirects");
host.child.kill();
verdict();
