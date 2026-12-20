/**
 * What the main process and the host say to each other. The page says nothing to either in this way: its preload (preload.cts) only
 * tells it where a file is, main has no handler for it, and it talks to the host over HTTP like any browser.
 */

export type ToHost =
	| { readonly type: "stop" }
	/** asks how many runs are going, or for a one-time connect code; the answer carries the same id */
	| { readonly type: "running" | "code"; readonly id: number }
	/** the folder dialog's answer */
	| { readonly type: "folder"; readonly path: string | null };

export type FromHost =
	| { readonly type: "ready"; readonly origin: string; readonly port: number }
	| { readonly type: "failed"; readonly message: string }
	| { readonly type: "answer"; readonly id: number; readonly value: number | string }
	| { readonly type: "pick-folder" };
