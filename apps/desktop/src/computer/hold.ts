import type { TabEvent } from "../browser/calls.js";
import type { HelperLink } from "./helper.js";

/**
 * What the person sees of the model's `computer` tool beside its cards: each app's icon, who holds each page (the overlay's bar in Kiso
 * Computer: Stop, Take over, Return control), the apps allowed now (ComputerUse's grants, for Settings), and the picture card's Show.
 * Who holds a page is the helper's alone (Overlay.swift): it refuses an action there; main only draws what it hears. Beside the app
 * (src/beside.ts), the strip in Kiso's window has the bar's keys: they go to the helper as the bar's do, and come back as the bar's.
 */
type Told = Extract<TabEvent, { type: "computer" }>;
export interface Holds {
	/** the helper as `use.ts` connects to it, now also heard and watched here */
	link(link: HelperLink | { failed: string }): HelperLink | { failed: string };
	/** what goes to kiso's page: the tool's event with the icons and holders added */
	tell(event: TabEvent): void;
	show(work: string, page: string): Promise<void>;
	/** the person holds a window of this app, from any conversation (the helper's holder is the window's): use.ts refuses to open it
	 *  again until they give it back */
	taken(bundle: string): boolean;
	/** the Mac is going to sleep: the helper drops the model's pages with no bar event; the person's holds stay */
	forget(): void;
	/** some conversation holds an app: the key to go beside it is offered */
	holding(): boolean;
	/** a key of the strip, the bar's way */
	press(work: string, page: string, press: "stop" | "take" | "give"): Promise<void>;
	/** the page the strip shows ("" for none): its bar stands aside while Kiso's window shows it (Overlay.swift) */
	strip(work: string, page: string): Promise<void>;
	/** Settings' rows: on now, on at the next start, the permissions (when the helper runs), and the apps allowed now */
	settings(grants: () => readonly { work: string; app: string; bundle: string; level: "look" | "use" }[] | undefined): Promise<object>;
}

const BUNDLE = /^[\w.-]{1,255}$/;

/** `icon`: the app's own icon as a data URL (apps.ts), asked once per app; `on`: the tool is on in this run of Kiso; `kiso`: the number
 *  of Kiso's window. No Electron here. */
