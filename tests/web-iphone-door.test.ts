import { afterEach, describe, expect, it, vi } from "vitest";
import { inIphoneApp, openIphoneSettings } from "../apps/web/src/renderer/state/in-app.js";

afterEach(() => vi.unstubAllGlobals());

describe("the page's door to Kiso for iPhone's own Settings", () => {
	it("is there only in the iPhone app's web view, which alone has the kiso message handler", () => {
		vi.stubGlobal("window", {});
		expect(inIphoneApp()).toBe(false);
		vi.stubGlobal("window", { webkit: { messageHandlers: {} } }); // another app's web view
		expect(inIphoneApp()).toBe(false);
		vi.stubGlobal("window", { webkit: { messageHandlers: { kiso: { postMessage: () => undefined } } } });
		expect(inIphoneApp()).toBe(true);
	});
	it("asks the app for its Settings with the one message it reads, and does nothing elsewhere", () => {
		const sent: unknown[] = [];
		vi.stubGlobal("window", { webkit: { messageHandlers: { kiso: { postMessage: (m: unknown) => sent.push(m) } } } });
		openIphoneSettings();
		expect(sent).toEqual([{ open: "settings" }]);
		vi.stubGlobal("window", {});
		expect(() => openIphoneSettings()).not.toThrow();
	});
});
