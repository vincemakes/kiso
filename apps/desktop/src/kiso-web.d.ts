/** The one door into the web app: its host, started from the environment (apps/web/src/main/env.ts). The package ships no types. */
declare module "@vincemakes/kiso-web/dist/main/env.js" {
	export interface Host {
		readonly origin: string;
		readonly port: number;
		readonly connectCode: () => string;
		readonly running: () => number;
		readonly stopRuns: () => Promise<void>;
		readonly browserWaits: (work: string, on: boolean) => void;
		readonly close: (graceMs?: number) => Promise<void>;
	}
	/** apps/web/src/main/browser-work.ts */
	export interface BrowserWork {
		readonly id: string;
		readonly tier: () => "manual" | "default" | "accept-edits" | "plan" | "full-access";
		readonly address: (path: string) => Promise<string>;
		readonly commands: () => readonly number[];
		readonly heed: (heard: (what: "ended" | "settled" | "over", pid?: number) => void) => void;
		readonly document: (path: string) => { readonly full: string; readonly inside: boolean; readonly copies: string } | { readonly refused: string };
		readonly model?: () => { readonly kind: string; readonly model: string };
	}
	/** What the browser tool uses of the agent's extension and tool types (packages/core, and the runtime's `pictures`). */
	export interface ToolContext {
		readonly signal: { readonly aborted: boolean; addEventListener(type: "abort", heard: () => void): void };
		readonly callId?: string;
	}
	export type ToolResult = { readonly content: string; readonly isError: boolean; readonly errorKind?: "precondition"; readonly pictures?: readonly { readonly bytes: Uint8Array }[] };
	export interface Extension {
		readonly name: string;
		readonly approvals: readonly { readonly decide: (call: { readonly name: string; readonly input: Readonly<Record<string, unknown>> }, ctx: ToolContext) => Promise<{ readonly action: "allow" | "ask" | "abstain" }> }[];
		readonly tools: readonly { readonly name: string; readonly description: string; readonly parameters: object; readonly execute: (input: unknown, ctx: ToolContext) => Promise<ToolResult> }[];
	}
	export function startFromEnv(options: { readonly port?: number; readonly token?: string; readonly pickFolder?: () => Promise<string | null>; readonly browser?: ((work: BrowserWork) => Extension) | undefined }): Promise<Host>;
}
