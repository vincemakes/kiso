import { ipcMain, type WebContents } from "electron";
import { annotate } from "./annotate.js";
import { admit, type TabEvent } from "./calls.js";
import type { BrowserTabs } from "./tabs.js";

/**
 * The one door from kiso's page to main: its page tab, through the preload's `kisoBrowser` (preload.cts). Every call is checked by
 * calls.ts `admit` (who sent it, from which frame and origin, in what shape, about which tab) before anything is done, and the answer is
 * a tab id from main's registry or a refusal. Sites' views have no preload and cannot reach it.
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
export function openBridge(tabs: BrowserTabs, page: WebContents, origin: () => string | undefined, view: boolean): void {
	ipcMain.on(OWN, (event) => {
		const frame = read(() => event.senderFrame) ?? null;
		const ours = admit({ sender: event.sender, mainUi: page, frame, mainFrame: read(() => event.sender.mainFrame), frameOrigin: read(() => frame?.origin), hostOrigin: origin() }, { op: "open", url: "http://127.0.0.1/" }, () => undefined).ok;
		event.returnValue = { origin: ours ? origin() : "", view: ours && view };
	});
	if (!view) return;
	ipcMain.handle(CALL, (event, payload: unknown) => {
		const frame = read(() => event.senderFrame) ?? null;
		const admitted = admit({ sender: event.sender, mainUi: page, frame, mainFrame: read(() => event.sender.mainFrame), frameOrigin: read(() => frame?.origin), hostOrigin: origin() }, payload, (id) => tabs.owner(id));
		if (!admitted.ok) return { error: admitted.reason };
		const call = admitted.call;
		switch (call.op) {
			case "open":
				return tabs.openPerson(call.url);
			case "output":
				return tabs.openOutput(call.key, call.url);
			case "go":
				return tabs.go(call.tab, call.to), {};
			case "outside":
				return tabs.outside(call.tab), {};
			case "lift":
				return tabs.lift(call.on), {};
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
