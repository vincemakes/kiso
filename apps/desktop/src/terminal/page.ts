import type { IBufferRange, ITheme, Terminal as Xterm } from "@xterm/xterm";
import { pasted, question } from "./paste.js";

/**
 * A terminal's page (ADR-0068): xterm, and what it sends to its own pty through the preload (preload.cts). Every key without ⌘ goes to
 * the shell, Option types what the keyboard layout types, and an input method composes in place (xterm's own). Of the ⌘ keys, ⌘A selects
 * all, ⌘K clears, ⌘J goes back to the composer, ⇧⌘D, ⇧⌘B and ⇧⌘F open Kiso's tabs; ⌘C, ⌘V and ⌘W are the app menu's.
 */
declare global {
	interface Window {
		readonly kisoTerm: { readonly send: (message: unknown) => void; readonly listen: (listener: (data: string) => void) => void; readonly theme: (listener: (theme: Theme) => void) => void };
	}
}
type Lib<T> = Promise<T>;
const [{ Terminal }, { FitAddon }, { WebLinksAddon }] = await Promise.all([
	import(`./${"xterm.js"}`) as Lib<typeof import("@xterm/xterm")>,
	import(`./${"fit.js"}`) as Lib<typeof import("@xterm/addon-fit")>,
	import(`./${"links.js"}`) as Lib<typeof import("@xterm/addon-web-links")>,
]);

const send = (message: unknown): void => window.kisoTerm.send(message);
type Theme = { readonly dark: boolean; readonly ground: string; readonly ink: string; readonly mute: string; readonly line: string };
/** the 16 colours, for a light ground and for a dark one; xterm's own are made for black. Below 4.5:1 xterm lightens or darkens them. */
const NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"] as const;
const PALETTE = {
	light: ["#24292f", "#c4302b", "#1a7f37", "#8a6100", "#0a59c4", "#8e3fb5", "#0b7285", "#6e7781", "#57606a", "#d1242f", "#1f883d", "#9a6700", "#218bff", "#a475f9", "#1098ad", "#8c959f"],
	dark: ["#6e7681", "#ff7b72", "#56d364", "#e3b341", "#79c0ff", "#d2a8ff", "#56d4dd", "#c9d1d9", "#8b949e", "#ffa198", "#7ee787", "#f2cc60", "#a5d6ff", "#e2c5ff", "#7ff0f7", "#f0f6fc"],
};
function themed({ dark, ground, ink, mute, line }: Theme): ITheme {
	const colours = PALETTE[dark ? "dark" : "light"];
	const named = Object.fromEntries(NAMES.flatMap((name, i) => [[name, colours[i]], [`bright${name[0]!.toUpperCase()}${name.slice(1)}`, colours[i + 8]]]));
	for (const [k, v] of Object.entries({ "--ground": ground, "--ink": ink, "--mute": mute, "--line": line, "--act": ink, "--act-ink": ground })) document.documentElement.style.setProperty(k, v);
	return { ...named, background: ground, foreground: ink, cursor: ink, cursorAccent: ground, selectionBackground: line, scrollbarSliderBackground: line };
}
/** until Kiso's page says its own: the system's light or dark */
const system = matchMedia("(prefers-color-scheme: dark)").matches;
const first: Theme = system ? { dark: true, ground: "#212226", ink: "#e6e7e9", mute: "#9a9da3", line: "#3a3c41" } : { dark: false, ground: "#ffffff", ink: "#1f2328", mute: "#6b7076", line: "#d9dbe0" };

/** The question beside the terminal, answered with its keys or Enter and Esc; the focus goes back to the terminal. */
function ask(text: string, yes: string): Promise<boolean> {
	const box = document.getElementById("q")!;
	box.querySelector("p")!.textContent = text;
	const [no, go] = Array.from(box.querySelectorAll("button"));
	go!.textContent = yes;
	box.hidden = false;
	no!.focus();
	return new Promise((resolve) => {
		const done = (answer: boolean): void => ((box.hidden = true), (box.onkeydown = no!.onclick = go!.onclick = null), term.focus(), resolve(answer));
		no!.onclick = () => done(false);
		go!.onclick = () => done(true);
		box.onkeydown = (e) => void (e.key === "Escape" && done(false));
	});
}

