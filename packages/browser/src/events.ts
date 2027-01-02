/**
 * What the pane hears of the browser's tabs, and the shapes it drives them with. Types only. A host's own pane may hear more than
 * this (Kiso's also hears its terminals and its computer tool: apps/desktop/src/browser/calls.ts), and widens the union there.
 */

import type { Named } from "./steps.js";

export type Rect = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };

export type Go = "back" | "forward" | "reload" | "stop";

/** Whose tab it is: the person's, a page the model made shown as an output, or the model's own. */
export type Owner = "person" | "output" | "model";

/** What the page hears of its tab. */
export type TabEvent =
	| { readonly type: "navigated"; readonly tab: string; readonly url: string; readonly title: string; readonly canBack: boolean; readonly canForward: boolean }
	| { readonly type: "loading"; readonly tab: string; readonly loading: boolean }
	| { readonly type: "failed"; readonly tab: string; readonly url: string; readonly reason: string }
	| { readonly type: "closed"; readonly tab: string; readonly reason: string }
	/** a model's page, as the person sees it live: whose it is, who has it, its steps, and where its last action was, in the page's pixels */
	| { readonly type: "model"; readonly tab: string; readonly work: string; readonly url: string; readonly title: string; readonly holder: "agent" | "transferring" | "human"; readonly step: number; readonly width: number; readonly pointer: { readonly x: number; readonly y: number; readonly act: string; readonly key?: string; readonly name?: string } | null; readonly named: readonly Named[]; readonly handed: number; readonly waits?: true };
