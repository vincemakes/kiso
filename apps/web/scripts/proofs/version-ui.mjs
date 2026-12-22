// An upgrade under a running host, on the page (findings #52 and #53): the line over the window, the card with nothing to install, the
// line gone by itself after the restart, and the older page's line with its reload; and two builds of one release. Screenshots go outside the repository.
import { createServer } from "node:http"; import { readFileSync, writeFileSync } from "node:fs"; import { join } from "node:path";
import { checker, installedCopy, launchApp, scratch, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("version-ui");
const pkg = installedCopy();
const registry = createServer((_, res) => res.end(JSON.stringify({ latest: "99.0.0" }))).listen(0, "127.0.0.1");
await new Promise((r) => registry.once("listening", r));
const app = await launchApp({ data: scratch("verui-data"), workspace: scratch("verui-ws"), pkg, fauxScript: [], env: { KISO_UPDATE_ENDPOINT: `http://127.0.0.1:${registry.address().port}/`, KISO_NO_UPDATE_CHECK: "0", KISO_WEB_SESSION: "w-ver" } });
const line = () => app.text("[data-kind=version-line]");
const card = async () => (await app.click("[data-act=update-open]"), await waitUntil(async () => (await app.count("[data-kind=update-popover]")) === 1, 5000), (await app.text("[data-kind=update-popover]")) ?? "");
await waitUntil(async () => (await app.count("[data-kind=update-pill]")) === 1, 20_000);
check((await app.count("[data-kind=version-line]")) === 0 && (await card()).includes("npm install -g"), "one release, a newer one known: no line, and the card names the install");

await (pkg.install("99.0.0"), app.evaluate("location.reload()"));
check(await waitUntil(async () => ((await line()) ?? "").includes("restart it to finish"), 20_000), "upgraded and reloaded: the line says to restart");
check((await app.evaluate(`document.querySelector(".win").getBoundingClientRect().top >= document.querySelector(".verline").getBoundingClientRect().bottom`)) === true, "it lies over the window, and covers nothing");
await waitUntil(async () => (await app.count("[data-kind=update-pill]")) === 1, 20_000);
const said = await card();
check(said.includes("99.0.0 is installed") && said.includes("Restart kiso web") && !said.includes("npm install") && (await app.count("[data-act=update-copy]")) === 0, "the card: installed, a restart, and no install command");
await app.shot("version-restart");
await app.restart();
check(await waitUntil(async () => (await app.count("[data-kind=version-line], [data-kind=update-pill]")) === 0, 20_000), "the host restarted: the line and the chip go by themselves");
await (pkg.install("99.0.0", "0.0.1"), app.evaluate("location.reload()"));
check(await waitUntil(async () => ((await line()) ?? "").includes("reload this page") && (await app.count("[data-act=reload-page]")) === 1, 20_000), "a page older than its host: a reload, with its button");
await app.shot("version-reload");
const rebuild = (n) => { const html = join(pkg.dir, "out/renderer/index.html"), now = readFileSync(html, "utf8"), [, name] = /src="(\/assets\/[^"]+\.js)"/.exec(now); writeFileSync(join(pkg.dir, `out/renderer/assets/index-b${n}.js`), readFileSync(join(pkg.dir, "out/renderer", name))), writeFileSync(html, now.replace(name, `/assets/index-b${n}.js`)); }; // one release built again: its entry script renamed, as a build does
check(await (pkg.install(pkg.version), await app.restart(), await app.evaluate("location.reload()"), waitUntil(async () => (await app.count("[data-kind=version-line]")) === 0, 20_000)), "one release, one build: no line");
check(await (rebuild(1), await app.evaluate("location.reload()"), waitUntil(async () => (await line()) === "kiso web was rebuilt: restart it to finish", 20_000)), "built again under the running host, the page reloaded: a restart, and no release numbers that are the same");
check(await (await app.restart(), await waitUntil(async () => (await app.count("[data-kind=version-line]")) === 0, 20_000)) && (rebuild(2), await app.restart(), await waitUntil(async () => (await line()) === "kiso web was restarted on a newer build: reload this page to finishReload", 20_000)), "restarted on that build, the line goes; restarted on a newer one under the page with no line: told when the stream is back, with no focus or click");
check(await (await app.shotBoth("version-rebuilt"), await app.click("[data-act=reload-page]"), waitUntil(async () => (await app.count("[data-kind=version-line]")) === 0, 20_000)), "its Reload loads the new build, and the line goes");
await (app.close(), registry.close(), verdict());
