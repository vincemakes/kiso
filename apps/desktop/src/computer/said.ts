import { plain } from "../browser/live.js";
import type { BrowserReply } from "../browser/steps.js";
import type { Answer } from "./helper.js";
import { marked, named } from "./lines.js";

/** A menu's items as the model is shown them: the app's text, between its marks, a disabled one marked (off) */
export const menuOf = (app: string, items: readonly { name: string; enabled: boolean }[]): string => `The menu:\n${marked(named(app), items.map((i) => `${JSON.stringify(i.name)}${i.enabled ? "" : " (off)"}`))}`;

/** What the model reads of Kiso Computer Use's answer to a step (ADR-0073 section 6). */

const no = (text: string): BrowserReply => ({ text, error: "refused" });
/** E3's refusals in words; the rest are said as the helper names them (focus_not_taken: the owner's words, 2026-12-31) */
const WHY: Readonly<Record<string, string>> = { person_active: "the person is using the Mac now; try again shortly", use_element: "a control of the outline is there: act on its entry", covered: "something covers that point", outside_window: "that point is outside the window", no_picture: "a point needs a look with a picture", front_app_changed: "the app came to the front by itself, so Kiso takes no more points in it", password_field: "it is a password field", no_such_item: "the menu has no such item", has_submenu: "that item opens a submenu: name one of its items", unchecked: "Kiso could not see that point to check it", events_not_proven: "Kiso does not send that yet", menus_not_proven: "Kiso does not open menus yet", menu_open: "the app already shows a menu, perhaps the person's: nothing was sent", TAKEN_OVER: "the person has taken this window over; wait until they give it back, or ask them in your reply", NO_WINDOW: "that window is gone or Kiso can no longer mark it; `open` the app again", LOOK_FIRST: "look at this window first: the person may have changed it, or Kiso is not showing it is at work there", focus_not_taken: "the field would not take the focus while its app is behind", front_focused: "the person is using this app now. Wait until they switch away, or ask them to do this step", other_window: "the app's menus act on another of its windows now. Click into this window first", no_menu_item: "the menu has no such item" };

/** A cause of an outcome that is unknown, said in words of its own (the owner's, 2026-12-30): the helper's write went to an editable
 *  area of a page (it is not a leaf after the write), not a plain field */
const CAUSE: Readonly<Record<string, string>> = { not_a_leaf_after_write: "The text is in the field, but the field turned out to be an editable area of the page, not a plain text field: anything in it that was not shown was replaced, and the page was not told of the change, so it may not keep it. Kiso does not repeat it: look before you act again." };

/** The helper's words when a menu stands that it could not close (Menu.swift, `stands`). */
const STANDS = "A menu stands open in this app and Kiso Computer Use cannot close it: stop, and ask the person to press Escape.";

/** The helper's answer in words: done, nothing done (and why), or perhaps done, which Kiso never sends again. */
export function said(a: Answer): BrowserReply {
	// a menu stands that Kiso could not close: said whatever else is (the helper's own sentence)
	if (a["menu_closed"] === false) { const r = said({ ...a, menu_closed: undefined }); return { ...r, text: `${r.text} ${STANDS}` }; }
	const effect = a["effect"] !== undefined ? ` (${String(a["effect"])})` : "";
	if (a.ok && a["effect"] === "menu_read") return { text: `${a["why"] === "person_active" ? "The person is using the Mac now; try again shortly. " : ""}The menu was read and closed; nothing was chosen. Click again with \`item\`.` };
	// an event posted to the app (E3): it went, and only the next look shows whether it took
	if (a.ok && a["result"] === "uncertain") return { text: `Sent${effect}. Whether it took effect shows in the next look: look before you act again.` };
	// a double click may bring up another app or window (`came_up`): said, as Kiso does not use an app the person has not allowed
	const up = ((a["came_up"] as { apps?: { name: string }[] } | undefined)?.apps ?? []).map((p) => plain(p.name, 60)).filter((n) => n !== undefined);
	if (a.ok) return { text: `Done${effect}.${up.length > 0 ? ` It brought up ${up.join(", ")}, which Kiso uses only once allowed.` : ""} Look to see what changed.` };
	// in front, the person's focus, and a menu bound for another window, are said as they are (S12, must 1); no other cause: by index a
	// cause is what must not be said (use_element)
	const reason = WHY[a["cause"] === "front_focused" || a["cause"] === "other_window" ? String(a["cause"]) : String(a["why"] ?? a.error)], at = typeof a["element_index"] === "number" ? ` (e${a["element_index"]})` : "";
	const why = reason !== undefined ? `${reason}${at}.` : String(a["message"] ?? `${a.error ?? "it failed"}${a["why"] !== undefined ? `: ${String(a["why"])}` : ""}`);
	const cause = a["result"] === "uncertain" ? CAUSE[String(a["cause"])] : undefined;
	if (cause !== undefined) return { text: cause, error: "failed" };
	if (a["result"] === "uncertain") return { text: `It may have taken effect (${String(a["cause"] ?? a["why"] ?? a.error)}). Kiso does not repeat it: look before you act again.`, error: "failed" };
	// typed in part (should 9): what went in, never "Nothing was done", which a model believes and types it all again
	if (a["result"] === "partial") return { text: `${String(a["message"])} Look at the field, then type only what is missing.`, error: "failed" };
	if (a.error === "STALE_SNAPSHOT") return no("Nothing was done: the window changed since that snapshot. Look again.");
	return no(`Nothing was done: ${why}`);
}
