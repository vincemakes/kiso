import { createRequire } from "node:module";
import { app } from "electron";

/** The agent in this app: the kiso-web package the host is imported from (host-process.ts), by that package's own manifest. */
const agent = (): string => (createRequire(import.meta.url)("@vincemakes/kiso-web/package.json") as { version: string }).version;

/** About Kiso: the app's own version, and in brackets the agent's, which is another number. */
export function showAbout(): void {
	app.setAboutPanelOptions({ applicationName: "Kiso", applicationVersion: app.getVersion(), version: `agent ${agent()}`, copyright: "MIT License" });
	app.showAboutPanel();
}
