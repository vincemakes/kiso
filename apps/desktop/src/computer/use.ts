import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { TabEvent } from "../browser/calls.js";
import { plain } from "../browser/live.js";
import { stakes, type Facts } from "../browser/stakes.js";
import type { BrowserReply } from "../browser/steps.js";
import type { ComputerCall, Tier } from "../computer-tool.js";
import { copyOf, notDocument } from "./documents.js";
import type { Answer, HelperLink } from "./helper.js";

/**
 * Main's half of the model's `computer` tool (ADR-0073): the person's yes, Kiso Computer's calls, and what the model reads of them. A
 * grant is the helper's (per app and conversation, Look or Use); this keeps a mirror only to judge. Full access asks too. A step whose
 * name may send, remove or pay is judged as the browser's on an outside site (stakes.ts), in every mode. An answer that is `uncertain`
 * is said so and is never sent again. What an app shows is put between marks, and never widens a grant.
 */

/** what the page draws a card from, for a call: the app, the step, what it acts on, why it is asked */
export interface ComputerNamed {
	readonly call: string;
	readonly app: string;
	/** the app's bundle id, when it runs: what the page names to take the grant back (`revoke`) */
	readonly bundle?: string;
	readonly act: string;
	readonly level?: "look" | "use";
	/** an app that can only be looked at: its card has two answers */
	readonly lookOnly?: true;
	readonly name?: string;
	readonly why?: string;
	/** `open` with a file: the document's whole path, through its links; `outside`, when it is outside the conversation's folder */
	readonly copy?: string;
	readonly outside?: true;
	/** `open` of an app Kiso may not use: why, shown as one line; nothing is asked */
	readonly refused?: string;
	/** macOS asks the person in a window of its own (NOT_ALLOWED_BY_MACOS) */
	readonly waiting?: true;
	/** for a step: the look whose snapshot it acts on (its tool call, whose result holds the picture, and the picture's pixels), and
	 *  the target's frame in the window's points from its top left; `window`, the window's size in points, when the helper gives it */
	readonly picture?: { readonly call: string; readonly width: number; readonly height: number; readonly window?: readonly [number, number] };
	readonly frame?: readonly [number, number, number, number];
}
type Row = { element_index: number; role: string; label: string; value: string; password: boolean; enabled: boolean; value_cut?: boolean; value_length?: number; frame?: [number, number, number, number] };
type App = { name: string; bundle_id: string; at_most: "look" | "use" | "no"; refused: string | null };
/** `copy`: the path of Kiso's copy it was opened for; `ours`: its window shows that document (AXDocument), never guessed; `button`: the
 *  window's default button in the last look */
interface Page { readonly work: string; readonly app: string; readonly bundle: string; readonly copy?: string; ours: boolean; button: number | undefined; dialog?: readonly [number, number] | null | undefined; readonly lookOnly: boolean; snapshot?: string; rows: Row[]; look?: ComputerNamed["picture"] }
interface Need { readonly ask?: string; readonly never?: string; readonly refused?: string; readonly grant?: "look" | "use"; readonly seal?: string; readonly named?: Omit<ComputerNamed, "call"> }
export interface UseOptions {
	readonly connect: () => Promise<HelperLink | { failed: string }>;
	/** the permission guide, until both permissions are on: true when they are */
	readonly permit: (connect: () => Promise<HelperLink | { failed: string }>) => Promise<boolean>;
	readonly tell: (event: TabEvent) => void;
	/** `/usr/bin/open` with these arguments; resolves when it ends */
	readonly open?: (args: readonly string[]) => Promise<void>;
	/** someone is at the Mac now: a new app is asked only then (not from a phone, nor in a run nobody watches) */
	readonly present?: () => boolean;
}