/** An OSC 8 link whose words are not its address asks first, with the whole address. */
function osc8(url: string, range: IBufferRange): void {
	const line = term.buffer.active.getLine(range.start.y - 1);
	const words = range.start.y === range.end.y ? (line?.translateToString(true, range.start.x - 1, range.end.x) ?? "") : "";
	if (words.trim() === url) send({ op: "link", url });
	else void ask(`Open ${url} ?`, "Open").then((yes) => yes && send({ op: "link", url }));
}

/** A link opens on a press with ⌘ only, of either kind; with ⌘ held, hovering one shows the hand and its address. */
const tip = document.getElementById("tip")!;
const hover = { hover: (e: MouseEvent, url: string): void => void ((tip.textContent = url), (tip.hidden = !e.metaKey)), leave: (): void => void (tip.hidden = true) };
const held = (e: KeyboardEvent | MouseEvent): void => void (document.body.classList.toggle("cmd", e.metaKey), e.metaKey || (tip.hidden = true));
for (const on of ["keydown", "keyup", "mousemove"] as const) addEventListener(on, held, true);
// lines at 1.1: the DOM renderer draws box characters from the font, whose vertical lines still join at 1.1 and part from 1.15
const term: Xterm = new Terminal({ scrollback: 5_000, fontFamily: 'ui-monospace, "SF Mono", Menlo, monospace', fontSize: 13, lineHeight: 1.1, cursorBlink: true, macOptionIsMeta: false, minimumContrastRatio: 4.5, theme: themed(first), linkHandler: { activate: (e, url, range) => void (e.metaKey && osc8(url, range)), ...hover } });
const fit = new FitAddon();
term.loadAddon(fit);
// a plain link opens in the Browser tab on a press with ⌘, as terminals do
term.loadAddon(new WebLinksAddon((event, url) => event.metaKey && send({ op: "link", url }), hover));
term.open(document.getElementById("t")!);
window.kisoTerm.theme((theme) => (term.options.theme = themed(theme)));

term.onData((data) => send({ op: "write", data }));
term.onBinary((data) => send({ op: "write", data }));
term.onResize(({ cols, rows }) => send({ op: "resize", cols, rows }));
// what main sent is acknowledged once drawn: main pauses a program that prints faster than this page draws
window.kisoTerm.listen((data) => term.write(data, () => send({ op: "drawn", bytes: data.length })));
new ResizeObserver(() => fit.fit()).observe(document.body);
fit.fit();
send({ op: "resize", cols: term.cols, rows: term.rows });
// the shell starts at the first size main takes (view.ts): one that did not arrive is sent again when the terminal comes to the front
addEventListener("focus", () => send({ op: "resize", cols: term.cols, rows: term.rows }));

const OPENS: Readonly<Record<string, string>> = { d: "changes", b: "page", f: "files" };
term.attachCustomKeyEventHandler((e) => {
	if (!e.metaKey) return true;
	if (e.type !== "keydown") return false;
	const k = e.key.toLowerCase();
	const own = e.shiftKey ? (OPENS[k] === undefined ? null : () => send({ op: "key", key: OPENS[k] })) : k === "a" ? () => term.selectAll() : k === "k" ? () => term.clear() : k === "j" ? () => send({ op: "key", key: "composer" }) : null;
	if (own !== null) e.preventDefault(), own();
	return false;
});

// before xterm's own paste: the text is made safe, and asked about when it would run a line or lost a character
document.addEventListener(
	"paste",
	(e) => {
		e.preventDefault();
		e.stopImmediatePropagation();
		const paste = pasted(e.clipboardData?.getData("text/plain") ?? "", term.modes.bracketedPasteMode);
		if (paste.text === "") return;
		if (!paste.ask) return term.paste(paste.text);
		void ask(question(paste), "Paste").then((yes) => yes && term.paste(paste.text));
	},
	true,
);
addEventListener("focus", () => term.focus());
term.focus();
