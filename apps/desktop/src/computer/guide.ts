import { BrowserWindow, nativeImage, screen, shell } from "electron";
import { execFile } from "node:child_process";
import { readlinkSync, symlinkSync, unlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Answer, HelperLink } from "./helper.js";
import type { Rect } from "./place.js";
import { afterQuestion, arrival, arrive, cameBy, settledAt, asideWords, asking, asks, barOf, caller, cardPlace, cardWords, eraOf, follow, fresh, type GuideState, HOLD, left, light, litFrom, NAME, pageOf, type Permissions, questionOf, seenOf, type Settings, type Step, stepOf, stepsFor, questionDone } from "./place.js";

/**
 * The permission guide (ADR-0071), on the model's first real use of Kiso Computer Use or when macOS asks again after an update. A card
 * (Not now / Continue); on Continue the helper asks macOS once (27.3: it is then under Recently Requested), and System Settings opens
 * at the page. A step card stands beside its window with that system's numbered steps; the guide sees each grant by itself (the
 * helper's status, read afresh), turns to the next page, and ends with both ticks. Nothing is drawn inside System Settings. Its page
 * has no preload, and says what the person chose only by its address. Nothing calls this in a normal run.
 */
export type Outcome = "done" | "not_now" | "failed";
export interface GuideOptions {
	/** main's own link to Kiso Computer Use, started again if it ended (macOS's "Quit & Reopen" after Screen Recording ends it). Only one
	 *  Kiso Computer Use runs for a user (it holds a lock), so this is never a second one; closing it is the guide's end, not main's. */
	connect: () => Promise<HelperLink | { failed: string }>;
	/** The copy the permissions are for, linked into Applications while the guide runs (its chooser opens there). */
	app: string;
	/** Kiso's logo: an image file, or an .icns (read through macOS's previews). */
	icon: string;
	updated?: boolean;
	open?: (url: string) => Promise<unknown>;
	/** Each state shown, for the proofs' pictures. */
	shown?: (state: string, windows: Record<string, BrowserWindow>) => Promise<void>;
	/** The pids of a process of this user by its name (Settings' Privacy & Security extension, System Settings itself): the one sign,
	 *  before any grant, that the page opened has come. */
	processes?: (name: string) => Promise<number[]>;
}

const PANE: Record<Exclude<Step, "done">, string> = { accessibility: "Privacy_Accessibility", screenRecording: "Privacy_ScreenCapture" };
const page = fileURLToPath(new URL("./guide.html", import.meta.url));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const STEPS = { width: 380, height: 420 };
const processes = (name: string): Promise<number[]> => new Promise((r) => execFile("/usr/bin/pgrep", ["-x", "-U", String(process.getuid?.()), name], { timeout: 2_000 }, (_e, out) => r(String(out ?? "").split("\n").filter((l) => l !== "").map(Number))));

function view(name: "card" | "steps", width: number, height: number): BrowserWindow {
	const card = name === "card";
	const w = new BrowserWindow({ width, height, show: false, frame: false, transparent: true, resizable: false, hasShadow: false, fullscreenable: false, skipTaskbar: true, focusable: card, alwaysOnTop: !card, acceptFirstMouse: true, webPreferences: { sandbox: true, contextIsolation: true, partition: "kiso-guide" } });
	if (!card) {
		w.setAlwaysOnTop(true, "floating");
		w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
	}
	return w;
}

