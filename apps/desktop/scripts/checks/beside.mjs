// Kiso's window beside an app it uses (src/beside.ts), with a window and a screen of the check's own, so no window is made: a column at
// the right of the display the window is on, on top on its own Space, back by the same key to exactly where it was; full screen left
// first, once however often the key is pressed; minimised, the key does nothing; a display too small refused; a display unplugged or
// changed; quit while beside; reduced motion; and never a show, a focus or a raise.
import assert from "node:assert/strict";
import { test } from "node:test";
import { back, beside, column, seen } from "../../dist/beside.js";

const MAIN = { x: 0, y: 25, width: 1512, height: 920 }, SIDE = { x: 1512, y: 0, width: 1920, height: 1055 };

function rig({ full = false, areas = [MAIN, SIDE], reduced = false, at = { x: 200, y: 120, width: 1100, height: 760 }, normal, max = false } = {}) {
	const did = [];
	const on = new Map();
	let bounds = { ...at }, top = false, everywhere = false, fullScreen = full, min = [420, 480], minimised = false;
	const window = {
		getBounds: () => ({ ...bounds }),
		getNormalBounds: () => ({ ...(normal ?? bounds) }),
		isMaximized: () => max,
		isFullScreen: () => fullScreen,
		isMinimized: () => minimised,
		setFullScreen: (f) => (did.push(`full ${f}`), (fullScreen = f), queueMicrotask(() => on.get("leave-full-screen")?.())),
		once: (event, f) => (did.push(`once ${event}`), on.set(event, () => (on.delete(event), f()))),
		getMinimumSize: () => [...min],
		setMinimumSize: (w, h) => (min = [w, h]),
		setAlwaysOnTop: (t, level) => (did.push(`top ${t}${level ? ` ${level}` : ""}`), (top = t)),
		setVisibleOnAllWorkspaces: (v, o) => (did.push(`spaces ${v} ${o?.skipTransformProcessType === true}`), (everywhere = v)),
		setBounds: (r, animate) => (did.push(`bounds ${animate}`), (bounds = { ...r })),
		maximize: () => did.push("maximize"),
		show: () => did.push("SHOW"),
		focus: () => did.push("FOCUS"),
		moveTop: () => did.push("RAISE"),
	};
	const said = [];
	const screen = { areaOf: (r) => areas.find((a) => r.x + r.width / 2 >= a.x && r.x + r.width / 2 < a.x + a.width) ?? areas[0], areas: () => areas, reduced: () => reduced };
	const side = beside(window, screen, (o, why) => said.push(why === undefined ? o : `${o} ${why}`));
	return { window, side, did, said, now: () => ({ bounds, top, everywhere, min }), set: (r) => (bounds = r), unplug: (a) => (areas = a), minimise: (m) => (minimised = m) };
}

test("beside: a 380-point column at the right of the window's display, on top on its own Space; back to exactly where it was", () => {
	const r = rig();
	r.side.toggle();
	assert.deepEqual(r.now().bounds, { x: 1512 - 380 - 8, y: 33, width: 380, height: 904 });
	assert.ok(r.now().top && r.side.on);
	assert.ok(r.did.includes("top true floating"), "floating");
	assert.ok(!r.did.some((d) => d.startsWith("spaces")), "not on every Space: on another one, the bar under the app does the job");
	assert.ok(r.now().min[0] <= 380, "the window may be that narrow");
	r.side.toggle();
	assert.deepEqual(r.now().bounds, { x: 200, y: 120, width: 1100, height: 760 });
	assert.ok(!r.now().top && !r.side.on);
	assert.deepEqual(r.now().min, [420, 480]);
	assert.deepEqual(r.said, [true, false]);
	assert.ok(!r.did.some((d) => d === "SHOW" || d === "FOCUS" || d === "RAISE"), `never shown, focused or raised: ${r.did.join(", ")}`);
});

test("beside on the display the window is on; a small display is refused, and said so", () => {
	const r = rig();
	r.set({ x: 1700, y: 100, width: 1000, height: 700 });
	r.side.toggle();
	assert.equal(r.now().bounds.x, 1512 + 1920 - 380 - 8);
	assert.deepEqual(column({ x: 0, y: 0, width: 700, height: 900 }), undefined, "no room left for the app");
	assert.deepEqual(column({ x: 0, y: 0, width: 1280, height: 500 }), undefined, "too short");
	const small = rig({ areas: [{ x: 0, y: 25, width: 700, height: 600 }] });
	small.set({ x: 10, y: 40, width: 600, height: 500 });
	small.side.toggle();
	assert.ok(!small.side.on && !small.now().top);
	assert.deepEqual(small.said, ["false small"]);
});

