// How things end: the host killed under a run, a host that keeps dying, one that cannot start, the page's process killed, the app killed,
// and quitting while a run is going.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { alive, below, checker, runs, says, scratch, sleep, start, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("ends");
const place = () => { const home = scratch("ends"); const workspace = scratch("ends-work"); return { home, workspace }; };
const answered = (app, text) => waitUntil(async () => ((await app.eval("[...document.querySelectorAll('[data-kind=answer]')].map((a) => a.textContent).join()")) ?? "").includes(text), 30_000);

{
	const app = await start({ ...place(), script: [says("Before."), says("After.")] });
	await app.send("one");
	const ran = await answered(app, "Before.");
	check(ran, `a run${await app.seen(ran)}`);
	const first = app.host();
	process.kill(first, "SIGKILL");
	check(await waitUntil(() => app.host() !== undefined && app.host() !== first, 10_000), "the host killed: another one runs");
	check(await waitUntil(async () => (await fetch(`${app.origin}/auth/status`).catch(() => null))?.ok === true), "at the same address");
	await app.eval("window.sameePage = 1");
	check(await waitUntil(async () => (await app.eval("fetch('/desk/recent').then((r) => r.status)")) === 200), "the page is still signed in");
	await sleep(3_000);
	await app.send("two");
	const on = await waitUntil(async () => (await app.eval("document.querySelectorAll('[data-kind=me]').length")) === 2, 10_000);
	check(on, `and goes on in the same conversation${await app.seen(on)}`);
	check((await app.eval("window.sameePage")) === 1, "without being read again");

	await app.main("(electron.webContents.getAllWebContents()[0].forcefullyCrashRenderer(), 0)");
	await sleep(1_500);
	await app.attach();
	check((await app.count("[data-kind=signedout]")) === 0, "the page's own process killed: the page is read again");

	await app.answer(0);
	for (let i = 0; i < 4; i++) {
		const now = app.host();
		process.kill(now, "SIGKILL");
		await waitUntil(() => app.host() !== undefined && app.host() !== now, 8_000);
		await waitUntil(async () => (await fetch(`${app.origin}/auth/status`).catch(() => null))?.ok === true);
	}
	check(await waitUntil(async () => (await app.asked()).length === 1), "a host that ends five times in a minute: the person is asked");
	check((await app.asked())[0].message === "Kiso could not start" && (await app.asked())[0].buttons.join() === "Try Again,Quit", "to try again or to quit");
	check((await waitUntil(async () => (await fetch(`${app.origin}/auth/status`).catch(() => null))?.ok === true)) && app.host() !== undefined, "Try Again starts it");
	const host = app.host();
	process.kill(app.pid, "SIGKILL");
	await app.exited;
	check(await waitUntil(() => !alive(host), 10_000), "the app killed: its host ends by itself");
}

{
	const app = await start({ ...place(), script: [runs("sleep 60"), says("Never.")] });
	await app.send("long");
	check(await waitUntil(() => below(app.host()).some((p) => p.command.includes("sleep 60"))), "a run is going");
	await app.answer(0);
	await app.quit();
	check(await waitUntil(async () => (await app.asked()).length === 1), "quitting asks first");
	const [question] = await app.asked();
	check(question.message === "A run is still going" && question.defaultId === 0 && question.buttons[0] === "Keep Working", `${question.message}. ${question.detail}`);
	await sleep(500);
	check(alive(app.pid) && (await app.visible()) && below(app.host()).some((p) => p.command.includes("sleep 60")), "Keep Working: nothing has changed");
	// the real question left open, and the computer going down
	const open = await start({ ...place(), script: [runs("sleep 60"), says("Never.")] });
	await open.send("long");
	await waitUntil(() => below(open.host()).some((p) => p.command.includes("sleep 60")));
	await open.quit();
	await sleep(1_500);
	check(alive(open.pid), "the question waits");
	check((await Promise.race([open.end().then(() => true), sleep(9_000)])) === true, "a signal ends the app while it is open");
	await app.answer(1);
	const mine = below(app.pid);
	const from = Date.now();
	await app.quit(true);
	check((await app.exited).code === 0 && Date.now() - from < 4_000, `Quit: the app ends in order (${Date.now() - from} ms)`);
	await waitUntil(() => mine.every((p) => !alive(p.pid)), 5_000);
	check(mine.every((p) => !alive(p.pid)), `and nothing of it is left: ${JSON.stringify(mine.filter((p) => alive(p.pid)).map((p) => p.command))}`);
}

{
	// opened from Finder (no SHLVL) with a login shell that prints noise and never ends
	const { home, workspace } = place();
	const shell = join(home, "shell");
	writeFileSync(shell, "#!/bin/sh\necho Welcome; echo PATH=/wrong; sleep 60\n", { mode: 0o755 });
	const from = Date.now();
	const app = await start({ home, workspace, script: [says("Here.")], env: { SHLVL: undefined, SHELL: shell } });
	await app.send("hello");
	check((await answered(app, "Here.")) && (await app.visible()), `a login shell that hangs: the app starts all the same (${Date.now() - from} ms)`);
	check(below(app.pid).every((p) => !p.command.includes("sleep 60")), "and the shell is gone");
	await app.end();
}

{
	const { home, workspace } = place();
	writeFileSync(join(home, "projects"), "a file where the folder of the conversations belongs\n");
	const app = await start({ home, workspace, page: false, env: { KISO_WEB_MODE: "" } });
	await app.answer(1, true);
	const { code } = await Promise.race([app.exited, sleep(15_000).then(() => ({ code: "still running" }))]);
	const said = JSON.parse(/^ASKED (.*)$/m.exec(app.said())?.[1] ?? "{}").detail ?? "";
	check(/^Kiso could not use its own folder, .*: a file is where a folder belongs\.\n\nENOTDIR/.test(said), `a host that cannot start says so in words, then what the system said: ${JSON.stringify(said.split("\n")[0])}`);
	check(code === 0, "a host that cannot start: the person is asked, and Quit ends the app");
	if (code !== 0) await app.end();
}
verdict();
