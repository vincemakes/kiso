// "Choose..." on a phone (ADR-0066): the system's folder window would open on the computer, where nobody is looking, so a remote page
// browses the computer's folders itself: to open one, and to add one to a Work. The page is served as `tailscale serve` passes it on; the
// device's cookie is put in by the proxy here, because a browser keeps a `__Host-` cookie only over https, which this proof has not.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { join } from "node:path";
import { checker, launch, scratch, startChrome, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("phone-folder");
const [home, other, bin] = ["pf-home", "pf-other", "pf-bin"].map((n) => scratch(n));
mkdirSync(join(home, "projects", "alpha"), { recursive: true });
const asked = join(bin, "asked");
writeFileSync(join(bin, "picker"), `#!/bin/sh\necho asked >> ${asked}\nexit 1\n`, { mode: 0o755 });
const NAME = "desk.tail0000.ts.net";
const AT = `https://${NAME}`;
const host = await launch({ data: scratch("pf-data"), workspace: scratch("pf-ws"), args: ["--remote", AT, "--remote-user", "person@github"], env: { HOME: home, KISO_WEB_PICKER: join(bin, "picker") }, fauxScript: [{ events: [{ type: "text_delta", text: "hello" }, { type: "stop", reason: "end_turn" }] }] });
process.on("exit", () => host.child.kill("SIGTERM"));
const marks = { host: NAME, "x-forwarded-host": NAME, "x-forwarded-proto": "https", "x-forwarded-for": "100.64.0.9", "tailscale-user-login": "person@github" };
const pass = (path, method, headers) => request({ host: "127.0.0.1", port: host.port, path, method, headers: { ...headers, ...marks } });
const paired = await new Promise((r) => pass("/auth/connect", "POST", { origin: AT }).on("response", r).end(JSON.stringify({ code: new URL(host.pair).hash.slice(3) })));
paired.resume();
const cookie = paired.headers["set-cookie"][0].split(";")[0];
const answers = [];
const proxy = createServer((req, res) => {
	const out = pass(req.url, req.method, { ...req.headers, cookie, ...(req.headers.origin === undefined ? {} : { origin: AT }) });
	out.on("response", (r) => (req.url.startsWith("/desk/pick-folder") && answers.push(r.statusCode), res.writeHead(r.statusCode, r.headers), r.pipe(res))).on("error", () => res.destroy());
	res.on("close", () => out.destroy());
	req.pipe(out);
}).listen(0, "127.0.0.1");
await new Promise((r) => proxy.once("listening", r));

const chrome = await startChrome();
const page = await chrome.open(`http://127.0.0.1:${proxy.address().port}/`);
await page.cdp("Emulation.setDeviceMetricsOverride", { width: 375, height: 812, deviceScaleFactor: 2, mobile: true });
const browser = "dialog[data-kind=folders][open]";
await waitUntil(async () => (await page.count("[data-kind=home] [data-act=folder]")) === 1); // the home screen's, not a loading Work's
await page.click("[data-act=folder]");
await page.click("[data-act=pick]");
check(await waitUntil(async () => (await page.count(`${browser} [data-dir=projects]`)) === 1), "Choose... on a phone opens the page's own folder browser, on the computer's home folder");
check(await page.evaluate(`(() => { const b = document.querySelector("${browser}").getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth && innerWidth === 375; })()`), "and it fits a screen 375 wide");
await page.click("[data-dir=projects]");
await waitUntil(async () => (await page.count("[data-dir=alpha]")) === 1);
await page.click("[data-dir=alpha]");
await waitUntil(async () => ((await page.text("[data-field=full]")) ?? "").endsWith("/alpha"));
await page.click("[data-act=choose]");
check(await waitUntil(async () => (await page.text("[data-field=folder]")) === "alpha" && (await page.count("dialog[open]")) === 0), "the folder it browsed to opens as a new conversation's folder");

await page.evaluate(`window.__kiso.send("hi")`);
await waitUntil(async () => (await page.count("[data-kind=footer]")) === 1, 30_000);
await page.click("[data-act=add]");
await page.click("[data-add=folder]");
check(await waitUntil(async () => (await page.count(browser)) === 1), "Add folder in a conversation opens the same browser");
await page.evaluate(`(() => { const el = document.querySelector("[data-field=root]"); if (el === null) return; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, ${JSON.stringify(other)}); el.dispatchEvent(new Event("input", { bubbles: true })); document.querySelector("[data-act=root]").click(); })()`);
await waitUntil(async () => ((await page.text("[data-field=full]")) ?? "").endsWith(other.split("/").pop()));
await page.click(`${browser} [data-act=choose]`);
check(await waitUntil(async () => (await page.count("[data-group=added] .r-row")) === 1), "and a path typed there is added to the Work");
check(answers.length === 2 && answers.every((s) => s === 403) && !existsSync(asked), `both times the host refused its own folder window, and none was asked for (${answers})`);
await page.close();
await chrome.close();
proxy.closeAllConnections();
proxy.close();
verdict();
process.exit(process.exitCode ?? 0); // the host this launched would keep the process alive
