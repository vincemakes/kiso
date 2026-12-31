import { afterEach, describe, expect, it, vi } from "vitest";
import { openIphoneViewer } from "../apps/web/src/renderer/state/in-app.js";

afterEach(() => vi.unstubAllGlobals());

describe("a page, a PDF, a video or a sound in Kiso for iPhone opens in the app's own viewer (ADR-0066 § 4, amended)", () => {
	it("hands the app the item and the panel's modes, and asks the computer for no address of its own", () => {
		const sent: unknown[] = [], asked: unknown[] = [];
		vi.stubGlobal("window", { webkit: { messageHandlers: { kiso: { postMessage: (m: unknown) => sent.push(m) } } } });
		vi.stubGlobal("fetch", (...a: unknown[]) => (asked.push(a), Promise.reject(new Error("no request"))));
		openIphoneViewer("k1", "out/report.html", [["page", "Preview"], ["source", "Code"]]);
		expect(sent).toEqual([{ open: "preview", key: "k1", path: "out/report.html", modes: [["page", "Preview"], ["source", "Code"]] }]);
		expect(asked).toEqual([]);
	});
	it("does nothing outside the app", () => {
		vi.stubGlobal("window", {});
		expect(() => openIphoneViewer(null, "out/clip.mp4", [])).not.toThrow();
	});
});