test("Kiso's own window in full screen leaves it first, then goes beside, once however often the key is pressed meanwhile", async () => {
	const r = rig({ full: true });
	r.side.toggle();
	r.side.toggle();
	r.side.toggle();
	await new Promise((f) => setTimeout(f, 10));
	assert.deepEqual(r.did.filter((d) => d.startsWith("full") || d.startsWith("once")), ["once leave-full-screen", "full false"]);
	assert.equal(r.did.filter((d) => d === "top true floating").length, 1);
	assert.ok(r.side.on && r.now().top);
	assert.deepEqual(r.said, [true]);
});

test("minimised, the key does nothing either way: the window is not brought back to go beside, nor moved while it is away", () => {
	const r = rig();
	r.minimise(true);
	r.side.toggle();
	assert.ok(!r.side.on && r.did.length === 0 && r.said.length === 0);
	r.minimise(false);
	r.side.toggle();
	r.minimise(true);
	r.side.toggle();
	assert.ok(r.side.on && r.now().bounds.width === 380, "still beside: the bar under the app shows while the window is away");
});

test("a display changed while beside (the Dock resized): the window stays where it is, also where the person put it", () => {
	const r = rig();
	r.side.toggle();
	r.set({ x: 900, y: 200, width: 440, height: 600 });
	r.unplug([{ ...MAIN, height: 860 }, SIDE]);
	r.side.moved();
	assert.deepEqual(r.now().bounds, { x: 900, y: 200, width: 440, height: 600 });
});

test("a display unplugged while beside: the column goes to the display left; back, a place on no display keeps its size, centred", () => {
	const r = rig();
	r.set({ x: 1700, y: 100, width: 1000, height: 700 });
	r.side.toggle();
	r.unplug([MAIN]);
	r.set({ x: 3044, y: 8, width: 380, height: 1039 });
	r.side.moved();
	assert.deepEqual(r.now().bounds, { x: 1124, y: 33, width: 380, height: 904 });
	r.side.toggle();
	assert.deepEqual(r.now().bounds, { x: 256, y: 135, width: 1000, height: 700 });
	assert.ok(seen({ x: 200, y: 120, width: 1100, height: 760 }, [MAIN]) && !seen({ x: 1700, y: 100, width: 1000, height: 700 }, [MAIN]));
	assert.deepEqual(back({ x: 4000, y: 0, width: 2400, height: 1400 }, [MAIN], MAIN), { x: 0, y: 25, width: 1512, height: 920 });
});

// the Desktop job, 2026-12-31: the first window (1280 by 820) on a 1024 by 677 display, fitted by macOS to 674 points; Electron says
// maximized, with the normal place off the screen
test("a window macOS fitted to a small display comes back as it stood, not maximized to the whole display; quit keeps that place", () => {
	const area = { x: 0, y: 31, width: 1024, height: 677 }, stood = { x: 0, y: 31, width: 1024, height: 674 };
	const r = rig({ areas: [area], at: stood, normal: { x: -33, y: 31, width: 1280, height: 820 }, max: true });
	r.side.toggle();
	assert.deepEqual(r.side.normal(), stood);
	r.side.toggle();
	assert.deepEqual(r.now().bounds, stood);
	assert.ok(!r.did.includes("maximize"), r.did.join(", "));
	// one that filled it, maximized by the person: back to its earlier place, then maximized, so un-maximizing has a size to go to;
	// quit while beside keeps that earlier place
	const before = { x: 200, y: 120, width: 1100, height: 760 }, z = rig({ areas: [area], at: area, normal: before, max: true });
	z.side.toggle();
	assert.deepEqual(z.side.normal(), before);
	z.side.toggle();
	assert.deepEqual(z.now().bounds, before);
	assert.equal(z.did.at(-1), "maximize", z.did.join(", "));
});

test("quit while beside: the place kept is the one before, so the next launch opens at its size and not on top", () => {
	const r = rig();
	assert.equal(r.side.normal(), undefined);
	r.side.toggle();
	assert.deepEqual(r.side.normal(), { x: 200, y: 120, width: 1100, height: 760 });
	r.side.toggle();
	assert.equal(r.side.normal(), undefined);
});

test("the small window moved or resized by the person is where it goes next time", () => {
	const r = rig();
	r.side.toggle();
	r.set({ x: 900, y: 200, width: 440, height: 600 });
	r.side.toggle();
	r.side.toggle();
	assert.deepEqual(r.now().bounds, { x: 900, y: 200, width: 440, height: 600 });
	r.side.toggle();
	assert.deepEqual(r.now().bounds, { x: 200, y: 120, width: 1100, height: 760 });
});

test("reduced motion: no animated resize", () => {
	const still = rig({ reduced: true }), moving = rig();
	for (const r of [still, moving]) r.side.toggle(), r.side.toggle();
	assert.deepEqual(still.did.filter((d) => d.startsWith("bounds")), ["bounds false", "bounds false"]);
	assert.deepEqual(moving.did.filter((d) => d.startsWith("bounds")), ["bounds true", "bounds true"]);
});
