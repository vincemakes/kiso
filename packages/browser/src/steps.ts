/**
 * What the host asks of main for the model's `browser` tool, and what main answers: a part of messages.ts, which says who may send them.
 */

/** How a page is looked at: its width and how far down (when not given, the width it has and where it stands), and whether a picture is
 *  wanted; `from`, for a look, the entry its outline starts at. */
export interface View {
	readonly width?: number;
	readonly scroll?: number;
	readonly from?: string;
	readonly picture: boolean;
}

/** One step of the model's `browser` tool (browser/tool.ts asks, browser/pages.ts answers). */
export type BrowserCall =
	/** may this address be opened, or this page be looked at, or must the person be asked */
	| { readonly op: "judge"; readonly url: string }
	/** `act`: it would use the page (a click, typing, a key), which on a port allowed only to be looked at asks again (using.ts) */
	| { readonly op: "judge"; readonly page: string; readonly act?: true; readonly step?: Step; readonly call?: string }
	/** `file`: the host's preview server serves it; `allowed`: the person said yes to this port */
	| ({ readonly op: "open"; readonly url: string; readonly file: boolean; readonly allowed: boolean } & View)
	| ({ readonly op: "look"; readonly page: string; readonly allowed: boolean } & View)
	| { readonly op: "eval"; readonly page: string; readonly expression: string }
	/** in the page as a person would, on an entry of a snapshot's outline (browser/acts.ts) */
	| { readonly op: "act"; readonly page: string; readonly snapshot: string; readonly act: Act; readonly allowed: boolean; readonly seal?: string; readonly target?: string; readonly text?: string; readonly key?: string; readonly by?: number; readonly call?: string }
	| { readonly op: "close"; readonly page: string }
	/** the conversation's one open page: its id as the text, or "" when it has none or several */
	| { readonly op: "only" };

export type Act = "click" | "type" | "press" | "scroll" | "back";
/** an act as the model named it, for main to judge on an outside page (stakes.ts) */
export interface Step {
	readonly act: Act;
	readonly snapshot?: string;
	readonly target?: string;
	readonly key?: string;
}

/** What main said of a call of the tool (`call`, its id) on a page, for its card and the line of what runs now: the page's site, the
 *  name of what it acts on (unknown: absent), `field` for `type` (whether main read it as a plain field), and `undo` when main judged
 *  that it may not be taken back (stakes.ts). Read off the page: plain text, cut short (live.ts `named`). */
export interface Named {
	readonly call: string;
	readonly site: string;
	readonly name?: string;
	readonly field?: "plain" | "secret";
	readonly undo?: true;
}

/** The words for the model; `ask`, for a `judge`: the person has to be asked. `refused`: nothing was done; `failed`: a page or a script of the model's may have run. */
export interface BrowserReply {
	readonly text: string;
	readonly error?: "refused" | "failed";
	readonly ask?: boolean;
	/** with `ask` on an outside page: what the person's yes is bound to, handed back with the act (stakes.ts) */
	readonly seal?: string;
	readonly picture?: Uint8Array;
	/** with a refusal, the page's own words it names, one to a line: main puts them between an outside page's marks (pages.ts) */
	readonly quoted?: readonly string[];
}

/** A process of a command: `started`, when it is known already, is what the system said of it (owner.ts). */
export interface Command {
	readonly pid: number;
	readonly started?: string;
}

/** `work`: the conversation; `commands`: the processes of the commands it runs now, and what ended ones left running; `full`: it is in Full
 *  access now, where any port of this computer is opened without a question. */
export type FromTools =
	| { readonly type: "browser"; readonly id: number; readonly work: string; readonly call: BrowserCall; readonly commands: readonly Command[]; readonly full: boolean }
	/** a command ended, or the conversation left Full access */
	| { readonly type: "commands"; readonly work: string; readonly commands: readonly Command[]; readonly full: boolean }
	| { readonly type: "work-ended"; readonly work: string }
	/** the tool's call `id` was stopped (browser/lease.ts) */
	| { readonly type: "cancel"; readonly work: string; readonly id: number };
