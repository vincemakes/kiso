import type { BaseWindow, Rectangle, WebContentsView } from "electron";
import type { TabEvent } from "./calls.js";
import type { Lease } from "./lease.js";
import { metrics } from "./script.js";
import type { Named } from "./steps.js";

/**
 * The model's page, live where the person works (step I; the owner's ruling of 2026-12-23): the same view, never a copy or a stream of
 * pictures. It stands in a window that is never shown until its tab is in front in a Workbench; then it is moved into the person's window,
 * at its tab's place, and drawn smaller (`scale`) while it is laid out as wide as the model sees it. So the model's picture and every
 * position it acts on stay the page's own; only input is given at the drawn size (acts.ts). Behind again, it goes back. Kiso's page hears
 * whose page it is, who has it, its steps and where its last action was, and draws the edge and the pointer in its own page, over the
 * view and never in it, so the model's picture has none of them.
 */

/** where the last action was, what it was, and the key it pressed or the name of what it acted on */
export type Pointer = { readonly x: number; readonly y: number; readonly act: string; readonly key?: string; readonly name?: string };

export interface Live {
	readonly id: string;
	readonly view: WebContentsView;
	placed: Rectangle;
	behind: boolean;
	readonly size: { width: number; scale: number };
	readonly lease: Lease;
	/** its conversation, as the host names it; its actions so far, and the last one's place */
	work: string;
	steps: number;
	pointer: Pointer | null;
	/** what main said of the latest calls on it, for their cards (steps.ts Named), and how many times main gave it to the person */
	named: readonly Named[];
	handed: number;
	point: (at: { readonly x: number; readonly y: number } | null, act: string, key?: string, name?: string) => void;
	/** kiso's page is told again, as when the page's width changed */
	told: () => void;
}

export function eventOf(tab: Live): TabEvent {
	const page = tab.view.webContents;
	return { type: "model", tab: tab.id, work: tab.work, url: page.isDestroyed() ? "" : page.getURL(), title: page.isDestroyed() ? "" : page.getTitle(), holder: tab.lease.holder, step: tab.steps, width: tab.size.width, pointer: tab.pointer, named: tab.named, handed: tab.handed };
}

/** the calls a tab keeps what was said of: far more than one run has cards open at once */
const NAMED = 24;
/** page text as kiso's page shows it: one line of plain characters, never a control or a direction mark, and short */
export const plain = (text: string | undefined, max = 80): string | undefined =>
	((one) => (one === "" ? undefined : [...one].length > max ? `${[...one].slice(0, max - 1).join("")}…` : one))((text ?? "").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim());

/** What main says of a call on the tab: a judge says it anew; as it runs (`then`), a word only fills in what the judge left unknown. */
export function name(tab: Pick<Live, "named" | "told">, said: Named, then = false): void {
	const was = then ? tab.named.find((n) => n.call === said.call) : undefined;
	const name = plain(was?.name ?? said.name);
	const next: Named = { ...said, ...was, ...(name !== undefined ? { name } : {}) };
	tab.named = [...tab.named.filter((n) => n.call !== said.call), next].slice(-NAMED);
	tab.told();
}

/** Main gives the page to the person (a sign-in, a field that is theirs): kiso's page hears it as one hand-over, after the call ends. */
export function handOver(tab: { handed?: number; readonly lease: { readonly holder: string; take(): Promise<void> } }): void {
	setTimeout(() => void (tab.lease.holder === "agent" && ((tab.handed = (tab.handed ?? 0) + 1), tab.lease.take())), 0);
}

/** From now on kiso's page hears of the tab: what it shows, who has it, and each action as it begins. */
export function liven(tab: Live, work: string, emit: (event: TabEvent) => void): void {
	const tell = (): void => emit(eventOf(tab));
	tab.work = work;
	tab.lease.onChange = tab.told = tell;
	tab.point = (at, act, key, name) => ((tab.steps += 1), (tab.pointer = at === null ? null : { ...at, act, ...(key !== undefined ? { key } : {}), ...(name ? { name } : {}) }), tell());
	for (const what of ["did-navigate", "did-navigate-in-page", "page-title-updated"] as const) tab.view.webContents.on(what as "did-navigate", tell);
	tell();
}

/** Where it stands: in the person's window at its tab's place, drawn to fit; else in its own, at its own size. */
export function place(tab: Live, person: BaseWindow, unseen: BaseWindow, size: { readonly width: number; readonly height: number }): void {
	const [to, from] = tab.behind ? [unseen, person] : [person, unseen];
	if (!to.contentView.children.includes(tab.view)) (from.contentView.removeChildView(tab.view), to.contentView.addChildView(tab.view));
	tab.view.setBounds(tab.behind ? { x: 0, y: 0, ...size } : tab.placed);
	const scale = tab.behind ? 1 : Math.max(0.1, Math.min(2, tab.placed.width / tab.size.width));
	if (scale === tab.size.scale || tab.view.webContents.isDestroyed() || !tab.view.webContents.debugger.isAttached()) return;
	tab.size.scale = scale;
	void metrics(tab.view.webContents, tab.size).catch(() => undefined);
}
