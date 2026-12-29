import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app } from "electron";

/** What of the model's `computer` tool needs Electron: an app's icon, and the Settings switch. hold.ts has the rest. */

/** The app's own icon, small, as a data URL; undefined when Spotlight does not know the app. */
export const iconOf = (bundle: string): Promise<string | undefined> =>
	new Promise((done) =>
		execFile("/usr/bin/mdfind", [`kMDItemCFBundleIdentifier == "${bundle}"`], { timeout: 3_000 }, (_e, out) => {
			const path = String(out ?? "").split("\n").find((p) => p.endsWith(".app"));
			if (path === undefined) return done(undefined);
			app.getFileIcon(path, { size: "normal" }).then((i) => done(i.isEmpty() ? undefined : i.toDataURL()), () => done(undefined));
		}),
	);

/** The person's choice in Settings, kept beside Kiso's own data; read once, at the start. KISO_DESKTOP_COMPUTER=1 turns it on too. */
const PREF = (): string => join(app.getPath("userData"), "computer.json");
export function chosen(): boolean {
	try {
		return (JSON.parse(readFileSync(PREF(), "utf8")) as { on?: unknown }).on === true;
	} catch {
		return false;
	}
}
export const choose = (on: boolean): void => writeFileSync(PREF(), `${JSON.stringify({ on })}\n`, { mode: 0o600 });
