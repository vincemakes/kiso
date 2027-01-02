/** What the browser tool takes from its host, and gives it: the agent's work, tool and extension types, as far as the tool uses them. A host
 * passes values of its own; only their shape matters. Kiso's are apps/web's (apps/desktop/src/kiso-web.d.ts). */

/** apps/web/src/main/browser-work.ts */
export interface BrowserWork {
	readonly id: string;
	/** the tier of this moment, read at each call */
	readonly tier: () => "manual" | "default" | "accept-edits" | "plan" | "full-access";
	readonly address: (path: string) => Promise<string>;
	/** this conversation's own processes only: their servers open to its pages without a question */
	readonly commands: () => readonly number[];
	/** must hear "over" at the conversation's end (main is told only then) and "ended", with the pid, when one of its commands ends */
	readonly heed: (heard: (what: "ended" | "settled" | "over", pid?: number) => void) => void;
	readonly document: (path: string) => { readonly full: string; readonly inside: boolean; readonly copies: string } | { readonly refused: string };
	readonly model?: () => { readonly kind: string; readonly model: string };
}
/** What the browser tool uses of the agent's extension and tool types (packages/core, and the runtime's `pictures`). */
export interface ToolContext {
	readonly signal: { readonly aborted: boolean; addEventListener(type: "abort", heard: () => void): void };
	/** required: the person's yes is kept by it, from the approval to the run */
	readonly callId: string;
}
export type ToolResult = { readonly content: string; readonly isError: boolean; readonly errorKind?: "precondition"; readonly pictures?: readonly { readonly bytes: Uint8Array }[] };
export interface Extension {
	readonly name: string;
	readonly approvals: readonly { readonly decide: (call: { readonly name: string; readonly input: Readonly<Record<string, unknown>> }, ctx: ToolContext) => Promise<{ readonly action: "allow" | "ask" | "abstain" }> }[];
	readonly tools: readonly { readonly name: string; readonly description: string; readonly parameters: object; readonly execute: (input: unknown, ctx: ToolContext) => Promise<ToolResult> }[];
}
