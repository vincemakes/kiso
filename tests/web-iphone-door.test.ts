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

describe("a phone's words", () => {
	it("name the computer as the iPhone app paired with it, else as the page was opened at it, and say This computer only at a loopback or bare address", async () => {
		const { hereName } = await import("../apps/web/src/renderer/state/phone.js");
		vi.stubGlobal("document", { documentElement: { dataset: { computer: "Studio" } } });
		vi.stubGlobal("location", { hostname: "127.0.0.1" });
		expect(hereName()).toBe("Studio"); // as the iPhone app paired with it
		vi.stubGlobal("document", { documentElement: { dataset: {} } });
		for (const [host, name] of [["studio.example.ts.net", "studio"], ["studio", "studio"], ["localhost", "This computer"], ["127.0.0.1", "This computer"], ["[::1]", "This computer"]]) {
			vi.stubGlobal("location", { hostname: host });
			expect(hereName()).toBe(name);
		}
	});
	it("say Can't reach by name, and ask a finger for no key", async () => {
		const { t } = await import("../apps/web/src/renderer/i18n/index.js");
		const { downWords } = await import("../apps/web/src/renderer/state/phone.js");
		vi.stubGlobal("document", { documentElement: { dataset: {} } });
		for (const [host, said] of [["studio.example.ts.net", "Can't reach studio"], ["127.0.0.1", "Can't reach this computer"], ["localhost", "Can't reach this computer"]]) {
			vi.stubGlobal("location", { hostname: host });
			expect(downWords()).toBe(said);
		}
		expect([t.qNextTap, t.qSubmit]).toEqual(["Next", "Submit"]);
		for (const words of [t.inputRunningTap, t.stallBodyTap, t.rewindBusyTap, t.qNextTap, t.qSubmit]) expect(words).not.toMatch(/Esc|\u2318|\u21a9/);
	});
	it("tell the app the link is down with the one message it reads for that", async () => {
		const { tellIphoneDown } = await import("../apps/web/src/renderer/state/in-app.js");
		const sent: unknown[] = [];
		vi.stubGlobal("window", { webkit: { messageHandlers: { kiso: { postMessage: (m: unknown) => sent.push(m) } } } });
		tellIphoneDown();
		expect(sent).toEqual([{ link: "down" }]);
		vi.stubGlobal("window", {});
		expect(() => tellIphoneDown()).not.toThrow();
	});
});