export async function guide(o: GuideOptions): Promise<Outcome> {
	const logo = await nativeImage.createThumbnailFromPath(o.icon, { width: 184, height: 184 }).catch(() => nativeImage.createFromPath(o.icon));
	const windows = { card: view("card", 460, 390), steps: view("steps", STEPS.width, STEPS.height) };
	const heard: string[] = [];
	for (const [name, w] of Object.entries(windows)) {
		w.webContents.on("did-navigate-in-page", (_e, url) => void heard.push(new URL(url).hash.slice(1)));
		await w.loadFile(page, { hash: name });
		await w.webContents.executeJavaScript(`kiso.logo(${JSON.stringify(logo.toDataURL())})`);
	}
	const say = (w: BrowserWindow, js: string): Promise<unknown> => w.webContents.executeJavaScript(`kiso.${js}`).catch(() => undefined);
	const shown = async (state: string): Promise<void> => void (await o.shown?.(state, windows));
	const hear = async (...want: string[]): Promise<string> => {
		for (;;) {
			const at = heard.findIndex((h) => want.includes(h));
			if (at >= 0) return heard.splice(at, 1)[0] as string;
			await sleep(50);
		}
	};
	// macOS may end Kiso Computer Use at the Screen Recording grant ("Quit & Reopen"): connected again, and the guide goes on
	const helper = caller(await o.connect(), o.connect, sleep), call = helper.call as (req: Record<string, unknown>) => Promise<Answer>;
	const guided = (req: Record<string, unknown> = {}): Promise<GuideState> => call({ call: "guide", ...req }) as Promise<GuideState>;
	// the chooser behind + opens at Applications, so a link to the copy stands there while the guide runs. It is made only where
	// nothing lies, and only a link to this copy is ever removed
	const LINK = `/Applications/${NAME}.app`, unlink = (): void => void ((() => { try { return readlinkSync(LINK) === o.app; } catch { return false; } })() && unlinkSync(LINK));
	unlink();
	const known: Partial<Record<Step, string>> = {};
	const end = async (out: Outcome): Promise<Outcome> => {
		unlink();
		for (const w of Object.values(windows)) w.destroy();
		const link = helper.now();
		if (!("failed" in link)) link.close();
		return out;
	};
	if ("failed" in helper.now()) return end("failed");

	// read first: with nothing left to allow there is no card at all, and the card says how many permissions are left
	let perms = (await call({ call: "status" })) as Permissions;
	if (perms.ok !== true) return end("failed");
	const pictured = perms.screenRecording === true;
	const n = left(perms), era = eraOf(process.getSystemVersion());
	const ask = async (mode: "first" | "updated" | "closed"): Promise<boolean> => {
		windows.steps.hide();
		await say(windows.card, `card(...${JSON.stringify([...cardWords(mode, left(perms)), NAME])})`);
		windows.card.center();
		windows.card.show();
		await shown(`card-${mode}`);
		const choice = await hear("continue", "not-now");
		windows.card.hide();
		return choice === "continue";
	};
	if (n === 0) return end("done");
	if (!(await ask(o.updated === true ? "updated" : "first"))) return end("not_now");
	try { symlinkSync(o.app, LINK); } catch { /* something lies there: left as it is */ }

	// the card: the permission's page by its name on this system, its steps (the lit one, those before it ticked), the two ticks, and
	// one aside when there is one (Screen Recording's tick waits for the answer to macOS's one more question, at the first picture).
	// `done` and `now` count from the permission's first step; the page is given the steps from `from` on
	const draw = async (step: Exclude<Step, "done">, aside: [string, string] | null, done = 0, pending = false, from = 0, now: number | null = null): Promise<void> => {
		const s = stepsFor(step, era), at = Math.min(n, n - left(perms) + 1);
		await say(windows.steps, `steps(${JSON.stringify({ name: NAME, count: `${at} of ${n}`, page: s.page, steps: s.steps.slice(from), draws: s.draws.slice(from), note: now !== null && now === s.noteAt ? s.note : "", now: now === null ? null : now - from, done: Math.max(0, done - from), bar: barOf(step, Math.min(1, done / s.steps.length), { screenRecording: perms.screenRecording === true && !pending }), perms: { accessibility: perms.accessibility === true, screenRecording: perms.screenRecording === true && !pending }, aside })})`);
	};
	// the hold: a given permission's steps all ticked this long, unless macOS asks meanwhile
	const hold = async (base: number): Promise<void> => {
		for (const until = Date.now() + HOLD; Date.now() < until; await sleep(100)) if (asking((await call({ call: "settings" })) as Settings, base)) return;
	};
	const fit = async (win: Settings["window"] | undefined): Promise<void> => {
		if (win == null) return;
		// the card's words, not its height on the way there: a card that grows has room at once, one that shrinks keeps it a moment
		const tall = Number(await windows.steps.webContents.executeJavaScript(`document.querySelector("#steps .in").getBoundingClientRect().height`).catch(() => 0));
		const at = (h: number): Rect => cardPlace(win, screen.getDisplayMatching(win).workArea, { width: STEPS.width, height: Math.max(120, Math.ceil(h) + 32) });
		clearTimeout(shrink);
		windows.steps.setBounds(at(Math.max(tall, windows.steps.getBounds().height - 32)));
		shrink = setTimeout(() => !windows.steps.isDestroyed() && windows.steps.setBounds(at(tall)), 300);
	};
	let shrink: ReturnType<typeof setTimeout> | undefined;
	const asked = new Set<Step>();
	let last: Settings["window"] = null;
	for (let step = stepOf(perms); step !== "done"; step = stepOf(perms)) {
		// opened is not arrived: the extension's pids before the first open, the sign read until the page came (place.ts `arrive`)
		let prior: number[] = [], warm = false, come = arrival(), read = 0;
		const pids = (): Promise<number[]> => (o.processes ?? processes)("SecurityPrivacyExtension");
		const open = async (again = false): Promise<unknown> => {
			if (!again) (prior = await pids(), (warm = (await (o.processes ?? processes)("System Settings")).length > 0), (come = arrival()));
			return (o.open ?? shell.openExternal)(`x-apple.systempreferences:com.apple.preference.security?${PANE[step]}`);
		};
		// the one ask of this permission, before the page opens, as the page may read its list only then (ADR-0071 §3a)
		const kind = asked.has(step) ? null : asks(step, era);
		if (kind !== null) (asked.add(step), await guided({ ask: step }));
		let done = 0, from = 0;
		if (kind === "question") {
			// macOS's own question, beside which the card stands, waited for to come and go however long it is read; then the page
			// is opened here, whatever was answered: after a Deny the row is there all the same, and the list's step holds
			await draw(step, null, 0, false, 0, 0);
			let said: "wait" | "asked" | "none" = "wait";
			for (let w = { seen: false, ticks: 0 }; said === "wait"; ) {
				const q = questionOf((await call({ call: "settings" })) as Settings);
				[said, w] = afterQuestion(w, q != null);
				if (q != null) {
					await fit({ x: q[0], y: q[1], width: q[2], height: q[3] });
					if (!windows.steps.isVisible()) (windows.steps.showInactive(), await shown(`question-${step}`));
				}
				if (said === "wait") await sleep(100);
			}
			from = said === "none" ? questionDone : 0;
			done = said === "asked" ? questionDone : 0;
		}
		await open();
		let lit = litFrom(Math.max(done, from));
		await draw(step, null, lit.now, false, from, lit.now);
		let tick = 0, watch = fresh(), said: string, saying = "";
		for (; stepOf(perms) === step; tick++) {
			const s = (await call({ call: "settings" })) as Settings;
			[said, watch] = follow(watch, s);
			if (said === "failed") return end("failed");
			if (said === "closed") {
				// System Settings closed half way: asked again, and opened again on Continue, with a cold start's wait again
				if (!(await ask("closed"))) return end("not_now");
				await open();
				watch = fresh();
			}
			if (come.came === null && Date.now() - read >= 300) {
				read = Date.now();
				let again: boolean;
				[come, again] = arrive(come, { window: s.window != null, down: s.down === true, page: cameBy(prior, await pids(), warm) }, read);
				if (again) await open(true);
			}
			if (said !== "here" || s.window == null) {
				await sleep(100);
				continue;
			}
			const g = await guided();
			// a title seen a second after the page came is that page's, in the Mac's language; until then none is known
			const settled = settledAt(come, Date.now());
			if (settled && typeof g.page === "string" && g.page !== "" && known[step] === undefined) known[step] = g.page;
			const where = settled ? pageOf(g.page, known) : null, aside = where !== null && where !== step ? asideWords("away", stepsFor(step, era).page, String(g.page ?? "")) : null;
			// the lit step from what stands over the page; one going back may be the grant itself, so that is read first
			const before = lit.now;
			lit = light(step, era, lit, seenOf(s), Date.now());
			if (lit.now < before && stepOf((perms = (await call({ call: "status" })) as Permissions)) !== step) break;
			const key = JSON.stringify([aside, lit.now]);
			if (key !== saying) (await draw(step, aside, lit.now, false, from, lit.now), (saying = key), await fit(s.window), aside !== null && (await shown(`away-${step}`)));
			if (JSON.stringify(s.window) !== JSON.stringify(last)) (await fit(s.window), (last = s.window));
			if (!windows.steps.isVisible()) (windows.steps.showInactive(), await shown(`steps-${step}`));
			if (tick % 10 === 0) perms = (await call({ call: "status" })) as Permissions;
			await sleep(100);
		}
		// a permission given: every step ticked, held a second, the card turning at once if macOS asks meanwhile
		const all = stepsFor(step, era).steps.length, pending = step === "screenRecording" && !pictured;
		await draw(step, null, all, pending, from);
		// macOS's Quit & Reopen, after Screen Recording, may come just after the grant (60 ms on his visit): waited for a second, then
		// its step lit while it stands (2 min at most). If it ends the helper, the calls start a fresh one, and the grant is read again,
		// from the helper running then: done only when that one says so. With no sheet, that second was the hold
		let sheet = false;
		if (step === "screenRecording") {
			for (const since = Date.now(), until = since + 120_000; Date.now() < until; await sleep(100)) {
				const up = asking((await call({ call: "settings" })) as Settings, lit.base);
				if (up && !sheet) (await draw(step, null, all - 1, true, from, era === "override" ? all - 1 : null), (sheet = true));
				if (!up && (sheet || Date.now() - since >= HOLD)) break;
			}
			perms = (await call({ call: "status" })) as Permissions;
			if (sheet) await draw(step, null, all, pending, from);
		}
		if (step !== "screenRecording" || sheet) await hold(lit.base);
		// Screen Recording allowed just now: macOS asks once more at the first picture, so one small picture of the card is taken here,
		// the card saying so beforehand, and its tick shows only after the answer: one visit to Settings, never in a run
		const id = Number(/^window:(\d+):/.exec(windows.steps.getMediaSourceId())?.[1]);
		if (step === "screenRecording" && !pictured && windows.steps.isVisible() && id > 0) {
			await draw(step, asideWords("picture"), stepsFor(step, era).steps.length, true);
			await shown("picture");
			for (const until = Date.now() + 120_000; Date.now() < until; await sleep(200)) if (!["pending", undefined, null].includes((await guided({ picture: id })).picture)) break;
		}
	}
	await draw("screenRecording", asideWords("finish"), stepsFor("screenRecording", era).steps.length);
	if (windows.steps.isVisible()) (await fit(last), await shown("finish"));
	await sleep(1_600);
	return end("done");
}
