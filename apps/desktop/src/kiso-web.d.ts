/** The one door into the web app: its host, started from the environment (apps/web/src/main/env.ts). The package ships no types. */
declare module "@vincemakes/kiso-web/dist/main/env.js" {
	export interface Host {
		readonly origin: string;
		readonly port: number;
		readonly connectCode: () => string;
		readonly running: () => number;
		readonly stopRuns: () => Promise<void>;
		readonly close: (graceMs?: number) => Promise<void>;
	}
	export function startFromEnv(options: { readonly port?: number; readonly pickFolder?: () => Promise<string | null> }): Promise<Host>;
}
