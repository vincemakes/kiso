import { ipcMain, type WebContents } from "electron";
import { admit, type TabEvent } from "./calls.js";
import type { BrowserTabs } from "./tabs.js";

/**
 * The one door from kiso's page to main: its page tab, through the preload's `kisoBrowser` (preload.cts). Every call is checked by
 * calls.ts `admit` (who sent it, from which frame and origin, in what shape, about which tab) before anything is done, and the answer is
 * a tab id from main's registry or a refusal. Sites' views have no preload and cannot reach it.
 */

export const CALL = "kiso:browser";
export const EVENT = "kiso:browser-event";

const read = <T>(get: () => T): T | undefined => {
	try {
		return get();
	} catch {
		return undefined;
	}
};

export function openBridge(tabs: BrowserTabs, page: WebContents, origin: () => string | undefined): void {
	ipcMain.handle(CALL, (event, payload: unknown) => {
		const frame = read(() => event.senderFrame) ?? null;
		const admitted = admit({ sender: event.sender, mainUi: page, frame, mainFrame: read(() => event.sender.mainFrame), frameOrigin: read(() => frame?.origin), hostOrigin: origin() }, payload, (id) => tabs.owner(id));
		if (!admitted.ok) return { error: admitted.reason };
		const call = admitted.call;
		switch (call.op) {
			case "open":
				return tabs.openPerson(call.url);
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
		}
	});
}

export const tell =
	(page: WebContents) =>
	(event: TabEvent): void =>
		void (!page.isDestroyed() && page.send(EVENT, event));
