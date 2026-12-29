import type { TabEvent } from "../browser/calls.js";
import type { HelperLink } from "./helper.js";

/**
 * What the person sees of the model's `computer` tool beside its cards: each app's icon, who holds each page (the overlay's bar in Kiso
 * Computer: Stop, Take over, Return control), the apps allowed now (for Settings), and the picture card's Show. Take over is kept
 * here: while the person has a page, an action on it never reaches the helper, and given back, the page must be looked at first.
 */
type Told = Extract<TabEvent, { type: "computer" }>;
export interface Holds {
	/** the helper as `use.ts` connects to it, now also heard and watched here */
	link(link: HelperLink | { failed: string }): HelperLink | { failed: string };
	/** what goes to kiso's page: the tool's event with the icons and holders added */
	tell(event: TabEvent): void;
	show(work: string, page: string): Promise<void>;
	/** Settings' rows: on now, on at the next start, the permissions (when the helper runs), and the apps allowed now */
	settings(): Promise<object>;
}

const BUNDLE = /^[\w.-]{1,255}$/;
/** the last lines Kiso Computer said unasked, for the sitting's rows (computer-mini.mjs reads it in main); in memory only */
export const heardLately: Record<string, unknown>[] = [];
const ACTS = new Set(["click", "type", "press", "scroll", "menu", "set", "drag"]);
const TAKEN = "the person has taken this window over. Wait until they give it back, or ask them in your reply.";
const LOOK = "the person had this window and may have changed it. Look at it before you act again.";

/** `icon`: the app's own icon as a data URL (apps.ts), asked once per app; `on`: the tool is on in this run of Kiso. No Electron here. */
export function holds(send: (event: TabEvent) => void, stop: (work: string) => void, on: boolean, iconOf: (bundle: string) => Promise<string | undefined>, next: () => boolean): Holds {
	let helper: HelperLink | undefined;
	const icons = new Map<string, Promise<string | undefined>>();
	const held = new Map<string, Record<string, "agent" | "human">>();
	const last = new Map<string, Told>();
	/** Stop on a bar: the page stops the conversation's run when this grows (stream/WorkView.tsx) */
	const stops = new Map<string, number>();
	/** pages given back by the person, by conversation: looked at before any action */
	const unseen = new Set<string>();
	/** each conversation's grants, by bundle, as the helper answered them: its own word, not a mirror of the tool's */
	const grants = new Map<string, Map<string, "look" | "use">>();
	/** one after another, so a slow icon never lets an older list overwrite a newer one */
	let queue = Promise.resolve();
	const again = (work: string): void => void ((e) => e !== undefined && (queue = queue.then(() => tell(e))))(last.get(work));
	async function tell(event: TabEvent): Promise<void> {
		if (event.type !== "computer") return send(event);
		last.set(event.work, event);
		const bundles = [...new Set(event.named.map((n) => n.bundle).filter((b): b is string => b !== undefined && BUNDLE.test(b)))];
		for (const b of bundles) if (!icons.has(b)) icons.set(b, iconOf(b));
		const pairs = await Promise.all(bundles.map(async (b) => [b, await icons.get(b)] as const));
		send({ ...event, icons: Object.fromEntries(pairs.filter((p): p is readonly [string, string] => p[1] !== undefined)), held: held.get(event.work) ?? {}, stops: stops.get(event.work) ?? 0 });
	}
	const heard = (e: Record<string, unknown>): void => {
		heardLately.push(e), heardLately.splice(0, heardLately.length - 32);
		const work = String(e["conversation"] ?? ""), page = `a${String(e["page"])}`;
		const of = { ...held.get(work) };
		if (e["event"] === "gone") delete of[page];
		else if (e["press"] === "stop") (stop(work), stops.set(work, (stops.get(work) ?? 0) + 1));
		else if (e["press"] === "take" || e["press"] === "give") ((of[page] = e["press"] === "take" ? "human" : "agent"), e["press"] === "give" && unseen.add(`${work} ${page}`));
		held.set(work, of);
		again(work);
	};
	return {
		link(link) {
			if (!("call" in link)) return link;
			helper = link;
			link.heard = heard;
			const call = link.call;
			link.call = async (request) => {
				const work = String(request["conversation"] ?? ""), bundle = String(request["bundle_id"] ?? ""), page = `a${String(request["page"])}`;
				if (ACTS.has(String(request["call"])) && held.get(work)?.[page] === "human") return { ok: false, error: "TAKEN_OVER", message: TAKEN };
				if (ACTS.has(String(request["call"])) && unseen.has(`${work} ${page}`)) return { ok: false, error: "LOOK_FIRST", message: LOOK };
				const a = await call(request);
				if (a.ok && request["call"] === "look") unseen.delete(`${work} ${page}`);
				if (a.ok && request["call"] === "open") held.set(work, { ...held.get(work), [`a${String(a["page"])}`]: "agent" });
				if (a.ok && request["call"] === "grant") grants.set(work, (grants.get(work) ?? new Map()).set(bundle, a["level"] === "use" ? "use" : "look"));
				if (request["call"] === "revoke") grants.get(work)?.delete(bundle);
				return a;
			};
			void link.closed.then(() => ((helper = undefined), held.clear(), grants.clear()));
			return link;
		},
		tell: (event) => void (queue = queue.then(() => tell(event))),
		async settings() {
			// the helper is asked only when it runs already: Settings never starts it
			const s = on && helper !== undefined ? await helper.call({ call: "status" }) : undefined;
			const app = (work: string, bundle: string): string => last.get(work)?.named.find((n) => n.bundle === bundle)?.app ?? bundle;
			const allowed = await Promise.all([...grants].flatMap(([work, of]) => [...of].map(async ([bundle, level]) => ({ work, app: app(work, bundle), bundle, level, ...((i) => (i === undefined ? {} : { icon: i }))(await icons.get(bundle)) }))));
			return { on, next: next(), ...(s !== undefined ? { permitted: s["accessibility"] === true && s["screenRecording"] === true } : {}), ...(on ? { allowed } : {}) };
		},
		// the person asked for it: the app's window comes to the front
		show: async (work, page) => void (await helper?.call({ call: "overlay", conversation: work, page: Number(page.slice(1)), show: true })),
	};
}
