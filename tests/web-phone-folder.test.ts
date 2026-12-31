import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllGlobals());

const asked = (phone: boolean): string[] => {
	const urls: string[] = [];
	vi.stubGlobal("matchMedia", () => ({ matches: phone, addEventListener: () => undefined, removeEventListener: () => undefined }));
	vi.stubGlobal("fetch", (url: string) => (urls.push(String(url)), Promise.resolve(new Response(JSON.stringify({ cancelled: true }), { headers: { "content-type": "application/json" } }))));
	return urls;
};

describe("choosing a folder", () => {
	it("on a phone never asks for the computer's picker, which would open on the computer, even one beside it", async () => {
		const { askFolder } = await import("../apps/web/src/renderer/state/folders.js");
		const urls = asked(true);
		expect(await askFolder(false)).toBe(null);
		expect(urls.filter((u) => u.includes("/desk/pick-folder"))).toEqual([]);
	});
	it("with a mouse still asks for it first", async () => {
		const { askFolder } = await import("../apps/web/src/renderer/state/folders.js");
		const urls = asked(false);
		await askFolder(false);
		expect(urls.some((u) => u.includes("/desk/pick-folder"))).toBe(true);
	});
});
