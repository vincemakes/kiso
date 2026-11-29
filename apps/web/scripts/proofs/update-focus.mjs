// Finding #33: a host started before a release must not wait a day to show it. A page that opens or comes back into focus asks
// again, at most once an hour (KISO_UPDATE_LOOK_MS shortens the hour here): a release published after the host started shows the
// chip on the first focus after the window, and not on a focus inside it. Screenshots go outside the repository.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { scratch, checker, launchApp, waitUntil, sleep } from "./lib.mjs";

const { check, verdict } = checker("update-focus");
const current = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;
const stub = { latest: current, seen: 0 };
const server = createServer((_, res) => void ((stub.seen += 1), res.setHeader("content-type", "application/json"), res.end(JSON.stringify({ latest: stub.latest }))));
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const WINDOW = 6000;
const env = { KISO_UPDATE_ENDPOINT: `http://127.0.0.1:${server.address().port}/dist-tags`, KISO_NO_UPDATE_CHECK: "0", KISO_UPDATE_LOOK_MS: String(WINDOW), KISO_WEB_SESSION: "w-focus" };
const app = await launchApp({ data: scratch("updf-data"), workspace: scratch("updf-ws"), env, fauxScript: [] });
const focus = () => app.evaluate(`(window.dispatchEvent(new Event("focus")), true)`);
const pill = () => app.count("[data-kind=update-pill]");
check(await waitUntil(async () => stub.seen === 1, 10_000), "the host asks once at start, and finds no newer release");
const t0 = Date.now();
await sleep(1000);
check(stub.seen === 1 && (await pill()) === 0, "the page opening inside the window asks nothing more, and shows no chip");
// a release is published while the host runs
stub.latest = "9.9.9";
await focus();
await sleep(1500);
check(stub.seen === 1 && (await pill()) === 0, "a focus inside the window: no request, no chip yet");
await sleep(Math.max(0, WINDOW - (Date.now() - t0)) + 500);
await focus();
check(await waitUntil(async () => (await pill()) === 1, 10_000), "the first focus after the window asks again, and the chip shows the new release");
check(stub.seen === 2, `one request for that focus (${stub.seen} in all)`);
await app.shot("update-focus-chip");
await focus();
await focus();
await sleep(1000);
check(stub.seen === 2, "focus again at once: still throttled, no request");
await app.close();
server.close();
verdict();
