import type { BrowserReply, FromTools } from "@vincemakes/kiso-browser/host";
import type { FromComputer } from "./computer-tool.js";

/**
 * What the main process and the host say to each other. The page says nothing to either in this way: its preload (preload.cts) only
 * tells it where a file is, main has no handler for it, and it talks to the host over HTTP like any browser. So nothing of the page's can
 * name a model's tab or a command's process: both come from the host alone.
 */

export type ToHost =
	/** where to listen and the bearer token, the answer to "waiting": by message, so that neither is in the host's environment */
	| { readonly type: "start"; readonly port: number; readonly token: string }
	| { readonly type: "stop" }
	/** asks how many runs are going, or for a one-time connect code; the answer carries the same id */
	| { readonly type: "running" | "code"; readonly id: number }
	/** the folder dialog's answer */
	| { readonly type: "folder"; readonly path: string | null }
	| { readonly type: "browser" | "computer"; readonly id: number; readonly reply: BrowserReply }
	| { readonly type: "waits"; readonly work: string; readonly on: boolean }; // a conversation waits for a sign-in, or no longer (live.ts waitsOn)

export type FromHost =
	/** the host listens for messages and waits for "start" */
	| { readonly type: "waiting" }
	| { readonly type: "ready"; readonly origin: string; readonly port: number }
	| { readonly type: "failed"; readonly message: string }
	| { readonly type: "answer"; readonly id: number; readonly value: number | string }
	| { readonly type: "pick-folder" }
	| FromTools
	| FromComputer;
