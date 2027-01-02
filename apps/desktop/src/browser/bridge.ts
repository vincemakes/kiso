import { ipcMain, type WebContents } from "electron";
import { annotate } from "./annotate.js";
import { admit, type TabEvent } from "./calls.js";
import type { Terminals } from "../terminal/view.js";
import type { BrowserTabs } from "@vincemakes/kiso-browser/main";

/**
 * The one door from kiso's page to main: its page tab, through the preload's `kisoBrowser` (preload.cts). Every call is checked by
 * calls.ts `admit` (who sent it, from which frame and origin, in what shape, about which tab) before anything is done, and the answer is
 * a tab id from main's registry or a refusal. Sites' views have no preload and cannot reach it. A terminal (terminal/view.ts) is placed and
 * closed here as a tab is; what is typed into it never comes this way.
 */

export const CALL = "kiso:browser";
/** asked once by the preload, synchronously: the host's origin if the asker is kiso's page, and whether the page tab is a real view */
export const OWN = "kiso:own-origin";
export const EVENT = "kiso:browser-event";

const read = <T>(get: () => T): T | undefined => {
	try {
		return get();
	} catch {
		return undefined;
	}
};

/** `view`: the page tab is a real view (unless KISO_DESKTOP_VIEW=0); off, the page keeps its frame and no call is heard. */
export function openBridge(tabs: BrowserTabs, terms: Terminals, page: WebContents, origin: () => string | undefined, view: boolean, computer?: { revoke(work: string, bundle: string): void; choose(work: string, call: string, level: "look" | "use"): boolean; show(work: string, page: string): Promise<void>; setup(): void; press(work: string, page: string, press: "stop" | "take" | "give"): Promise<void>; strip(work: string, page: string): Promise<void>; beside(): void }, apps?: { settings(): Promise<object>; turn(on: boolean): Promise<object> }): void {
	ipcMain.on(OWN, (event) => {
		const frame = read(() => event.senderFrame) ?? null;
		const ours = admit({ sender: event.sender, mainUi: page, frame, mainFrame: read(() => event.sender.mainFrame), frameOrigin: read(() => frame?.origin), hostOrigin: origin() }, { op: "open", url: "http://127.0.0.1/" }, () => undefined).ok;
		event.returnValue = { origin: ours ? origin() : "", view: ours && view };
	});
	if (!view) return;
	ipcMain.handle(CALL, (event, payload: unknown) => {
		const frame = read(() => event.senderFrame) ?? null;
		const admitted = admit({ sender: event.sender, mainUi: page, frame, mainFrame: read(() => event.sender.mainFrame), frameOrigin: read(() => frame?.origin), hostOrigin: origin() }, payload, (id) => tabs.owner(id) ?? terms.owner(id));
		if (!admitted.ok) return { error: admitted.reason };
		const call = admitted.call;
		if ("tab" in call && terms.owner(call.tab) !== undefined) {
			if (call.op === "close" || call.op === "end") return terms.close(call.tab, call.op === "close");
			if (call.op === "bounds") terms.bounds(call.tab, call.rect);
			else if (call.op === "front") terms.front(call.tab);
			else terms.back(call.tab);
			return {};
		}
		switch (call.op) {
			case "term":
				return terms.open(call.cwd, call.work);
			case "terms":
				return terms.list();
			case "revoke-app":
				return computer?.revoke(call.work, call.bundle), {};
			case "computer-level":
				return { chosen: computer?.choose(call.work, call.call, call.level) === true };
			case "computer-show":
				return computer?.show(call.work, call.page).then(() => ({}));
			case "computer-setup":
				return computer?.setup(), {};
			case "beside":
				return computer?.beside(), {};
			case "computer-press":
				return computer?.press(call.work, call.page, call.press).then(() => ({}));
			case "computer-strip":
				return computer?.strip(call.work, call.page).then(() => ({}));
			case "computer-settings":
				return apps?.settings() ?? {};
			case "computer-switch":
				return apps?.turn(call.on) ?? {};
			case "theme":
				return terms.theme({ dark: call.dark, ground: call.ground, ink: call.ink, mute: call.mute, line: call.line }), {};
			case "open":
				return tabs.openPerson(call.url);
			case "output":
				return tabs.openOutput(call.key, call.url);
			case "go":
				return tabs.go(call.tab, call.to), {};
			case "outside":
				return tabs.outside(call.tab), {};
			case "lift":
				return tabs.lift(call.on), terms.lift(call.on), {};
			case "models":
				return tabs.models(), {};
			case "navigate":
				return tabs.navigate(call.tab, call.url), {};
			case "bounds":
				return tabs.bounds(call.tab, call.rect), {};
			case "front":
				return tabs.front(call.tab), {};
			case "back":
				return tabs.back(call.tab), {};
			case "close":
			case "end":
				return tabs.close(call.tab), {};
			case "take":
			case "give":
				return tabs.take(call.tab, call.op === "give"), {};
			default:
				return annotate(tabs.get(call.tab), page.getZoomFactor(), call);
		}
	});
}

export const tell =
	(page: WebContents) =>
	(event: TabEvent): void =>
		void (!page.isDestroyed() && page.send(EVENT, event));
