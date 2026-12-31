import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onIphoneViewed, openIphoneViewer } from "../apps/web/src/renderer/state/in-app.js";

beforeEach(() => {
	const events = new EventTarget(); // the page's window, for the viewer's answers
	vi.stubGlobal("addEventListener", events.addEventListener.bind(events));
	vi.stubGlobal("removeEventListener", events.removeEventListener.bind(events));
});
afterEach(() => vi.unstubAllGlobals());

const app = (sent: unknown[]): void => vi.stubGlobal("window", { webkit: { messageHandlers: { kiso: { postMessage: (m: unknown) => sent.push(m) } } } });

describe("a page, a PDF, a video or a sound in Kiso for iPhone opens in the app's own viewer (ADR-0066 § 4, amended)", () => {
	it("asks the phone's own door for a ticket and hands the app that alone, never an address on the computer", async () => {
		const sent: unknown[] = [], asked: [string, RequestInit | undefined][] = [];
		app(sent);
		vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => (asked.push([url, init]), new Response(JSON.stringify({ ticket: "t".repeat(22), name: "report.html", kind: "page" }))));
		expect(await openIphoneViewer("k1", "out/report.html", [["page", "Preview"], ["source", "Code"]])).toBeNull();
		expect(asked.map(([u, i]) => [u, i?.method, JSON.parse(String(i?.body))])).toEqual([["/desk/device-viewer", "POST", { key: "k1", path: "out/report.html" }]]);
		expect(sent).toEqual([{ open: "preview", ticket: "t".repeat(22), name: "report.html", kind: "page", modes: [["page", "Preview"], ["source", "Code"]] }]);
	});
	it("says in words why not when the computer refuses, and sends the app nothing", async () => {
		const sent: unknown[] = [];
		app(sent);
		vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ message: "not a page, a PDF or a video" }), { status: 400 }));
		expect(await openIphoneViewer(null, "notes.md", [])).toMatch(/./);
		expect(sent).toEqual([]);
	});
	it("asks anew by itself when the viewer says its ticket ended, from a reply as from the panel, and only for the last one opened", async () => {
		const sent: { ticket?: string }[] = [], asked: string[] = [], target = new EventTarget();
		app(sent);
		vi.stubGlobal("addEventListener", target.addEventListener.bind(target));
		vi.stubGlobal("removeEventListener", target.removeEventListener.bind(target));
		let n = 0;
		vi.stubGlobal("fetch", async (_u: string, init?: RequestInit) => (asked.push(JSON.parse(String(init?.body)).path), new Response(JSON.stringify({ ticket: String(n++).padStart(22, "t"), name: "clip.mp4", kind: "video" }))));
		await openIphoneViewer(null, "out/old.mp4", []);
		await openIphoneViewer(null, "out/clip.mp4", []);
		target.dispatchEvent(new CustomEvent("kiso-viewed", { detail: "again" }));
		await vi.waitFor(() => expect(sent.length).toBe(3));
		expect(asked).toEqual(["out/old.mp4", "out/clip.mp4", "out/clip.mp4"]);
		target.dispatchEvent(new CustomEvent("kiso-viewed", { detail: "source" }));
		await new Promise((r) => setTimeout(r, 20));
		expect(sent.length).toBe(3);
	});
	it("hears the mode the person chose in the viewer, until it stops listening", () => {
		const target = new EventTarget(), heard: string[] = [];
		vi.stubGlobal("addEventListener", target.addEventListener.bind(target));
		vi.stubGlobal("removeEventListener", target.removeEventListener.bind(target));
		const stop = onIphoneViewed((m) => heard.push(m));
		target.dispatchEvent(new CustomEvent("kiso-viewed", { detail: "source" }));
		stop();
		target.dispatchEvent(new CustomEvent("kiso-viewed", { detail: "changes" }));
		expect(heard).toEqual(["source"]);
	});
});
