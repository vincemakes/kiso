import { stakes, type Facts } from "../browser/stakes.js";

/** How a step of the model's `computer` tool is judged by its own target, whatever was granted (ADR-0073 section 4). */

export type Row = { element_index: number; role: string; label: string; value: string; password: boolean; enabled: boolean; value_cut?: boolean; value_length?: number; frame?: [number, number, number, number] };
const FIELD = /^AX(TextField|TextArea|ComboBox|SearchField)$/;
/** on a document that is not our copy: steps that may write over it or share it, the Chinese as escapes */
const DOCUMENT = /\b(save|close|quit|replace|overwrite|revert|erase|empty|share|upload)\b|\u4fdd\u5b58|\u5173\u95ed|\u66ff\u6362|\u8986\u76d6|\u8fd8\u539f|\u6e05\u7a7a|\u5171\u4eab|\u5206\u4eab|\u4e0a\u4f20/i;
/** What stakes.ts reads of a target, from its outline entry: an app has no forms, so nothing submits one. */
export const factsOf = (r: Row | undefined, words = r?.label ?? ""): Facts => ({ form: null, submits: false, words, field: FIELD.test(r?.role ?? ""), multi: r?.role === "AXTextArea", link: r?.role === "AXLink", search: r?.role === "AXSearchField", filled: r?.password === true ? "password" : "", sends: "", card: false });

/** A key as the helper names it: lower case, modifiers first and sorted, as `cmd+shift+z`. */
export const keyName = (key: string): string => ((p) => [...p.slice(0, -1).sort(), ...p.slice(-1)].join("+"))(key.toLowerCase().split("+").map((k) => k.trim().replace(/^(command|meta)$/, "cmd").replace(/^enter$/, "return")));
/** keys pressed without a question: moving, and the helper's shortcuts that copy, select, find and undo */
const HARMLESS = /^(tab|shift\+tab|escape|up|down|left|right|home|end|pageup|pagedown|cmd\+[acfz]|cmd\+shift\+z)$/;

/** A step's own risk, whatever was granted: never (the person's), ask (and why), or nothing. `copy`: the window is shown to be Kiso's
 *  copy; `button`: the window's default button, which Return presses; `dialog`: the words of the sheet that holds what is pressed, or
 *  null when a sheet is open and Kiso cannot tell what it holds. */
export function risk(input: Readonly<Record<string, unknown>>, row: Row | undefined, copy: boolean, button?: Row, dialog?: string | null): { ask?: string; never?: string } {
	const action = String(input["action"]);
	if (action === "scroll") return {};
	if (action === "press") {
		const key = keyName(String(input["key"] ?? "")), field = FIELD.test(row?.role ?? "");
		// Space presses what has the focus, except in a field; Return the window's default button, except in a box of lines
		if (key === "space") return field ? {} : risk({ action: "click" }, row, copy, undefined, dialog);
		// in a box of lines Return often sends what is in it (web apps above all): `type` puts a line break in without a key
		if (key === "return" && row?.role === "AXTextArea") return { ask: "Return in a box of lines may send it; `type` puts a line break in without a key" };
		if (key === "return") return button === undefined ? { ask: "Return presses the window's default button, and Kiso cannot tell which it is" } : ((r) => (r.ask !== undefined ? { ask: `Return presses "${button.label}": ${r.ask}` } : r))(risk({ action: "click" }, button, copy, undefined, dialog));
		if ((key === "delete" || key === "forwarddelete") && field) return {};
		return HARMLESS.test(key) ? {} : { ask: `${String(input["key"])} is not a key Kiso presses without asking` };
	}
	// E3: a drag may move or throw away; a point has no name; a right click reads its menu, and an item it chooses is judged as one
	if (action === "drag") return { ask: "a drag may move or throw away what it takes" };
	if (action === "click" && input["x"] !== undefined) return { ask: "a click at a point has no name to judge it by" };
	if (action === "click" && input["button"] === "right") return input["item"] === undefined ? {} : risk({ action: "menu", path: [String(input["item"])] }, row, copy);
	const path = Array.isArray(input["path"]) ? input["path"].map(String) : [];
	const words = action === "menu" ? (path.at(-1) ?? "") : (row?.label ?? "");
	const said = stakes({ act: action === "set" || action === "type" ? "type" : "click" }, factsOf(row, words), "");
	if (said.never !== undefined || said.ask !== undefined) return said;
	if ((action === "click" || action === "menu") && words.trim() === "") return { ask: "it has no name to judge it by" };
	// a harmless name in a harmful sheet ("Delete the sheet Drafts?", OK): the sheet's words are judged too
	if (action === "click" && dialog === null) return { ask: "a sheet is open, and Kiso cannot tell which controls are in it" };
	if (action === "click" && typeof dialog === "string") {
		const around = risk({ action: "click" }, { ...(row ?? { element_index: 0, role: "AXButton", value: "", password: false, enabled: true }), label: dialog }, copy);
		if (around.never !== undefined || around.ask !== undefined) return { ...around, ...(around.ask !== undefined ? { ask: `the sheet it is in: ${around.ask}` } : {}) };
	}
	return !copy && (action === "click" || action === "menu") && DOCUMENT.test(words) ? { ask: `its name says "${DOCUMENT.exec(words)![0]}", on a document that is not Kiso's copy` } : {};
}
