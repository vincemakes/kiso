/**
 * Electron main's half: the person's and the model's tabs, their partitions and proxy, and the model's pages. A host opens them with
 * `openBrowser` and drives the tabs from its own pane; the classes are types here, so nothing but `openBrowser` makes them.
 */

import { app, type BaseWindow, type WebContentsView } from "electron";
import type { TabEvent } from "./events.js";
import { setNames, type BrowserNames } from "./names.js";
import { noCertificate } from "./outside.js";
import { ModelPages } from "./pages.js";
import type { BrowserReply, FromTools } from "./steps.js";
import { BrowserTabs, isSite } from "./tabs.js";

export interface MainOptions {
	/** the person's window */
	readonly window: BaseWindow;
	/** the host's own page: site views go above it when in front, under it when not */
	readonly page: WebContentsView;
	readonly names: BrowserNames;
	/** the ports of the host's own servers: refused under every name, in every partition */
	readonly ownPorts: () => ReadonlySet<number>;
	/** the agent host's pid: what it listens on is never a conversation's server */
	readonly hostPid: () => number | undefined;
	/** what the host's pane hears of the tabs */
	readonly emit: (event: TabEvent) => void;
	/** false: tabs for the person only, and no model pages */
	readonly model: boolean;
}

let refusing = false;

/**
 * The tabs, and the model's pages when `model`; and, once, no client certificate to a site's page or where no page is named. Call it
 * before the host loads any page or makes any request through Chromium (a page, `net`, `session.fetch`): until it runs nothing refuses a
 * client certificate, and Electron sends the first one of the person's keychain to a server that asks. Kiso calls it before its page loads.
 */
export function openBrowser(options: MainOptions): { readonly tabs: BrowserTabs; readonly pages: ModelPages | undefined } {
	setNames(options.names);
	let pages: ModelPages | undefined;
	const tabs = new BrowserTabs(options.window, options.page, options.ownPorts, options.emit, (event) => pages?.heard(event));
	if (options.model) pages = new ModelPages(tabs, options.ownPorts, options.hostPid);
	if (!refusing) (app.on("select-client-certificate", noCertificate(isSite)), (refusing = true));
	return { tabs, pages };
}

/** Every message of the tool (steps.ts) goes here, not only the calls: a Stop, a command that ended or Full access left, and a conversation's
 *  end come the same way. A host that passes on only the calls keeps a finished conversation's sign-ins, sites and pages, its ports after
 *  Full access, and a stopped step that may still run. A call's reply goes back to the tool. */
export function hear(pages: ModelPages, message: FromTools, reply: (reply: BrowserReply) => void): void {
	if (message.type === "browser") void pages.answer(message.work, message.call, message.commands, message.full, message.id).then(reply);
	else if (message.type === "cancel") pages.cancel(message.id);
	else if (message.type === "commands") pages.commands(message.work, message.commands, message.full);
	else pages.end(message.work);
}

export { isSite };
export type { BrowserTabs, ModelPages };
export type { Tab } from "./tabs.js";
export { plain, waitsOn } from "./live.js";
export { stakes, type Facts } from "./stakes.js";
/** For a host's own reading of a page (Kiso's: the person's comments on it, annotate.ts): whatever a host shows or sends of a page is
 *  cleaned the same way as what the model reads, in the same time limits, and a field's secret is never read. */
export { cleaner, keptAddress } from "./redact.js";
export { inTime, READ_FIELDS, secretsIn } from "./script.js";
export type { BrowserNames } from "./names.js";
export type { Go, Owner, Rect, TabEvent } from "./events.js";
export type { BrowserCall, BrowserReply, Command, FromTools } from "./steps.js";
