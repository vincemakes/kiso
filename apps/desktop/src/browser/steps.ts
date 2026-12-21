/**
 * What the host asks of main for the model's `browser` tool, and what main answers: a part of messages.ts, which says who may send them.
 */

/** How a page is looked at: its width, how far down, and whether a picture is wanted. */
export interface View {
	readonly width: number;
	readonly scroll: number;
	readonly picture: boolean;
}

/** One step of the model's `browser` tool (browser/tool.ts asks, browser/pages.ts answers). */
export type BrowserCall =
	/** may this address be opened, or must the person be asked */
	| { readonly op: "judge"; readonly url: string }
	/** `file`: the host's preview server serves it; `allowed`: the person said yes to this port */
	| ({ readonly op: "open"; readonly url: string; readonly file: boolean; readonly allowed: boolean } & View)
	| ({ readonly op: "look"; readonly page: string } & View)
	| { readonly op: "close"; readonly page: string };

/** The words for the model; `ask`, for a `judge`: the person has to be asked. `refused`: nothing was done; `failed`: a page may have run. */
export interface BrowserReply {
	readonly text: string;
	readonly error?: "refused" | "failed";
	readonly ask?: boolean;
	readonly picture?: Uint8Array;
}

/** A process of a command: `started`, when it is known already, is what the system said of it (owner.ts). */
export interface Command {
	readonly pid: number;
	readonly started?: string;
}

/** `work`: the conversation; `commands`: the processes of the commands it runs now, and what ended ones left running. */
export type FromTools =
	| { readonly type: "browser"; readonly id: number; readonly work: string; readonly call: BrowserCall; readonly commands: readonly Command[] }
	/** one of them ended */
	| { readonly type: "commands"; readonly work: string; readonly commands: readonly Command[] }
	| { readonly type: "work-ended"; readonly work: string };