export function holds(send: (event: TabEvent) => void, stop: (work: string) => void, on: boolean, iconOf: (bundle: string) => Promise<string | undefined>, next: () => boolean, kiso: () => number | undefined): Holds {
	let helper: HelperLink | undefined;
	const icons = new Map<string, Promise<string | undefined>>();
	const held = new Map<string, Record<string, "agent" | "human">>();
	/** each page's app, as it was opened (`${work}\n${page}`): a page keeps its holder past the model's close, goes with its window
	 *  (`gone`), and gives the strip its words */
	const apps = new Map<string, string>();
	let stripped = { work: "", page: "" };
	/** pages the model closed that the helper kept for the person's hold: given back, the helper drops them, so they go here too */
	const kept = new Set<string>();
	const appsOf = (work: string): Record<string, string> => Object.fromEntries([...apps].filter(([k]) => k.startsWith(`${work}\n`)).map(([k, b]) => [k.slice(work.length + 1), b]));
	const last = new Map<string, Told>();
	/** Stop on a bar: the page stops the conversation's run when this grows (stream/WorkView.tsx) */
	const stops = new Map<string, number>();
	/** one after another, so a slow icon never lets an older list overwrite a newer one */
	let queue = Promise.resolve();
	const again = (work: string): void => void ((e) => e !== undefined && (queue = queue.then(() => tell(e))))(last.get(work));
	async function tell(event: TabEvent): Promise<void> {
		if (event.type !== "computer") return send(event);
		last.set(event.work, event);
		const bundles = [...new Set(event.named.map((n) => n.bundle).filter((b): b is string => b !== undefined && BUNDLE.test(b)))];
		for (const b of bundles) if (!icons.has(b)) icons.set(b, iconOf(b));
		const pairs = await Promise.all(bundles.map(async (b) => [b, await icons.get(b)] as const));
		send({ ...event, icons: Object.fromEntries(pairs.filter((p): p is readonly [string, string] => p[1] !== undefined)), held: held.get(event.work) ?? {}, stops: stops.get(event.work) ?? 0, apps: appsOf(event.work) });
	}
	/** the pages the helper dropped with no event (revoke, sleep, a permission gone): their holders go, and the cards are told; on a
	 *  sleep or a permission gone the person's stay, as the helper keeps them (Overlay.swift) */
	const drop = (which: (work: string, page: string) => boolean): void => {
		for (const [work, of] of held) {
			const left = Object.fromEntries(Object.entries(of).filter(([page]) => !which(work, page)));
			if (Object.keys(left).length === Object.keys(of).length) continue;
			for (const page of Object.keys(of)) if (!(page in left)) apps.delete(`${work}\n${page}`), kept.delete(`${work}\n${page}`);
			held.set(work, left);
			again(work);
		}
	};
	const models = (work: string, page: string): boolean => held.get(work)?.[page] !== "human";
	/** a sleep or a permission gone: the model's pages go, and the helper keeps the person's as it keeps a closed one */
	const slept = (): void => (drop(models), [...held].forEach(([w, of]) => Object.keys(of).forEach((p) => kept.add(`${w}\n${p}`))));
	const heard = (e: Record<string, unknown>): void => {
		const work = String(e["conversation"] ?? ""), page = `a${String(e["page"])}`;
		const of = { ...held.get(work) };
		if (e["event"] === "gone") delete of[page], apps.delete(`${work}\n${page}`), kept.delete(`${work}\n${page}`);
		else if (e["press"] === "stop") (stop(work), stops.set(work, (stops.get(work) ?? 0) + 1));
		else if (e["press"] === "give" && kept.delete(`${work}\n${page}`)) delete of[page], apps.delete(`${work}\n${page}`);
		else if (e["press"] === "take" || e["press"] === "give") of[page] = e["press"] === "take" ? "human" : "agent";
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
				// who holds a page is the helper's: it refuses an action itself; main only draws what it hears
				const a = await call(request), work = String(request["conversation"] ?? "");
				if (request["call"] === "revoke") drop((w, page) => w === work && apps.get(`${w}\n${page}`) === request["bundle_id"]);
				if (a.error === "ASLEEP" || a.error === "PERMISSION_GONE") slept();
				if (a.ok && request["call"] === "close" && a["kept"] === true) kept.add(`${work}\na${String(request["page"])}`);
				if (a.ok && request["call"] === "close" && a["kept"] !== true) drop((w, page) => w === work && page === `a${String(request["page"])}`);
				if (a.ok && request["call"] === "open") kept.delete(`${work}\na${String(a["page"])}`);
				if (a.ok && request["call"] === "open") held.set(work, { ...held.get(work), [`a${String(a["page"])}`]: "agent" }), apps.set(`${work}\na${String(a["page"])}`, String(request["bundle_id"]));
				return a;
			};
			void link.closed.then(() => ((helper = undefined), held.clear(), apps.clear(), kept.clear(), (stripped = { work: "", page: "" })));
			return link;
		},
		tell: (event) => void (queue = queue.then(() => tell(event))),
		async settings(grants) {
			// the helper is asked only when it runs already: Settings never starts it
			const s = on && helper !== undefined ? await helper.call({ call: "status" }) : undefined;
			const allowed = await Promise.all((grants() ?? []).map(async (g) => ({ ...g, ...((i) => (i === undefined ? {} : { icon: i }))(await icons.get(g.bundle)) })));
			return { on, next: next(), ...(s !== undefined ? { permitted: s["accessibility"] === true && s["screenRecording"] === true } : {}), ...(on ? { allowed } : {}) };
		},
		forget: slept,
		taken: (bundle) => [...held].some(([work, of]) => Object.entries(of).some(([page, h]) => h === "human" && apps.get(`${work}\n${page}`) === bundle)),
		// the person asked for it: the app's window comes to the front
		show: async (work, page) => void (await helper?.call({ call: "overlay", conversation: work, page: Number(page.slice(1)), show: true })),
		holding: () => [...held.values()].some((p) => Object.keys(p).length > 0),
		press: async (work, page, press) => void (await helper?.call({ call: "overlay", conversation: work, page: Number(page.slice(1)), press })),
		async strip(work, page) {
			const to = held.get(work)?.[page] !== undefined ? { work, page } : { work: "", page: "" }, was = stripped;
			if (to.work === was.work && to.page === was.page) return;
			stripped = to;
			const say = (s: typeof to, n: number | null): Promise<unknown> | undefined => (s.page === "" ? undefined : helper?.call({ call: "overlay", conversation: s.work, page: Number(s.page.slice(1)), strip: n }));
			await say(was, null);
			await say(to, kiso() ?? null);
		},
	};
}