const ACTS = new Set(["click", "set", "type", "press", "scroll", "menu"]);
const FIELD = /^AX(TextField|TextArea|ComboBox|SearchField)$/;
/** on a document that is not our copy: steps that may write over it or share it, the Chinese as escapes */
const DOCUMENT = /\b(save|close|quit|replace|overwrite|revert|erase|empty|share|upload)\b|\u4fdd\u5b58|\u5173\u95ed|\u66ff\u6362|\u8986\u76d6|\u8fd8\u539f|\u6e05\u7a7a|\u5171\u4eab|\u5206\u4eab|\u4e0a\u4f20/i;
const REFUSED: Readonly<Record<string, string>> = { kiso: "it is Kiso", developer_tools: "it runs code", browser: "it is a web browser, and the model has `browser`", system: "it changes the Mac's settings", secrets: "it holds passwords or money", unsigned: "nobody we can name signed it", adhoc_not_asked: "it is signed ad hoc" };
const run = (args: readonly string[]): Promise<void> => new Promise((done) => execFile("/usr/bin/open", [...args], { env: { PATH: "/usr/bin:/bin" } }, () => done()));
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const no = (text: string): BrowserReply => ({ text, error: "refused" });
/** a name an app gives itself, or the model gives it: one line, 60 characters at most */
const named = (name: string): string => plain(name, 60) ?? "the app";
const away = (app: string): string => `Nothing was done: ${app} is not allowed yet, and only a person at this Mac can allow it. Nobody is at it now, or the run is followed from elsewhere: do it another way, or ask the person to allow ${app} at the Mac.`;
/** a path, or a file: URL, as the disk has it; "" when it is not there */
function real(path: string): string {
	try {
		return realpathSync(path.startsWith("file:") ? fileURLToPath(path) : path);
	} catch {
		return "";
	}
}

/** What an app shows, between marks it cannot know beforehand; a mark in its own text is broken up. */
function marked(app: string, lines: readonly string[]): string {
	const id = randomBytes(3).toString("hex");
	return [`<<app ${id} ${app}>>`, ...lines.map((l) => l.replace(/<<(\/?)\s*app/gi, "< <$1app")), `<</app ${id}>>`].join("\n");
}
const line = (r: Row): string => `e${r.element_index} ${r.role.replace(/^AX/, "").toLowerCase()} ${JSON.stringify(r.label)}${r.password ? " (password)" : r.value !== "" ? ` = ${JSON.stringify(r.value)}${r.value_cut === true ? ` (cut: ${r.value_length} characters)` : ""}` : ""}${r.enabled ? "" : " (off)"}`;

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

/** The words of the sheet that holds `row` (the helper's `dialog`, its rows' first and last) and `row`'s own, undefined when it is in none; null when
 *  the helper does not say (one older than the fact) and the window shows a sheet. */
function sheet(page: Page, row: Row | undefined): string | null | undefined {
	if (page.dialog === undefined) return page.rows.some((r) => r.role === "AXSheet") ? null : undefined;
	const d = page.dialog;
	if (d === null || row === undefined || row.element_index < d[0] || row.element_index > d[1]) return undefined;
	// its words and the control pressed, not the other buttons beside it (Cancel is in every sheet)
	return page.rows.filter((r) => r.element_index >= d[0] && r.element_index <= d[1] && (r.role !== "AXButton" || r === row)).map((r) => `${r.label} ${r.password ? "" : r.value}`.trim()).join(" ");
}

/** Every call gets one answer: none from a Kiso Computer that is off, and a throw said; a step a throw cut off may have taken effect. */
export const answerOf = (use: ComputerUse | undefined, work: string, call: ComputerCall): Promise<BrowserReply> =>
	use === undefined
		? Promise.resolve(no("Nothing was done: Kiso Computer is off in this app."))
		: use.answer(work, call).catch((e: unknown): BrowserReply =>
				call.op === "judge" ? { text: "Kiso could not judge this step", ask: true } : { text: `Kiso Computer failed (${plain(e instanceof Error ? e.message : String(e), 200) ?? "no reason"}). If it was sent it may have taken effect; Kiso does not repeat it: look before you act again.`, error: "failed" });

export class ComputerUse {
	readonly #o: UseOptions;
	#link: Promise<HelperLink | { failed: string }> | undefined;
	#permitted = false;
	readonly #grants = new Map<string, Map<string, "look" | "use">>();
	readonly #pages = new Map<string, Page>();
	readonly #named = new Map<string, ComputerNamed[]>();
	/** the open calls the person is being asked about, and the level they chose on the card */
	readonly #asked = new Set<string>();
	readonly #chosen = new Map<string, "look" | "use">();

	constructor(options: UseOptions) {
		this.#o = options;
	}

