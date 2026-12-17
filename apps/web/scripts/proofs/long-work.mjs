// A long Work (finding #57): a turn out of sight is not drawn, the running one always is, and none of it shows. Scrolling up through turns
// never drawn moves the text by what was scrolled; the page's own jumps (the remembered place, an approval's card) land, at a desktop's
// and a phone's width, are ended by the person's wheel, and leave no turn forced; find reaches a turn that is not drawn; an attached
// file's viewer covers the window. Hand-made logs; every wait is for a settled page, and a jump is caught in flight by holding its frames.
import { copyFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, clientFor, launchApp, scratch, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("long-work");
const data = scratch("long-data");
const ask = { events: [{ type: "text_delta", text: "Before the command, a paragraph that takes its room in the stream.\n\n".repeat(40) }, { type: "tool_call_end", callId: "k", name: "shell", input: { command: "touch asked.txt" } }, { type: "stop", reason: "tool_use" }] };
const app = await launchApp({ data, workspace: scratch("long-ws"), env: { KISO_WEB_SESSION: "seed", KISO_WEB_MODE: "default" }, fauxScript: [{ events: [{ type: "text_delta", text: "seed" }, { type: "stop", reason: "end_turn" }] }, ask, ask] });
const q = (js) => app.evaluate(js);
await q(`window.__kiso.send("seed")`);
await waitUntil(async () => (await app.count("[data-kind=footer]")) === 1, 20_000);
const key = readdirSync(join(data, "projects"))[0];
const dir = join(data, "projects", key);
// turns far shorter and far taller than any guess of their height (a tall one not drawn yet reaches, by its blocks, well under the view: taking one for what is read moved the page); the first one has a file
const TURNS = 60;
const write = (name, turns) => {
	const ev = Array.from({ length: turns }, (_, i) => [
		{ type: "user_input", content: i === 0 ? [{ type: "text", text: "Line 0 asks" }, { type: "text", text: "notes.txt:\n```\none\ntwo\n```" }] : `Line ${i} asks` },
		{ type: "text_delta", text: Array.from({ length: [1, 150, 4, 12][i % 4] }, (_, p) => `Turn ${i} paragraph ${p} says something of its own, long enough to wrap at a phone's width.`).join("\n\n") },
		{ type: "stop", reason: "end_turn" },
		{ type: "terminal", outcome: { kind: "completed" } },
	]).flat();
	writeFileSync(join(dir, `${name}.jsonl`), ev.map((event, seq) => JSON.stringify({ runId: `r${seq >> 2}`, ts: Date.now() + seq, event: { ...event, seq } })).join("\n") + "\n");
	copyFileSync(join(dir, "seed.meta.json"), join(dir, `${name}.meta.json`));
};
for (const name of ["desk", "phone"]) write(name, TURNS);
write("other", 1);
await app.restart();
// the script starts over with the host: its first answer again
await clientFor(app.host()).session("seed").run("seed");
await waitUntil(async () => !(await clientFor(app.host()).session("seed").state()).running);

const LIB = `window.__errors = []; addEventListener("error", (e) => window.__errors.push(e.message));
window.L = {
	el: () => document.querySelector(".scroll"),
	turns: () => [...document.querySelectorAll("[data-turn]")],
	gap: () => { const e = L.el(); return e.scrollHeight - e.scrollTop - e.clientHeight; },
	/** nothing has moved for ten frames */
	still: () => new Promise((done) => { let n = 0, was = ""; const look = () => { const e = L.el(), now = [e?.scrollTop, e?.scrollHeight, e?.clientWidth, document.querySelector(".side")?.offsetWidth, L.turns().length].join(); n = now === was ? n + 1 : 0; was = now; n > 10 ? done(true) : L.raf(look); }; look(); }),
	drawn: (turn) => turn.querySelector(".me, .ans > *").checkVisibility({ contentVisibilityAuto: true }),
	forced: () => L.turns().filter((t) => t.style.contentVisibility !== "").length,
	/** the first block wholly in view */
	block: () => { const top = L.el().getBoundingClientRect().top; return [...L.el().querySelectorAll(".me, .ans > *")].filter((e) => L.drawn(e.closest("[data-turn]"))).find((e) => e.getBoundingClientRect().top >= top); },
	card: () => { const c = document.querySelector("[data-kind=ask][data-decision]")?.getBoundingClientRect(), v = L.el().getBoundingClientRect(); return c !== undefined && c.height > 0 && c.top >= v.top - 1 && c.bottom <= v.bottom + 1; },
	/** hold the page's animation frames: a jump stays in flight until they are let go */
	raf: window.requestAnimationFrame.bind(window),
	hold: () => { const q = (L.held = new Map()); let id = 1e9; window.requestAnimationFrame = (f) => (q.set(++id, f), id); const cancel = window.cancelAnimationFrame.bind(window); window.cancelAnimationFrame = (i) => (q.delete(i) ? undefined : cancel(i)); },
	letGo: () => { window.requestAnimationFrame = L.raf; for (const f of L.held.values()) L.raf(f); L.held.clear(); },
}; true`;
const load = async (width, height, touch) => {
	await app.cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: touch });
	await app.cdp("Emulation.setTouchEmulationEnabled", { enabled: touch, maxTouchPoints: 5 });
	await app.cdp("Page.navigate", { url: `${app.host().origin}/?w=${width}` });
	await waitUntil(async () => (await q("window.L === undefined && window.__kisoOpenWork !== undefined && window.__kiso !== undefined")) === true, 20_000);
	await q(LIB);
};
const open = (id, decisionId) => q(`window.__kisoOpenWork(${JSON.stringify({ key, sessionId: id, ...(decisionId === undefined ? {} : { decisionId }) })})`);
const shown = (id, turns) => waitUntil(async () => (await q(`document.querySelector("[data-turn]") !== null && L.turns().length >= ${turns} && window.__kiso.loaded() && L.turns().some((t) => t.textContent.includes("Line 0 asks")) && window.__at === ${JSON.stringify(id)}`)) === true, 20_000);
const go = async (id, turns, decisionId) => (await q(`window.__at = ${JSON.stringify(id)}; window.__was = window.__kiso`), await open(id, decisionId), await waitUntil(() => q("window.__kiso !== window.__was")), await shown(id, turns));
const wheel = async (dy) => {
	const from = await q("L.el().scrollTop");
	const at = await q("(() => { const r = L.el().getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
	await app.cdp("Input.dispatchMouseEvent", { type: "mouseWheel", ...at, deltaX: 0, deltaY: dy });
	await waitUntil(async () => (await q("L.el().scrollTop")) !== from);
	await q("L.still()");
};
const place = () => q(`(() => { const b = L.block(), t = b.closest("[data-turn]"); window.__place = { turn: t.dataset.turn, n: [...t.querySelectorAll(".me, .ans > *")].indexOf(b), top: b.getBoundingClientRect().top }; return true; })()`);
const off = () => q(`(() => { const t = document.querySelector('[data-turn="' + __place.turn + '"]'); return t.querySelectorAll(".me, .ans > *")[__place.n].getBoundingClientRect().top - __place.top; })()`);

for (const [id, width, height, touch] of [["desk", 1500, 900, false], ["phone", 390, 844, true]]) {
	const at = `${width} px`;
	await load(width, height, touch);
	await go(id, TURNS);
	await q("L.still()");
	const drawn = await q("JSON.stringify([L.turns().map(L.drawn).filter(Boolean).length, L.drawn(L.turns().at(-1)), L.drawn(L.turns()[0]), Math.abs(L.gap()) <= 1])").then(JSON.parse);
	check(drawn[0] < TURNS / 2 && drawn[1] && !drawn[2] && drawn[3], `${at}: the Work opens at its end, the last turn drawn and the turns out of sight not (${drawn})`);

	// up through turns never drawn, each taking its real height as it comes: the text moves by what was scrolled
	const moves = [];
	for (let i = 0; i < 30; i++) {
		const b = await q("(window.__b = L.block(), __b.getBoundingClientRect().top)");
		await wheel(-500);
		moves.push(Math.round((await q("__b.getBoundingClientRect().top")) - b));
	}
	check(moves.every((m) => Math.abs(m - 500) <= 1), `${at}: each turn of the wheel by 500 px, past turns never drawn, moves the text by 500 px (${moves})`);

	// the remembered place: far up, left and come back to; the page is drawn anew, so its turn was never drawn
	await q("L.el().scrollTop = L.el().scrollHeight * 0.4; L.still()");
	await wheel(-120);
	await place();
	await go("other", 1);
	await go(id, TURNS);
	await q("L.still()");
	const back = await off();
	check(Math.abs(back) <= 2 && (await q("L.forced()")) === 0, `${at}: back on the Work, the jump to a turn never drawn lands where the person was (${back} px off), and no turn is left forced`);

	// held in flight: the person's wheel ends it, at once and for good
	await go("other", 1);
	await q("L.hold()");
	await go(id, TURNS);
	const inFlight = await q("L.forced()");
	const from = await q("L.el().scrollTop");
	const mid = await q("(() => { const r = L.el().getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()");
	await app.cdp("Input.dispatchMouseEvent", { type: "mouseWheel", ...mid, deltaX: 0, deltaY: -300 });
	await waitUntil(async () => (await q("L.el().scrollTop")) !== from);
	const ended = await q("L.forced()");
	await q("L.letGo(); L.still()");
	const moved = await off();
	check(inFlight === 1 && ended === 0 && Math.abs(moved - 300) <= 2, `${at}: a wheel ends a jump in flight (${inFlight} turn forced, then ${ended}) and the page stays where the person went (${moved} of 300 px)`);

	// held in flight, and the Work is left
	await place();
	await go("other", 1);
	await q("L.hold()");
	await go(id, TURNS);
	await q("window.__turn = L.turns().find((t) => t.style.contentVisibility !== ''); true");
	const left = await q("window.__turn !== undefined");
	await q("window.__at = 'other'; window.__was = window.__kiso; true");
	await open("other");
	await waitUntil(() => q("window.__turn?.isConnected === false"));
	check(left && (await q("window.__turn.style.contentVisibility")) === "", `${at}: leaving the Work ends a jump in flight too`);
	await q("L.letGo(); true");
	await shown("other", 1);
	await go(id, TURNS);
	await q("L.still()");

	// an approval opens while the person reads above: nothing moves, and the running turn is drawn though it is out of sight
	await place();
	const s = clientFor(app.host()).session(id);
	await s.run("run a command");
	await waitUntil(async () => (await app.count("[data-kind=ask][data-decision]")) === 1, 20_000);
	await q("L.still()");
	const held = await q("JSON.stringify([L.drawn(L.turns().at(-1)), L.card()])").then(JSON.parse);
	check(Math.abs(await off()) <= 1 && held[0] && !held[1], `${at}: an approval that opens below leaves the reader where they are (${await off()} px), its turn drawn out of sight (${held})`);

	// its notification: from another Work, with the jump to the remembered place still in flight when the card is looked for
	const { decisionId } = (await s.state()).pendingApprovals[0];
	await go("other", 1);
	await q("L.hold()");
	await go(id, TURNS, decisionId);
	await waitUntil(() => q("L.turns().at(-1).style.contentVisibility === 'visible'"));
	const two = await q("L.forced()");
	await q("L.letGo(); L.still()");
	const card = await q("JSON.stringify([L.card(), L.forced()])").then(JSON.parse);
	check(two === 1 && card[0] && card[1] === 0, `${at}: the notification's jump replaces the one in flight and ends with the whole card in view (${two}, ${card})`);
	// and from far above, in the Work already open
	await q("document.activeElement.blur(); L.el().scrollTop = 0; L.still()");
	const away = await q("L.card()");
	await open(id, decisionId);
	const came = await waitUntil(() => q("L.card() && document.activeElement?.dataset.act === 'allow'"));
	await q("L.still()");
	check(!away && came && (await q("L.card()")) && (await q("L.forced()")) === 0, `${at}: from the top of the open Work the card comes into view and stays, Allow focused`);

	// find, and the attached file's viewer, over the whole window; on a desktop also beside an open panel
	await q("L.el().scrollTop = L.el().scrollHeight; L.still()");
	const found = await q(`(() => { const t = L.turns()[9], was = L.drawn(t); getSelection().removeAllRanges(); const hit = window.find("Turn 9 paragraph 20", false, false, true); return JSON.stringify([was, hit, getSelection().anchorNode?.parentElement?.closest("[data-turn]") === t]); })()`).then(JSON.parse);
	check(!found[0] && found[1] && found[2], `${at}: find reaches a turn that is not drawn (${found})`);
	for (const panel of touch ? [false] : [false, true]) {
		if (panel) (await app.click("[data-act=workbench]"), await waitUntil(async () => (await app.count("[data-open=files]")) === 1), await app.click("[data-open=files]"), await waitUntil(async () => (await app.count(".bench[data-open]")) === 1));
		await q("L.el().scrollTop = 0; L.still()");
		await q("(() => { const f = document.querySelector('.me-file'); f.focus(); f.click(); })()");
		await waitUntil(async () => (await app.count("[data-kind=file-viewer]")) === 1);
		const over = await q(`[[4, 4], [innerWidth - 4, 4], [4, innerHeight - 4], [innerWidth - 4, innerHeight - 4]].every(([x, y]) => document.elementFromPoint(x, y)?.closest("[data-kind=file-viewer]") !== null)`);
		for (const type of ["rawKeyDown", "keyUp"]) await app.cdp("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
		const closed = await waitUntil(async () => (await app.count("[data-kind=file-viewer]")) === 0);
		check(over && closed && (await q("document.activeElement.classList.contains('me-file')")), `${at}: an attached file's viewer covers the window${panel ? " beside an open panel" : ""}; Esc closes it and the focus is on the file again`);
	}
	// the column changes its width, under every turn drawn: the sizes looked at then start no loop
	if (!touch) for (let i = 0; i < 2; i++) (await app.click("[data-act=sidebar]"), await q("L.still()"));
	check((await q("window.__errors.join()")) === "", `${at}: no error on the page (${await q("window.__errors.join()")})`);
}
await app.close();
verdict();
process.exit(process.exitCode ?? 0);
