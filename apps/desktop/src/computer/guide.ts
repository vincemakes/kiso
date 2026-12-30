import { BrowserWindow, nativeImage, screen, shell } from "electron";
import { readlinkSync, symlinkSync, unlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Answer, HelperLink } from "./helper.js";
import type { Rect } from "./place.js";
import { type Aside, asideWords, asksFirst, caller, eraOf, WIDE, barPlace, barWords, cardWords, drags, follow, fresh, type GuideState, keyOf, listPoint, logoShown, pageOf, type Permissions, type Settings, type Step, stepOf } from "./place.js";

/**
 * The permission guide (ADR-0071), on the model's first real use of Kiso Computer or when macOS asks again after an update. A card
 * (Not now / Continue); then System Settings opens at the page, a small bar stands under its window, and a see-through logo shows the
 * way into the list. The person drags the real app in from the bar; the guide sees each grant by itself (the helper's status, which
 * never makes macOS prompt), turns to the next page, and ends with a tick. Nothing is drawn inside System Settings but the passing
 * logo, which takes no clicks and is gone during a drag and whenever macOS may ask for a password. Its page has no preload, and says
 * what the person chose only by its address. Nothing calls this in a normal run.
 */
export type Outcome = "done" | "not_now" | "failed";
export interface GuideOptions {
	/** main's own link to Kiso Computer, started again if it ended (macOS's "Quit & Reopen" after Screen Recording ends it). Only one
	 *  Kiso Computer runs for a user (it holds a lock), so this is never a second one; closing it is the guide's end, not main's. */
	connect: () => Promise<HelperLink | { failed: string }>;
	/** The copy the person drags in: the very app the permissions are for. */
	app: string;
	/** Kiso's logo: an image file, or an .icns (read through macOS's previews). */
	icon: string;
	updated?: boolean;
	open?: (url: string) => Promise<unknown>;
	/** Each state shown, for the proofs' pictures. */
	shown?: (state: string, windows: Record<string, BrowserWindow>) => Promise<void>;
}

const PANE: Record<Exclude<Step, "done">, string> = { accessibility: "Privacy_Accessibility", screenRecording: "Privacy_ScreenCapture" };
const page = fileURLToPath(new URL("./guide.html", import.meta.url));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function view(name: string, width: number, height: number): BrowserWindow {
	const card = name === "card";
	const w = new BrowserWindow({ width, height, show: false, frame: false, transparent: true, resizable: false, hasShadow: false, fullscreenable: false, skipTaskbar: true, focusable: card, alwaysOnTop: !card, acceptFirstMouse: true, webPreferences: { sandbox: true, contextIsolation: true, partition: "kiso-guide" } });
	if (!card) {
		w.setAlwaysOnTop(true, "floating");
		w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
	}
	if (name === "ghost") w.setIgnoreMouseEvents(true);
	return w;
}

