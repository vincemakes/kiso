// Light and dark in a browser tab: the page follows the system as it changes; a choice in Settings wins over it, is there before the
// first paint of the next visit, and is this device's only; a page that was made keeps its own colours. Then the words: every
// word colour reaches 4.5 to 1 on every surface it stands on, the composer's tray over a black and a white picture included.
import { scratch, checker, launchApp, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("theme-ui");
const app = await launchApp({ data: scratch("theme-data"), workspace: scratch("theme-ws"), env: { KISO_WEB_SESSION: "t1" }, fauxScript: [{ events: [{ type: "text_delta", text: "Hello." }, { type: "stop", reason: "end_turn" }] }] });
const q = (js) => app.evaluate(js);
const system = (value) => app.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
const sheet = () => q("getComputedStyle(document.querySelector('.chat, .settings')).backgroundColor");
const is = (color) => waitUntil(async () => (await sheet()) === color, 3000, 50);
const [LIGHT, DARK] = ["rgb(255, 255, 255)", "rgb(33, 34, 38)"];
await system("light");
check(await is(LIGHT), "nothing chosen, a light system: a light page");
await system("dark");
check(await is(DARK), "the system turns dark while the page is open, and so does the page");
await app.click("[data-act=settings]");
await waitUntil(async () => (await app.count("[data-theme-choice]")) === 3);
check((await q("document.querySelector('[data-theme-choice][aria-checked=true]').dataset.themeChoice")) === "system", "Settings, Appearance: System is the choice at first");
await app.shot("settings-dark");
await app.click("[data-theme-choice=light]");
check(await is(LIGHT), "Light wins over a dark system at once");
await app.cdp("Page.enable");
await app.cdp("Page.addScriptToEvaluateOnNewDocument", { source: "requestAnimationFrame(() => (window.__first = document.documentElement?.dataset.theme + ' ' + (document.querySelector('meta[name=color-scheme]')?.content)))" });
await app.cdp("Page.reload");
check((await waitUntil(async () => (await q("window.__first")) === "light light")) && (await is(LIGHT)), `the next visit opens in it, from its first frame (${await q("window.__first")})`);
await app.click("[data-act=settings]");
await waitUntil(async () => (await app.count("[data-theme-choice]")) === 3);
await app.click("[data-theme-choice=dark]");
await system("light");
check(await is(DARK), "Dark wins over a light system");
check((await q("(() => { const f = document.createElement('iframe'); document.body.append(f); const s = getComputedStyle(f).colorScheme; f.remove(); return s; })()")) === "light", "a page shown inside keeps its own colours");

const pairs = `(() => {
	const box = document.createElement("div"), c = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
	document.body.append(box);
	const over = (layers) => { c.clearRect(0, 0, 1, 1); for (const l of layers) { c.fillStyle = l; c.fillRect(0, 0, 1, 1); } return [...c.getImageData(0, 0, 1, 1).data].slice(0, 3); };
	const value = (name) => { box.style.background = "var(--" + name + ")"; const s = getComputedStyle(box); return s.backgroundImage === "none" ? [s.backgroundColor] : s.backgroundImage.match(/rgba?\\([^)]*\\)/g); };
	const lum = (rgb) => rgb.map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
	const worst = {};
	const test = (word, name, under = []) => { for (const top of value(name)) for (const base of under.length > 0 ? under : [[]]) { const [a, b] = [lum(over(value(word))), lum(over([...base, top]))]; const r = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); worst[word + " on " + name] = Math.min(worst[word + " on " + name] ?? 99, Math.round(r * 100) / 100); } };
	for (const word of ["ink", "ink2", "mute", "link", "green", "red", "warn"]) for (const on of ["paper", "raise", "sunk", "solid"]) test(word, on);
	for (const word of ["ink", "ink2"]) for (const on of ["track", "mine", "key"]) test(word, on);
	for (const [word, on] of [["green", "good-bg"], ["red", "bad-bg"], ["warn", "warn-bg"], ["link", "info-bg"], ["on-main", "main"], ["on-scrim", "tip"], ["tip-note", "tip"], ["term-ink", "term"]]) test(word, on);
	const under = [["black"], ["white"]], trays = under.flatMap((u) => value("tray").map((t) => [...u, t]));
	test("ink2", "tray", under); test("ink", "box", trays); test("mute", "box", trays);
	box.remove();
	return JSON.stringify(Object.entries(worst).sort((a, b) => a[1] - b[1]));
})()`;
for (const [name, color] of [["dark", DARK], ["light", LIGHT]]) {
	await app.click(`[data-theme-choice=${name}]`);
	await is(color);
	const found = JSON.parse(await q(pairs));
	const low = found.filter(([, r]) => r < 4.5);
	check(found.length > 40 && low.length === 0, `${name}: words reach 4.5 to 1 wherever they stand (lowest: ${found.slice(0, 3).map(([p, r]) => `${p} ${r}`).join(", ")}${low.length > 0 ? `; too low: ${JSON.stringify(low)}` : ""})`);
}
await app.click("[data-theme-choice=system]");
check((await is(LIGHT)) && (await q("document.documentElement.dataset.theme")) === undefined, "System again: the page follows it");
await app.close();
verdict();
