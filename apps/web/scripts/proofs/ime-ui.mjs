// Chinese typed through the input method's own protocol in the message box: composed in the middle of a line, while an answer streams and the
// page is drawn again and again. At every step the box holds the line with the words so far once, and the caret stays right after them.
import { scratch, checker, launchApp, sleep, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("ime-ui");
const stream = Array.from({ length: 400 }, (_, i) => [{ type: "text_delta", text: `w${i} ` }, { type: "delay", ms: 20 }]).flat();
const app = await launchApp({ data: scratch("ime-data"), workspace: scratch("ime-ws"), fauxScript: [{ events: [...stream, { type: "stop", reason: "end_turn" }] }] });
const q = (js) => app.evaluate(js);
const words = "\u4f60\u597d";
const box = () => q("(({ value, selectionStart, selectionEnd }) => [value, selectionStart, selectionEnd].join('|'))(document.querySelector('textarea'))");
const drawn = () => q("window.__kiso.version()");
/** compose step by step, then take the words, reading the box after the page has been drawn again; the readings that were wrong */
const compose = async (before, after, redraws) => {
	const wrong = [];
	for (const part of ["n", "ni", "ni h", "ni hao", words, null]) {
		await (part === null ? app.cdp("Input.insertText", { text: words }) : app.cdp("Input.imeSetComposition", { text: part, selectionStart: part.length, selectionEnd: part.length }));
		const from = await drawn();
		if (redraws) await waitUntil(async () => (await drawn()) >= from + 3, 3_000, 10); else await sleep(60);
		const [now, at] = [await box(), before.length + (part ?? words).length];
		if (now !== `${before}${part ?? words}${after}|${at}|${at}` || (redraws && (await drawn()) < from + 3)) wrong.push(`${part ?? "taken"}: ${now}`);
	}
	return wrong;
};
const start = (text, caret) => q(`(() => { const el = document.querySelector("textarea"); window.__ev = []; for (const k of ["compositionstart", "compositionend"]) el.addEventListener(k, (e) => window.__ev.push(k + ":" + e.data)); el.focus(); document.execCommand("selectAll"); document.execCommand(${text === "" ? '"delete"' : `"insertText", false, ${JSON.stringify(text)}`}); el.setSelectionRange(${caret}, ${caret}); })()`);
await waitUntil(async () => (await app.count("[data-kind=home] textarea")) === 1);
// the page opening: the first box drawn is the one that stays (one put in its place breaks off what is being composed in it)
await app.cdp("Page.enable");
await app.cdp("Page.addScriptToEvaluateOnNewDocument", { source: "window.__boxes = []; new MutationObserver((all) => all.forEach((m) => [[m.addedNodes, '+'], [m.removedNodes, '-']].forEach(([ns, s]) => ns.forEach((n) => n.nodeType === 1 && (n.matches('textarea') ? [n] : [...n.querySelectorAll('textarea')]).forEach((x) => window.__boxes.push(s + (x.closest('[data-kind=home]') ? 'home' : 'box'))))))).observe(document, { subtree: true, childList: true });" });
await app.cdp("Page.reload", {});
check(await waitUntil(async () => (await q("window.__boxes?.join()")) === "+home", 10_000), `opening, one box, home's, never put in another's place (${await q("window.__boxes?.join()")})`);
await start("ab", 1);
const idle = await compose("a", "b", false);
check(idle.length === 0, `composed in the middle of a line: each step once, the caret after it ${idle.join(", ")}`);
check((await q("window.__ev.join()")) === `compositionstart:,compositionend:${words}`, `one composition, never broken off (${await q("window.__ev.join()")})`);
await app.click("[data-act=send]");
check(await waitUntil(async () => (await q("window.__kiso.state.turns[0]?.user")) === `a${words}b` && (await app.count("[data-act=stop]")) === 1), "sent as it was composed, and the answer streams");
await start("ab", 1);
const live = await compose("a", "b", true);
check(live.length === 0 && (await q("window.__ev.join()")) === `compositionstart:,compositionend:${words}`, `the same while the page is drawn again at each step ${live.join(", ")}`);
await app.close();
verdict();
