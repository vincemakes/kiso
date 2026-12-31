// Kiso's window beside an app it uses (src/beside.ts), in the app itself. Kiso Computer Use is not needed for the window's half, and is not
// started: main tells the page that a page of an app is held, as hold.ts does. No app held, the menu's key does nothing; then the page's
// key puts the window in a 380-point column at the right of its display, on top ("floating") on its own Space, its focus as it was; the
// page draws the strip; the same key brings it back to exactly where it was, not on top; quit while beside keeps the place before, and the
// next launch opens there, as usual. With KISO_DESKTOP_SHOTS, the window beside, light and dark, while Kiso works and while the person has
// the app. Opens a window: the Desktop job or the mini only.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, runs, says, scratch, sleep, start, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("beside");
const home = scratch("beside"), work = scratch("beside-work");
const W = "electron.BaseWindow.getAllWindows()[0]";
const PAGE = (port) => `electron.webContents.getAllWebContents().find((w) => w.getURL().startsWith("http://127.0.0.1:${port}/"))`;
const SHOTS = process.env.KISO_DESKTOP_SHOTS;
let app = await start({ home, workspace: work, script: [runs("sleep 40"), says("Done.")], env: { KISO_DESKTOP_COMPUTER: "1" } });

async function snap(name) {
	if (SHOTS === undefined) return;
	mkdirSync(SHOTS, { recursive: true });
	for (const theme of ["light", "dark"]) {
		await app.main(`(electron.nativeTheme.themeSource = "${theme}", 0)`);
		await sleep(900);
		const { size, parts } = await app.main(`(async () => { const w = ${W}, [cw] = w.getContentSize(); const parts = []; for (const v of w.contentView.children) { const b = v.getBounds(); if (b.width > 0 && b.x < cw && v.getVisible?.() !== false) parts.push({ b, d: (await v.webContents.capturePage()).toDataURL() }); } return { size: w.getContentSize(), parts }; })()`);
		const png = await app.eval(`(async () => { const c = Object.assign(document.createElement("canvas"), { width: ${size[0]} * 2, height: ${size[1]} * 2 }); const g = c.getContext("2d"); g.scale(2, 2); g.fillStyle = ${theme === "dark" ? '"#202024"' : '"#eceef3"'}; g.fillRect(0, 0, ${size[0]}, ${size[1]}); for (const p of ${JSON.stringify(parts)}) { const i = new Image(); i.src = p.d; await i.decode(); g.drawImage(i, p.b.x, p.b.y, p.b.width, p.b.height); } return c.toDataURL("image/png").split(",")[1]; })()`);
		writeFileSync(join(SHOTS, `beside-${name}-${theme}.png`), Buffer.from(png, "base64"));
	}
	await app.main(`(electron.nativeTheme.themeSource = "system", 0)`);
	await sleep(400);
}