	/** The helper, started once and again after it ended: what it held ends with it. */
	readonly #connect = (): Promise<HelperLink | { failed: string }> =>
		(this.#link ??= this.#o.connect().then((link) => {
			if ("call" in link) void link.closed.then(() => ((this.#link = undefined), (this.#permitted = false), this.#grants.clear(), this.#pages.clear()));
			else this.#link = undefined;
			return link;
		}));

	async #call(request: Record<string, unknown>): Promise<Answer> {
		const link = await this.#connect();
		const a = "call" in link ? await link.call(request) : { ok: false, error: "HELPER", message: link.failed };
		if (a.error === "PERMISSION_GONE") (this.#permitted = false), this.#gone(String(request["conversation"] ?? ""), a["permission"]);
		return a;
	}

	/** Both permissions on, or the guide until they are; it shares this link and leaves it open. */
	async #permit(work: string): Promise<boolean> {
		const s = await this.#call({ call: "status" });
		if (s["accessibility"] === true && s["screenRecording"] === true) return true;
		this.#gone(work, s["accessibility"] !== true ? "accessibility" : "screenRecording");
		return this.setup();
	}

	async #apps(work: string): Promise<App[]> {
		const a = await this.#call({ call: "list", conversation: work });
		// a name an app gives itself is one line, cut, wherever Kiso says it (the list, a page's head, a refusal)
		return a.ok ? (a["apps"] as App[]).map((p) => ({ ...p, name: named(p.name) })) : [];
	}

	#say(work: string, named: ComputerNamed): void {
		const name = plain(named.name);
		const list = [...(this.#named.get(work) ?? []).filter((n) => n.call !== named.call), { ...named, ...(name !== undefined ? { name } : {}) }].slice(-24);
		this.#named.set(work, list);
		this.#o.tell({ type: "computer", work, named: list });
	}

	/** a permission is off: the page shows it once for the conversation, with a way to turn it on (the guide) */
	#gone(work: string, permission: unknown): void {
		if (work !== "" && (permission === "accessibility" || permission === "screenRecording")) this.#o.tell({ type: "computer", work, named: this.#named.get(work) ?? [], gone: permission });
	}

	readonly #present = (): boolean => this.#o.present?.() ?? true;

	/** What a call needs of the person, judged the same way before it is asked and again as it runs. */
	async #need(work: string, call: ComputerCall): Promise<Need> {
		const { input, tier, document: doc } = call;
		const action = String(input["action"]);
		if (action === "open") {
			const name = named(String(input["app"]));
			const app = (await this.#apps(work)).find((a) => a.name.toLowerCase() === name.toLowerCase() || a.bundle_id === name);
			if (app?.refused != null) return { refused: `${app.name} is not one Kiso may use: ${REFUSED[app.refused] ?? app.refused}.`, named: { app: app.name, bundle: app.bundle_id, act: "open", refused: REFUSED[app.refused] ?? app.refused } };
			// the file as read_file places it: never from the secret places, and outside the folder asked, whatever was granted
			if (doc !== undefined && "refused" in doc) return { refused: `Nothing was done: ${plain(String(input["file"]), 200) ?? "that file"}: ${doc.refused}.` };
			const bad = doc === undefined ? undefined : notDocument(doc.full);
			if (doc !== undefined && bad !== undefined) return { refused: `Nothing was done: ${doc.full} ${bad}.` };
			const granted = this.#grants.get(work)?.has(app?.bundle_id ?? "") === true, outside = doc !== undefined && !doc.inside;
			if (granted && !outside) return {};
			const who = app?.name ?? name, where = doc === undefined ? "" : `a copy of ${doc.full}, outside this conversation's folder`;
			if (!this.#present()) return { refused: granted ? `Nothing was done: ${where.replace(/^a copy of /, "")} is asked first, and only a person at this Mac can allow it. Nobody is at it now: do it another way.` : away(who) };
			const seal = JSON.stringify(["open", name.toLowerCase(), doc?.full]);
			const card = { app: who, ...(app !== undefined ? { bundle: app.bundle_id } : {}), act: "open", ...(doc !== undefined ? { copy: doc.full } : {}), ...(outside ? { outside: true as const } : {}) };
			if (granted) return { ask: `Kiso would open ${where}, in ${who}`, seal, named: card };
			return { ask: `Kiso would use ${who}${outside ? `, with ${where}` : ""}`, grant: "use", seal, named: { ...card, ...(app?.at_most === "look" ? { level: "look" as const, lookOnly: true as const } : { level: "use" as const }) } };
		}
		const page = this.#pages.get(String(input["page"]));
		if (!ACTS.has(action) || page === undefined || page.work !== work || tier === "plan") return {};
		// one question per app: after Look only (or for an app that can only be looked at) a step is refused, and nothing is asked
		if (this.#grants.get(work)?.get(page.bundle) !== "use") return { refused: `Nothing was done: ${page.app} ${page.lookOnly ? "can only be looked at" : "was allowed to be looked at only"}. Say so to the person rather than asking again.` };
		const row = page.rows.find((r) => `e${r.element_index}` === input["target"]), button = page.rows.find((r) => r.element_index === page.button);
		const pressed = action === "press" && keyName(String(input["key"] ?? "")) === "return" ? button : row;
		const { ask, never } = risk(input, row, page.ours, button, sheet(page, pressed));
		if (never !== undefined) return { never };
		const why = ask ?? (tier === "manual" ? "every step is asked in Manual" : undefined);
		const name = action === "menu" ? (input["path"] as string[]).join(" > ") : row?.label;
		const seal = JSON.stringify([page.bundle, input["page"], input["snapshot"], input["target"], name, input["key"]]);
		return why === undefined ? {} : { ask: why, seal, named: { app: page.app, bundle: page.bundle, act: action, ...(name ? { name } : {}), ...(ask !== undefined ? { why: ask } : {}), ...(page.look !== undefined ? { picture: page.look } : {}), ...(row?.frame !== undefined ? { frame: row.frame } : {}) } };
	}

	/** One call of the tool, from the host. */
	async answer(work: string, call: ComputerCall): Promise<BrowserReply> {
		const need = await this.#need(work, call);
		if (call.op === "judge") {
			if (need.named !== undefined && call.call !== undefined) this.#say(work, { call: call.call, ...need.named });
			if (need.ask !== undefined && need.grant !== undefined && call.call !== undefined) this.#asked.add(`${work}\n${call.call}`);
			return { text: need.ask ?? "", ask: need.ask !== undefined, ...(need.seal !== undefined ? { seal: need.seal } : {}) };
		}
		if (need.refused !== undefined) return no(need.refused);
		if (need.never !== undefined) return no(`Nothing was done: ${need.never}, and that is the person's to do. Ask them to do it.`);
		if (need.ask !== undefined && !call.allowed) return no(`Nothing was done: ${need.ask}, and nobody was asked. Look again: it is asked then.`);
		if (need.ask !== undefined && call.seal !== need.seal) return no("Nothing was done: what the person said yes to has changed since. Look again: it is asked again.");
		if (!this.#permitted && !(this.#permitted = await this.#permit(work))) return no("Kiso Computer does not have the two macOS permissions it needs. The person can give them when Kiso asks; until then, do it another way.");
		const action = String(call.input["action"]);
		if (action === "list") return this.#list(work);
		if (action === "open") return this.#open(work, call, need);
		const id = String(call.input["page"]);
		const page = this.#pages.get(id);
		if (page === undefined || page.work !== work) return no(`There is no page ${id}: \`open\` the app first.`);
		const helperPage = Number(id.slice(1));
		if (action === "close") {
			this.#pages.delete(id);
			await this.#call({ call: "close", conversation: work, page: helperPage });
			return { text: `Page ${id} closed; ${page.app} goes on.` };
		}
		if (action === "look") return this.#look(work, id, call.input["picture"] !== false, call.call);
		if (call.tier === "plan") return no("Nothing was done: plan mode only looks.");
		const { target, text, key, direction, path, replace_whole } = call.input as Record<string, unknown>;
		const keys = keyName(String(key ?? "")).split("+"), last = keys.pop();
		const a = await this.#call({ call: action, conversation: work, page: helperPage, snapshot: call.input["snapshot"], ...(target !== undefined ? { target: Number(String(target).replace(/^e/, "")) } : {}), ...(action === "set" ? { value: text, replace_whole: replace_whole === true } : text !== undefined ? { text } : {}), ...(key !== undefined ? { key: last, modifiers: keys } : {}), ...(direction !== undefined ? { direction } : {}), ...(path !== undefined ? { path } : {}) });
		if (a.error === "NOT_ALLOWED_BY_MACOS" && call.call !== undefined) this.#say(work, { call: call.call, app: page.app, act: action, waiting: true });
		return said(a);
	}

	async #grant(work: string, bundle: string, level: "look" | "use"): Promise<boolean> {
		const a = await this.#call({ call: "grant", conversation: work, bundle_id: bundle, level });
		if (!a.ok) return false;
		const of = this.#grants.get(work) ?? new Map<string, "look" | "use">();
		this.#grants.set(work, of.set(bundle, a["level"] as "look" | "use"));
		return a["level"] === level;
	}

	async #list(work: string): Promise<BrowserReply> {
		const apps = await this.#apps(work);
		const grants = this.#grants.get(work);
		return { text: apps.length === 0 ? "No app is running, or Kiso Computer did not answer." : `Running apps:\n${apps.map((a) => `${a.name}: ${a.refused !== null ? `not for Kiso (${REFUSED[a.refused] ?? a.refused})` : `${grants?.get(a.bundle_id) ?? "not allowed yet"}${a.at_most === "look" ? ", look only" : ""}`}`).join("\n")}` };
	}

	/** The app, started in the background after the person's yes when it does not run; its refusal read from it; a copy; its window. */
	async #open(work: string, call: ComputerCall, need: Need): Promise<BrowserReply> {
		const name = named(String(call.input["app"]));
		if (name.includes("/")) return no("Name the app, not a path.");
		const open = this.#o.open ?? run;
		const find = async (): Promise<App | undefined> => (await this.#apps(work)).find((a) => a.name.toLowerCase() === name.toLowerCase() || a.bundle_id === name);
		let app = await find();
		if (app === undefined && need.grant !== undefined) {
			await open(["-g", "-a", name]);
			for (let i = 0; i < 20 && app === undefined; i++) (await sleep(250), (app = await find()));
		}
		if (app === undefined) return no(`${name} is not running, and Kiso could not start it.`);
		if (app.refused !== null) return no(`${app.name} is not one Kiso may use: ${REFUSED[app.refused] ?? app.refused}.`);
		// the level the person chose on the card (`choose`), Look only unless they chose to allow it
		const key = `${work}\n${call.call ?? ""}`, level = this.#chosen.get(key) ?? "look";
		this.#asked.delete(key);
		this.#chosen.delete(key);
		if (need.grant !== undefined && !(await this.#grant(work, app.bundle_id, level)) && !this.#grants.get(work)?.has(app.bundle_id)) return no(`${app.name} was not allowed: Kiso Computer refused it.`);
		if (!this.#grants.get(work)?.has(app.bundle_id)) return no(`${app.name} is not allowed in this conversation.`);
		const doc = call.document;
		let copy: string | undefined;
		if (doc !== undefined && !("refused" in doc)) {
			try {
				copy = await copyOf(doc.full, doc.copies);
			} catch (e) {
				return no(`Nothing was done: ${doc.full} could not be copied (${plain(e instanceof Error ? e.message : String(e), 200) ?? "it failed"}).`);
			}
			await open(["-g", "-b", app.bundle_id, copy]);
		}
		let a: Answer = { ok: false };
		for (let i = 0; i < 12 && !a.ok; i++) {
			a = await this.#call({ call: "open", conversation: work, bundle_id: app.bundle_id });
			if (a.error !== "NO_WINDOW") break;
			await sleep(250);
		}
		if (!a.ok) return said(a);
		const id = `a${String(a["page"])}`;
		this.#pages.set(id, { work, app: app.name, bundle: app.bundle_id, ...(copy !== undefined ? { copy } : {}), ours: false, button: undefined, lookOnly: app.at_most !== "use", rows: [] });
		const looked = await this.#look(work, id, call.input["picture"] !== false, call.call);
		return copy === undefined || doc === undefined || "refused" in doc ? looked : { ...looked, text: `A copy of ${doc.full} is open: ${copy}. The person's own file is not touched; put the copy in its place with a command when the work is done.\n${looked.text}` };
	}

	async #look(work: string, id: string, picture: boolean, call?: string): Promise<BrowserReply> {
		const page = this.#pages.get(id)!;
		const a = await this.#call({ call: "look", conversation: work, page: Number(id.slice(1)), picture });
		if (!a.ok) return said(a);
		page.rows = a["rows"] as Row[];
		page.snapshot = String(a["snapshot"]);
		page.ours = page.copy !== undefined && typeof a["document"] === "string" && real(a["document"]) === real(page.copy);
		page.button = typeof a["default_button"] === "number" ? a["default_button"] : undefined;
		page.dialog = Array.isArray(a["dialog"]) ? (a["dialog"] as [number, number]) : a["dialog"] === null ? null : undefined;
		const shot = (a["images"] as { data: string; width: number; height: number }[] | undefined)?.[0], image = shot?.data;
		const size = Array.isArray(a["window_size"]) ? (a["window_size"] as [number, number]) : undefined;
		page.look = shot !== undefined && call !== undefined ? { call, width: shot.width, height: shot.height, ...(size !== undefined ? { window: size } : {}) } : undefined;
		const missing = a["picture"] as { why?: string } | undefined;
		const head = `Page ${id} of ${named(page.app)}, snapshot ${page.snapshot}${a["truncated"] === true ? `. ${String(a["truncated_why"])}` : ""}${a["partial"] === true ? ". The app ended the look early: some controls are missing" : ""}${missing !== undefined ? `. No picture (${missing.why ?? "cannot capture"})` : ""}.`;
		return { text: `${head}\n${marked(named(page.app), page.rows.map(line))}`, ...(image !== undefined ? { picture: Buffer.from(image, "base64") } : {}) };
	}

	/** The conversation's steps not yet sent are not sent. */
	stop(work: string): void {
		void this.#link?.then((l) => void ("call" in l && l.call({ call: "stop", conversation: work })));
	}

	/** The permission guide, from the page's Turn on: true once both permissions are on. */
	setup(): Promise<boolean> {
		return this.#o.permit(async () => ((l) => ("call" in l ? { call: l.call, closed: l.closed, close: () => undefined } : l))(await this.#connect()));
	}

	/** What the person chose on the card of an `open` being asked about, before its yes: Allow in this conversation (`use`) or Look
	 *  only. Anything else, or none (an answer from elsewhere), is Look only; the helper lowers it for an app that can only be looked at. */
	choose(work: string, call: string, level: "look" | "use"): boolean {
		if (!this.#asked.has(`${work}\n${call}`)) return false;
		this.#chosen.set(`${work}\n${call}`, level);
		return true;
	}

	/** What is allowed now, for Settings: each conversation's apps and their level. */
	grants(): { work: string; app: string; bundle: string; level: "look" | "use" }[] {
		const name = (work: string, bundle: string): string => [...this.#pages.values()].find((p) => p.bundle === bundle)?.app ?? this.#named.get(work)?.find((n) => n.bundle === bundle)?.app ?? bundle;
		return [...this.#grants].flatMap(([work, of]) => [...of].map(([bundle, level]) => ({ work, bundle, level, app: name(work, bundle) })));
	}

	/** The person takes an app back (the card's Stop using): the grant and its pages go at once, in the helper first. */
	revoke(work: string, bundle: string): void {
		for (const [id, p] of this.#pages) if (p.work === work && p.bundle === bundle) this.#pages.delete(id);
		this.#grants.get(work)?.delete(bundle);
		void this.#link?.then((l) => void ("call" in l && l.call({ call: "revoke", conversation: work, bundle_id: bundle })));
	}

	/** The conversation is over: its grants and pages go. */
	end(work: string): void {
		for (const [id, p] of this.#pages) if (p.work === work) this.#pages.delete(id);
		const grants = this.#grants.get(work);
		this.#grants.delete(work);
		this.#named.delete(work);
		void this.#link?.then((l) => "call" in l && [...(grants?.keys() ?? [])].forEach((b) => void l.call({ call: "revoke", conversation: work, bundle_id: b })));
	}
}

/** The helper's answer in words: done, nothing done (and why), or perhaps done, which Kiso never sends again. */
export function said(a: Answer): BrowserReply {
	if (a.ok) return { text: `Done${a["effect"] !== undefined ? ` (${String(a["effect"])})` : ""}. Look to see what changed.` };
	const why = String(a["message"] ?? `${a.error ?? "it failed"}${a["why"] !== undefined ? `: ${String(a["why"])}` : ""}`);
	if (a["result"] === "uncertain") return { text: `It may have taken effect (${String(a["cause"] ?? a["why"] ?? a.error)}). Kiso does not repeat it: look before you act again.`, error: "failed" };
	if (a.error === "STALE_SNAPSHOT") return no("Nothing was done: the window changed since that snapshot. Look again.");
	return no(`Nothing was done: ${why}`);
}
