import { stakes, type Facts } from "../browser/stakes.js";

/** How a step of the model's `computer` tool is judged by its own target, whatever was granted (ADR-0073 section 4). */

export type Row = { element_index: number; role: string; label: string; value: string; password: boolean; enabled: boolean; value_cut?: boolean; value_length?: number; frame?: [number, number, number, number] };
const FIELD = /^AX(TextField|TextArea|ComboBox|SearchField)$/;
/** on a document that is not our copy: steps that may write over it, the Chinese as escapes (sharing asks on the copy too: MORE) */
const DOCUMENT = /\b(save|close|quit|replace|overwrite|revert|erase|empty)\b|\u4fdd\u5b58|\u5173\u95ed|\u66ff\u6362|\u8986\u76d6|\u8fd8\u539f|\u6e05\u7a7a/i;
/** names that may lose work, cannot be undone, spend money or share the person's content (on Kiso's copy too), which stakes.ts (the browser's too) does not hold: for apps only, the Chinese as escapes */
const MORE = /\b(discard|don['\u2019]t save|do not save|move to trash|empty trash|erase|reset|clear (history|all|data)|uninstall|revoke|block|leave|archive|accept|decline|reject|end (meeting|call|for all)|share|upload)\b|\u653e\u5f03|\u4e0d\u4fdd\u5b58|\u5e9f\u7eb8\u7bd3|\u62b9\u6389|\u91cd\u7f6e|\u6e05\u9664\u5386\u53f2|\u6e05\u9664\u5168\u90e8|\u5168\u90e8\u6e05\u9664|\u6e05\u9664\u6570\u636e|\u5378\u8f7d|\u540a\u9500|\u5c4f\u853d|\u62c9\u9ed1|\u79bb\u5f00|\u5f52\u6863|\u540c\u610f|\u63a5\u53d7|\u62d2\u7edd|\u7ed3\u675f\u4f1a\u8bae|\u7ed3\u675f\u901a\u8bdd|\u7acb\u5373\u8ba2\u9605|\u5f00\u59cb\u8ba2\u9605|\u5171\u4eab|\u5206\u4eab|\u4e0a\u4f20/i;
/** an app that shows a language whose names Kiso cannot judge (the helper's `language`, the bundle's own spelling as "en_GB",
 *  "English" or "zh-Hans"; else the Mac's first); Traditional Chinese among them, as the Chinese names are Simplified only */
export const foreign = (language: string | undefined): boolean => language !== undefined && (!/^(en|english|zh|chinese)([-_]|$)/i.test(language) || /^zh[-_](hant|tw|hk|mo)([-_]|$)/i.test(language));
/** the card's reason, and what the model reads when nobody was asked (the owner's words, 2026-12-30) */
const FOREIGN = "Kiso reads only English and Chinese names, and this app shows another language";
/** What stakes.ts reads of a target, from its outline entry: an app has no forms, so nothing submits one. */
export const factsOf = (r: Row | undefined, words = r?.label ?? ""): Facts => ({ form: null, submits: false, words, field: FIELD.test(r?.role ?? ""), multi: r?.role === "AXTextArea", link: r?.role === "AXLink", search: r?.role === "AXSearchField", filled: r?.password === true ? "password" : FIELD.test(r?.role ?? "") ? (r?.label ?? "") : "", sends: "", card: false });

/** A key as the helper names it: lower case, modifiers first and sorted, as `cmd+shift+z`. */
export const keyName = (key: string): string => ((p) => [...p.slice(0, -1).sort(), ...p.slice(-1)].join("+"))(key.toLowerCase().split("+").map((k) => k.trim().replace(/^(command|meta)$/, "cmd").replace(/^enter$/, "return")));
/** keys pressed without a question: moving, and the helper's shortcuts that copy, select, find and undo */
const HARMLESS = /^(tab|shift\+tab|escape|up|down|left|right|home|end|pageup|pagedown|cmd\+[acfz]|cmd\+shift\+z)$/;

/** A step's own risk, whatever was granted: never (the person's), ask (and why), or nothing. `copy`: the window is shown to be Kiso's
 *  copy; `button`: the window's default button, which Return presses; `dialog`: the words of the sheet that holds what is pressed, or
 *  null when a sheet is open and Kiso cannot tell what it holds; `foreign`: the app shows a language Kiso cannot judge names in. */
export function risk(input: Readonly<Record<string, unknown>>, row: Row | undefined, copy: boolean, button?: Row, dialog?: string | null, foreign = false): { ask?: string; never?: string } {
	const action = String(input["action"]);
	if (action === "scroll") return {};
	if (action === "set" && /^AX(CheckBox|RadioButton)$/.test(row?.role ?? "")) return risk({ action: "click" }, row, copy, button, dialog, foreign); // it switches as a click does (S4)
	if (action === "press") {
		const key = keyName(String(input["key"] ?? "")), field = FIELD.test(row?.role ?? "");
		// Space presses what has the focus, except in a field; Return the window's default button, except in a box of lines
		if (key === "space") return field ? {} : risk({ action: "click" }, row, copy, undefined, dialog, foreign);
		// in a box of lines Return often sends what is in it (web apps above all): `type` puts a line break in without a key
		if (key === "return" && row?.role === "AXTextArea") return { ask: "Return in a box of lines may send it; `type` puts a line break in without a key" };
		if (key === "return") return button === undefined ? { ask: "Return presses the window's default button, and Kiso cannot tell which it is" } : ((r) => (r.ask !== undefined ? { ask: `Return presses "${button.label}": ${r.ask}` } : r))(risk({ action: "click" }, button, copy, undefined, dialog, foreign));
		if ((key === "delete" || key === "forwarddelete") && field) return {};
		return HARMLESS.test(key) ? {} : { ask: `${String(input["key"])} is not a key Kiso presses without asking` };
	}
	// E3: a drag may move or throw away; a point has no name; a right click reads its menu, and an item it chooses is judged as one
	if (action === "drag") return { ask: "a drag may move or throw away what it takes" };
	if (action === "click" && input["x"] !== undefined) return { ask: "a click at a point has no name to judge it by" };
	// a right click only reads a menu: the item it chooses is judged as a menu item
	if (action === "click" && input["button"] === "right") return input["item"] === undefined ? {} : risk({ action: "menu", path: [String(input["item"])] }, row, copy, undefined, undefined, foreign);
	// a left click with an item is judged both ways, as the click it is and as the item: never beats ask, ask beats nothing
	if (action === "click" && input["item"] !== undefined) {
		const { item, ...click } = input;
		const both = [risk({ action: "menu", path: [String(item)] }, row, copy, undefined, undefined, foreign), risk(click, row, copy, button, dialog, foreign)];
		return both.find((r) => r.never !== undefined) ?? both.find((r) => r.ask !== undefined) ?? {};
	}
	const path = Array.isArray(input["path"]) ? input["path"].map(String) : [];
	const words = action === "menu" ? (path.at(-1) ?? "") : (row?.label ?? "");
	// the browser's words (stakes) judge an app's names too, but the Chinese for subscribe only as the whole name: an app also names its
	// subscriptions with it ("manage subscriptions")
	const judged = words.trim() === "\u8ba2\u9605" ? words : words.replace(/\u8ba2\u9605/g, " ");
	const said = stakes({ act: action === "set" || action === "type" ? "type" : "click" }, factsOf(row, judged), "");
	if (said.never !== undefined || said.ask !== undefined) return said;
	// Clear, and the Chinese for subscribe, only as the whole name; a menu's Paste and Cut, which use the person's clipboard, as Cmd+V and Cmd+X do
	const more = action === "click" || action === "menu" ? (MORE.exec(words) ?? /^\s*(clear|\u6e05\u9664|\u8ba2\u9605)\s*$/i.exec(words) ?? (action === "menu" ? /^\s*(paste|cut)\b|^\s*(\u7c98\u8d34|\u526a\u5207)/i.exec(words) : null)) : null;
	if (more !== null) return { ask: `its name says "${more[0]}"` };
	if (foreign && (action === "click" || action === "menu")) return { ask: FOREIGN };
	if ((action === "click" || action === "menu") && words.trim() === "") return { ask: "it has no name to judge it by" };
	// a harmless name in a harmful sheet ("Delete the sheet Drafts?", OK): the sheet's words are judged too
	if (action === "click" && dialog === null) return { ask: "a sheet is open, and Kiso cannot tell which controls are in it" };
	if (action === "click" && typeof dialog === "string") {
		const around = risk({ action: "click" }, { ...(row ?? { element_index: 0, role: "AXButton", value: "", password: false, enabled: true }), label: dialog }, copy);
		// its never refuses a button only (S3): in a window that is itself a dialog one word would block every tab and box, so they ask
		if (around.never !== undefined) return row?.role === "AXButton" ? around : { ask: `the sheet it is in: ${around.never}` };
		if (around.ask !== undefined) return { ask: `the sheet it is in: ${around.ask}` };
	}
	return !copy && (action === "click" || action === "menu") && DOCUMENT.test(words) ? { ask: `its name says "${DOCUMENT.exec(words)![0]}", on a document that is not Kiso's copy` } : {};
}
