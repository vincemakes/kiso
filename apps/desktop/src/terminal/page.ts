import type { IBufferRange, ITheme, Terminal as Xterm } from "@xterm/xterm";
import { pasted, question } from "./paste.js";

/**
 * A terminal's page (ADR-0068): xterm, and what it sends to its own pty through the preload (preload.cts). Every key without ⌘ goes to
 * the shell, Option types what the keyboard layout types, and an input method composes in place (xterm's own). Of the ⌘ keys, ⌘A selects
 * all, ⌘K clears, ⌘J goes back to the composer, ⇧⌘D, ⇧⌘B and ⇧⌘F open Kiso's tabs; ⌘C, ⌘V and ⌘W are the app menu's.
 */
declare global {
	interface Window {
		readonly kisoTerm: { readonly send: (message: unknown) => void; readonly listen: (listener: (data: string) => void) => void };
	}
}
type Lib<T> = Promise<T>;
const [{ Terminal }, { FitAddon }, { WebLinksAddon }] = await Promise.all([
	import(`./${"xterm.js"}`) as Lib<typeof import("@xterm/xterm")>,
	import(`./${"fit.js"}`) as Lib<typeof import("@xterm/addon-fit")>,
	import(`./${"links.js"}`) as Lib<typeof import("@xterm/addon-web-links")>,
]);

const send = (message: unknown): void => window.kisoTerm.send(message);
const dark = matchMedia("(prefers-color-scheme: dark)");
const theme = (): ITheme => (dark.matches ? { background: "#232427", foreground: "#e6e7e9", cursor: "#e6e7e9", selectionBackground: "#4a5a78" } : { background: "#ffffff", foreground: "#1f2328", cursor: "#1f2328", selectionBackground: "#c8d7f5" });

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

const term: Xterm = new Terminal({ scrollback: 5_000, fontFamily: 'ui-monospace, "SF Mono", Menlo, monospace', fontSize: 13, cursorBlink: true, macOptionIsMeta: false, theme: theme(), linkHandler: { activate: (_e, url, range) => osc8(url, range) } });
const fit = new FitAddon();
term.loadAddon(fit);
// a plain link opens in the Browser tab on a press with ⌘, as terminals do
term.loadAddon(new WebLinksAddon((event, url) => event.metaKey && send({ op: "link", url })));
term.open(document.getElementById("t")!);
dark.addEventListener("change", () => (term.options.theme = theme()));

term.onData((data) => send({ op: "write", data }));
term.onBinary((data) => send({ op: "write", data }));
term.onResize(({ cols, rows }) => send({ op: "resize", cols, rows }));
// what main sent is acknowledged once drawn: main pauses a program that prints faster than this page draws
window.kisoTerm.listen((data) => term.write(data, () => send({ op: "drawn", bytes: data.length })));
new ResizeObserver(() => fit.fit()).observe(document.body);
fit.fit();
send({ op: "resize", cols: term.cols, rows: term.rows });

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