export async function guide(o: GuideOptions): Promise<Outcome> {
	const logo = await nativeImage.createThumbnailFromPath(o.icon, { width: 184, height: 184 }).catch(() => nativeImage.createFromPath(o.icon));
	const windows = { card: view("card", 460, 390), bar: view("bar", 420, 84), ghost: view("ghost", 10, 10) };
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
	// macOS may end Kiso Computer at the Screen Recording grant ("Quit & Reopen"): connected again, and the guide goes on
	const helper = caller(await o.connect(), o.connect, sleep), call = helper.call as (req: Record<string, unknown>) => Promise<Answer>;
	// the drag is Kiso Computer's own, from a see-through panel over the bar's icon (Drag.swift): Electron's offers copy alone
	const icon = (at: Rect | null, picture?: number): Promise<GuideState> => call({ call: "guide", icon: at && [at.x + 12, at.y + 10, 64, 64], ...(picture !== undefined ? { picture } : {}) }) as Promise<GuideState>;
	// once a drop was not taken, the bar offers +; its picker opens at Applications, so a link to the copy stands there meanwhile. It is
	// made only where nothing lies, and only a link to this copy is ever removed
	const LINK = "/Applications/Kiso Computer.app", unlink = (): void => void ((() => { try { return readlinkSync(LINK) === o.app; } catch { return false; } })() && unlinkSync(LINK));
	unlink();
	const known: Partial<Record<Step, string>> = {};
	let plus: Aside | null = null;
	const end = async (out: Outcome): Promise<Outcome> => {
		unlink();
		const link = helper.now();
		if (!("failed" in link)) await link.call({ call: "guide", icon: null }).catch(() => undefined);
		for (const w of Object.values(windows)) w.destroy();
		if (!("failed" in link)) link.close();
		return out;
	};
	if ("failed" in helper.now()) return end("failed");

	// read first: with nothing left to allow there is no card at all, and the card and the bar say how many drags are left
	let perms = (await call({ call: "status" })) as Permissions;
	if (perms.ok !== true) return end("failed");
	const pictured = perms.screenRecording === true;
	const n = drags(perms);
	if (n === 0) return end("done");
	const ask = async (mode: "first" | "updated" | "closed"): Promise<boolean> => {
		await icon(null);
		windows.bar.hide();
		windows.ghost.hide();
		await say(windows.card, `card(...${JSON.stringify(cardWords(mode, drags(perms)))})`);
		windows.card.center();
		windows.card.show();
		await shown(`card-${mode}`);
		const choice = await hear("continue", "not-now");
		windows.card.hide();
		return choice === "continue";
	};
	if (!(await ask(o.updated === true ? "updated" : "first"))) return end("not_now");

	const era = eraOf(process.getSystemVersion());
	let asked = false;
	for (let step = stepOf(perms); step !== "done"; step = stepOf(perms)) {
		let opened = 0;
		const open = (): Promise<unknown> => ((opened = Date.now()), (o.open ?? shell.openExternal)(`x-apple.systempreferences:com.apple.preference.security?${PANE[step]}`));
		// on 27.3 the one ask lists Kiso Computer under Recently Requested; before the page opens, as the page may read its list only then
		if (asksFirst(step, era, asked)) (asked = true), await call({ call: "guide", icon: null, ask: true });
		await open();
		await say(windows.bar, `step(${JSON.stringify(step)}, ${JSON.stringify(barWords(step, n))})`);
		let tick = 0, way = "", watch = fresh(), said: string, dragging = false, keyed = false, saying: Aside | null | undefined;
		for (; stepOf(perms) === step; tick++) {
			const s = (await call({ call: "settings" })) as Settings;
			[said, watch] = follow(watch, s);
			if (said === "failed") return end("failed");
			if (said === "closed") {
				// System Settings closed half way: asked again, and opened again on Continue, with a cold start's wait again
				if (!(await ask("closed"))) return end("not_now");
				await (o.open ?? shell.openExternal)(`x-apple.systempreferences:com.apple.preference.security?${PANE[step]}`);
				watch = fresh();
			}
			if (said !== "here" || s.window == null) {
				await icon(null);
				await sleep(100);
				continue;
			}
			const bar = barPlace(s.window, screen.getDisplayMatching(s.window).workArea, keyed ? WIDE : undefined);
			windows.bar.setBounds(bar);
			if (!windows.bar.isVisible()) {
				windows.bar.showInactive();
				await shown(`bar-${step}`);
			}
			const g = await icon(plus === null ? bar : null);
			if (g.ended === "none" && plus === null) plus = (() => { try { return symlinkSync(o.app, LINK), "plus" as const; } catch { return shell.showItemInFolder(o.app), "finder" as const; } })();
			// a title seen a second after the guide opened the page is that page's, in the Mac's language; until then none is known
			const settled = Date.now() - opened > 1_200;
			if (settled && typeof g.page === "string" && g.page !== "" && known[step] === undefined) known[step] = g.page;
			if (g.drag === "on" && !dragging) (await say(windows.bar, "dragging()"), void o.shown?.("drag", windows));
			if (typeof g.ended === "string") (await say(windows.bar, "dropped()"), void o.shown?.(`dropped ${g.ended}`, windows), void o.shown?.("dropped", windows));
			dragging = g.drag === "on";
			// besides its step the bar says: the sheet after the add, or that the person reads another page (it never turns the page itself)
			const page = settled ? pageOf(g.page, known) : null, aside: Aside | null = step === "accessibility" && (s.windows ?? 0) > 1 && s.password !== true ? "sheet" : page !== null && page !== step ? "away" : plus;
			if (aside !== saying) {
				await say(windows.bar, aside === null ? `step(${JSON.stringify(step)}, ${JSON.stringify(barWords(step, n))})` : `step("note", ${JSON.stringify(asideWords(aside, step, String(g.page ?? "")))})`);
				keyed = keyOf(aside, step, page) !== null;
				await say(windows.bar, `key(${JSON.stringify(keyOf(aside, step, page))})`);
				if (saying !== undefined && aside !== null) await shown(`${aside}-${step}`);
				saying = aside;
			}
			if (heard.includes("again")) (heard.splice(heard.indexOf("again"), 1), await open());
			if (plus === null && logoShown(s, dragging)) {
				const to = listPoint(s.window), from = { x: bar.x + 52, y: bar.y + 42 };
				const box = { x: Math.min(from.x, to.x) - 60, y: Math.min(from.y, to.y) - 60, width: Math.abs(from.x - to.x) + 120, height: Math.abs(from.y - to.y) + 120 };
				const next = JSON.stringify([from.x - box.x, from.y - box.y, to.x - box.x, to.y - box.y]);
				if (next !== way) {
					windows.ghost.setBounds(box);
					await say(windows.ghost, `way(${next})`);
					way = next;
				}
				if (!windows.ghost.isVisible()) {
					windows.ghost.showInactive();
					await shown(`logo-${step}`);
				}
			} else windows.ghost.hide();
			if (tick % 10 === 0) perms = (await call({ call: "status" })) as Permissions;
			await sleep(100);
		}
		windows.ghost.hide();
		await say(windows.bar, "key(null)");
		// Screen Recording allowed just now: macOS asks once more at the first picture, so one small picture of the bar is taken here,
		// the bar saying so beforehand, and its dot turns green only after the answer: one visit to Settings, never in a run
		const id = Number(/^window:(\d+):/.exec(windows.bar.getMediaSourceId())?.[1]);
		if (step === "screenRecording" && !pictured && windows.bar.isVisible() && id > 0) {
			await say(windows.bar, `step("note", ${JSON.stringify(asideWords("picture", step))})`);
			await shown("picture");
			for (const until = Date.now() + 120_000; Date.now() < until; await sleep(200)) if (!["pending", undefined, null].includes((await icon(null, id)).picture)) break;
		}
		await say(windows.bar, `done(${JSON.stringify(step)})`);
	}
	await say(windows.bar, `step("finish", ${JSON.stringify(barWords("finish", n))})`);
	await say(windows.bar, "finish()");
	if (windows.bar.isVisible()) await shown("finish");
	await sleep(1_600);
	return end("done");
}