check(await waitUntil(app.visible), "the window shows");
await app.send("Fill in March");
await waitUntil(() => app.eval(`window.__kiso.state.snapshot?.sessionId !== undefined && document.querySelector("[data-kind=group]") !== null`), 30_000);
const sid = await app.eval("window.__kiso.state.snapshot.sessionId");
const state = () => app.main(`(() => { const w = ${W}; return { b: w.getBounds(), normal: w.getNormalBounds(), max: w.isMaximized(), top: w.isAlwaysOnTop(), spaces: w.isVisibleOnAllWorkspaces(), focused: w.isFocused() }; })()`);
// every change of the window's place by itself, from the read before on, with its time: macOS may fit a window late (674, then 677)
const moves = [], t0 = Date.now();
const trace = setInterval(async () => { const b = JSON.stringify((await state().catch(() => null))?.b); if (b !== moves.at(-1)?.[1]) moves.push([Date.now() - t0, b]); }, 100);
// the place before, read once it holds still: on a display smaller than the first window, macOS is still fitting it for a moment
// after it shows (the Desktop job: 674 points read, then 677 before the key; 2026-12-30)
const still = async () => { let a = await state(); for (let i = 0; i < 20; i++) { await sleep(250); const b = await state(); if (JSON.stringify(b.b) === JSON.stringify(a.b)) return b; a = b; } return a; };
const was = await still();
const area = await app.main(`electron.screen.getDisplayMatching(${W}.getBounds()).workArea`);
await app.menu("Watch Beside the App");
await sleep(600);
check(JSON.stringify((await state()).b) === JSON.stringify(was.b), "no app held: the menu's key does nothing");
const held = (holder) => app.main(`(${PAGE(app.port)}.send("kiso:browser-event", ${JSON.stringify({ type: "computer", work: `w/${sid}`, named: [{ call: "c1", app: "Numbers", bundle: "com.apple.iWork.Numbers", act: "open" }], held: { a3: holder }, apps: { a3: "com.apple.iWork.Numbers" } })}), 0)`);
await held("agent");
check(await waitUntil(() => app.eval(`document.querySelector("[data-act=beside]")?.innerText.includes("Watch beside") === true`), 5_000), "an app held: the key in the top row");
// the place at the key, which is the one beside promises to come back to
clearInterval(trace);
const atKey = await state();
console.log(`MEASURE the window's place: read before ${JSON.stringify(was.b)}; by itself since: ${JSON.stringify(moves)}; at the key ${JSON.stringify(atKey.b)} normal ${JSON.stringify(atKey.normal)} maximized ${atKey.max}`);
await app.eval(`document.querySelector("[data-act=beside]").click()`);
check(await waitUntil(async () => (await state()).top, 5_000), "the key puts the window beside");
await sleep(800);
const s = await state();
check(s.b.width === 380 && s.b.x + 380 + 8 === area.x + area.width && s.b.y === area.y + 8 && s.b.height === area.height - 16, `a 380-point column at the right of its display (${JSON.stringify(s.b)} in ${JSON.stringify(area)})`);
check(s.top && !s.spaces, "on top, on its own Space");
check(s.focused === was.focused, `its focus as it was: nothing brought it forward (${was.focused} → ${s.focused})`);
check(await waitUntil(() => app.eval(`document.documentElement.dataset.beside === "1" && document.querySelector("[data-kind=strip]")?.innerText.replace(/\\s+/g, " ").trim() === "Kiso is using Numbers Stop Take over"`), 5_000), "the page draws the strip while Kiso works");
await snap("working");
await held("human");
check(await waitUntil(() => app.eval(`document.querySelector("[data-kind=strip]")?.dataset.state === "human"`), 5_000), "the person has the app: the strip says so");
await snap("you-have-control");
await app.menu("Watch Beside the App");
check(await waitUntil(async () => !(await state()).top, 5_000), "the same key, from the menu, brings it back");
await sleep(800);
const b = await state();
console.log(`MEASURE back: ${JSON.stringify(b.b)} normal ${JSON.stringify(b.normal)} maximized ${b.max}`);
check(JSON.stringify(b.b) === JSON.stringify(was.b) && !b.spaces, `to exactly where it was, on its own Space (${JSON.stringify(b.b)}, was ${JSON.stringify(was.b)})`);
check(await waitUntil(() => app.eval(`document.querySelector("[data-kind=strip]") === null && document.documentElement.dataset.beside === "0"`), 5_000), "and the strip is gone");
// quit while beside: the next launch opens where it was before, and not on top
await app.eval(`document.querySelector("[data-act=beside]").click()`);
await waitUntil(async () => (await state()).top, 5_000);
await app.answer(1);
await app.quit(true);
await app.exited;
app = await start({ home, workspace: work, env: { KISO_DESKTOP_COMPUTER: "1" } });
check(await waitUntil(app.visible), "the next launch shows its window");
const again = await state();
check(JSON.stringify(again.b) === JSON.stringify(was.b) && !again.top && !again.spaces, `quit while beside: the next launch opens where it was before, not on top (${JSON.stringify(again.b)})`);
await app.quit(true);
await app.exited;
verdict();
