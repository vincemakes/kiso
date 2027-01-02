import { existsSync } from "node:fs";
import { join } from "node:path";
import { plain } from "@vincemakes/kiso-browser/main";
import type { ComputerCall } from "../computer-tool.js";
import { notDocument } from "./documents.js";
import { adhocNo, away, named, REFUSED } from "./lines.js";
import { said } from "./said.js";
import type { ComputerNamed } from "./use.js";

/** How an `open` of the model's `computer` tool is judged (ADR-0073 section 3): refused, asked for the app or the file, or nothing
 *  to ask; the same before it is asked and again as it runs. The rest of a call is judged in use.ts. */

export type App = { name: string; bundle_id: string; at_most: "look" | "use" | "no"; refused: string | null };
/** `adhoc`: the cdhash of the build the person is asked about, which alone the grant covers */
/** `bundle`: the app an `open` was judged and asked for; `hit`: the outline row a click at a point lands on (the helper's `at`), judged and sent as a click on that row */
export interface Need { readonly bundle?: string; readonly hit?: number; readonly ask?: string; readonly never?: string; readonly refused?: string; readonly grant?: "look" | "use"; readonly adhoc?: string; readonly seal?: string; readonly named?: Omit<ComputerNamed, "call"> }
/** what the judgement reads of the conversation: the running apps, an app's bundle on disk, its grants and holds, a person at the Mac */
export interface Opening {
	apps(): Promise<App[]>;
	judge(by: { name: string } | { bundle_id: string }): Promise<(App & { adhoc?: string }) | null | undefined>;
	granted(bundle: string): boolean;
	present(): boolean;
	taken(bundle: string): boolean;
}

export async function opening(o: Opening, input: Readonly<Record<string, unknown>>, doc: ComputerCall["document"]): Promise<Need> {
	const name = named(String(input["app"]));
	// one that does not run is judged from its bundle on disk (the helper's `judge`), so it is refused before it is asked or started
	const running = (await o.apps()).find((a) => a.name.toLowerCase() === name.toLowerCase() || a.bundle_id === name);
	const app: (App & { adhoc?: string }) | null | undefined = running ?? (await o.judge({ name }));
	if (app === null) return { refused: `Nothing was done: there is no app named ${name} in the Applications folders.` };
	// the person took a window of it over: it is theirs until they give it back (the helper keeps the holder past a close)
	if (app != null && o.taken(app.bundle_id)) return { refused: said({ ok: false, error: "TAKEN_OVER" }).text };
	if (app?.refused != null) return { refused: `${app.name} is not one Kiso may use: ${REFUSED[app.refused] ?? app.refused}.`, named: { app: app.name, bundle: app.bundle_id, act: "open", refused: REFUSED[app.refused] ?? app.refused } };
	// the file as read_file places it: never from the secret places, and outside the folder asked, whatever was granted
	if (doc !== undefined && "refused" in doc) return { refused: `Nothing was done: ${plain(String(input["file"]), 200) ?? "that file"}: ${doc.refused}.` };
	const bad = doc === undefined ? undefined : notDocument(doc.full);
	if (doc !== undefined && bad !== undefined) return { refused: `Nothing was done: ${doc.full} ${bad}.` };
	const granted = o.granted(app?.bundle_id ?? ""), outside = doc !== undefined && !doc.inside;
	if (granted && !outside) return {};
	const who = app?.name ?? name, where = doc === undefined ? "" : `a copy of ${doc.full}, outside this conversation's folder`;
	if (!o.present()) return { refused: granted ? `Nothing was done: ${where.replace(/^a copy of /, "")} is asked first, and only a person at this Mac can allow it. Nobody is at it now: do it another way.` : away(who) };
	// a new grant of an app signed ad hoc: asked with a line of its own, for this build only (its cdhash, in the seal too)
	const adhoc = granted || app == null ? undefined : (running !== undefined ? await o.judge({ bundle_id: app.bundle_id }) : app)?.adhoc;
	const seal = JSON.stringify(["open", name.toLowerCase(), app?.bundle_id, doc?.full, ...(adhoc !== undefined ? [adhoc] : [])]);
	const judged = app != null ? { bundle: app.bundle_id } : {};
	const card = { app: who, ...(app !== undefined ? { bundle: app.bundle_id } : {}), act: "open", ...(doc !== undefined ? { copy: doc.full } : {}), ...(outside ? { outside: true as const } : {}) };
	if (granted) return { ask: `Kiso would open ${where}, in ${who}`, seal, ...judged, named: card };
	const unsigned = adhoc !== undefined ? { adhoc: true as const, no: adhocNo(who) } : {};
	return { ask: `Kiso would use ${who}${outside ? `, with ${where}` : ""}`, grant: "use", ...judged, ...(adhoc !== undefined ? { adhoc } : {}), seal, named: { ...card, ...(app?.at_most === "look" ? { level: "look" as const, lookOnly: true as const } : { level: "use" as const }), ...unsigned } };
}

/** An Electron app builds its tree for Accessibility only once asked (the helper asks at open), and a look right after may read it
 *  before it is built: the window's frame and buttons, with no web area in it (Proof E on the mini, 2027-01-01, 10 of 10 opens:
 *  11 or 12 rows and no AXWebArea at once, 21 rows with the web area and its <select> about 2.0 s later). An Electron app's first look
 *  with no web area is read again, with no picture, every 200 ms for 3 s at most, until one is read; then once more as asked (the
 *  picture with it), and that is the page the model gets. Another app, or a tree already built, has the one look. `look(true)` is the
 *  look as asked, `look(false)` one with no picture; `roles` are the roles of what the last look gave. */
export async function built<R>(look: (asked: boolean) => Promise<R>, roles: () => readonly (string | undefined)[], path: () => Promise<unknown>, halted: () => boolean, sleep: (ms: number) => Promise<unknown>, clock = Date.now): Promise<R> {
	const web = (): boolean => roles().includes("AXWebArea");
	const first = await look(true);
	if (web()) return first;
	const where = await path();
	if (typeof where !== "string" || !existsSync(join(where, "Contents/Frameworks/Electron Framework.framework"))) return first;
	for (const until = clock() + 3_000; !web() && clock() < until && !halted(); ) if ((await sleep(200), !halted())) await look(false);   // a stop in the sleep: no look
	return halted() ? first : look(true);
}
