// Under a conversation's composer nothing of the text shows again (owner, 2026-12-23): the strip from the tray's lower edge to the sheet's
// foot is the same picture with the stream and without it, wherever the text is scrolled to, in a wide window and at a phone's width. And
// the tray stands 8 px over the foot; at the end the last line is clear of it.
import { scratch, checker, launchApp, sleep, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("composer-foot");
const text = Array.from({ length: 60 }, (_, i) => `${i + 1}. **Row ${i + 1}** of a long answer, with \`code-${i}.md\` in it and words enough to run from one edge of the column to the other and on.`).join("\n");
const app = await launchApp({ data: scratch("foot-data"), workspace: scratch("foot-ws"), env: { KISO_WEB_SESSION: "foot" }, fauxScript: [{ events: [{ type: "text_delta", text }, { type: "stop", reason: "end_turn" }] }] });
await app.evaluate(`void window.__kiso.send("Go.")`);
await waitUntil(async () => (await app.count("[data-kind=reply-acts]")) > 0, 15_000);
for (const [name, width, height, touch] of [["wide", 1280, 800, false], ["phone", 390, 844, true]]) {
	await app.cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: touch });
	await app.cdp("Emulation.setTouchEmulationEnabled", { enabled: touch });
	await sleep(800);
	const box = await app.evaluate(`(() => { const c = document.querySelector(".comp").getBoundingClientRect(), s = document.querySelector(".scroll").getBoundingClientRect(); return { x: c.left, y: c.bottom, w: c.width, h: s.bottom - c.bottom }; })()`);
	// the tray's own words too: its lower corners are round, and the text's edge stands near them
	const strip = async () => (await app.cdp("Page.captureScreenshot", { format: "png", clip: { x: box.x, y: box.y - 6, width: box.w, height: box.h + 6, scale: 1 } })).data;
	const seen = [];
	for (let up = 300; up < 340; up += 7) {
		await app.evaluate(`(() => { const s = document.querySelector(".scroll"); s.style.visibility = ""; s.scrollTop = s.scrollHeight - s.clientHeight - ${up}; })()`);
		await sleep(250);
		const at = await strip();
		await app.evaluate(`(document.querySelector(".scroll").style.visibility = "hidden", 0)`);
		await sleep(150);
		seen.push(at === (await strip()));
	}
	check(box.h === 8 && seen.every(Boolean), `${name}: ${box.h} px under the tray, and nothing of the text there at ${seen.length} places (${seen.filter((s) => !s).length} with some)`);
	await app.evaluate(`(() => { const s = document.querySelector(".scroll"); s.style.visibility = ""; s.scrollTop = s.scrollHeight; })()`);
	await sleep(300);
	const clear = await app.evaluate(`document.querySelector(".comp").getBoundingClientRect().top - document.querySelector("[data-kind=reply-acts]").getBoundingClientRect().bottom`);
	check(clear >= 16, `${name}: at the end the answer stands clear of the tray (${Math.round(clear)} px)`);
	await app.shot(`foot-${name}-end`);
	await app.evaluate(`(document.querySelector(".scroll").scrollTop -= 310, 0)`);
	await sleep(400);
	await app.shot(`foot-${name}`);
}
await app.close();
verdict();
