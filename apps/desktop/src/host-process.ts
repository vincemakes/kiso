import { homedir } from "node:os";
import { basename } from "node:path";
import { startFromEnv } from "@vincemakes/kiso-web/dist/main/env.js";
import { BrowserTools } from "@vincemakes/kiso-browser/host";
import { KISO } from "./browser/names.js";
import { ComputerTools, desktopTools } from "./computer-tool.js";
import type { FromHost, ToHost } from "./messages.js";

/**
 * The utility process that holds the host: the web app's own (apps/web), which serves the page and runs the sessions. A crash here
 * ends this process only: main keeps the window and starts another on the same port and token (host.ts), and the page reconnects.
 * When main dies, Electron ends this process too; background tasks have processes of their own and go on (ADR-0058).
 */

const parent = process.parentPort;
const tell = (message: FromHost): void => parent.postMessage(message);

/** The dialog is the window's: main shows it. A second request while it is open waits for the same answer. */
let asking: Promise<string | null> | undefined;
let answered: (path: string | null) => void = () => undefined;
const pickFolder = (): Promise<string | null> =>
	(asking ??= new Promise<string | null>((resolve) => {
		answered = resolve;
		tell({ type: "pick-folder" });
	}).finally(() => (asking = undefined)));

/** What could not be done, in one plain sentence, and then what the system said. */
function inWords(error: unknown): string {
	const { code, path, message = String(error) } = error as { readonly code?: string; readonly path?: string; readonly message?: string };
	if (code === "EADDRINUSE") return `Another program has taken the address Kiso uses on this computer.\n\n${message}`;
	if (path === undefined) return message;
	const home = process.env["KISO_HOME"] || `${homedir()}/.kiso`;
	const place = path.startsWith(home) ? `its own folder, \u201c${basename(home)}\u201d` : `\u201c${basename(path)}\u201d`;
	const why = { EACCES: "it has no permission", EPERM: "it has no permission", ENOSPC: "the disk is full", EROFS: "the disk cannot be written to", ENOTDIR: "a file is where a folder belongs", EEXIST: "a file is where a folder belongs", ENOENT: "something in it is missing" }[code ?? ""];
	return `Kiso could not use ${place}${why === undefined ? "" : `: ${why}`}.\n\n${message}`;
}

/** Main said whether the model gets the browser tool (KISO_DESKTOP_BROWSER); the commands the model runs need not know. */
const browser = process.env["KISO_DESKTOP_BROWSER"] === "1" ? new BrowserTools(tell, KISO) : undefined;
delete process.env["KISO_DESKTOP_BROWSER"];
/** And the computer tool (KISO_DESKTOP_COMPUTER). */
const computer = process.env["KISO_DESKTOP_COMPUTER"] === "1" ? new ComputerTools(tell) : undefined;
delete process.env["KISO_DESKTOP_COMPUTER"];

/** Main says where to listen and the bearer token by message (host.ts), never in this process's environment. */
const started = new Promise<{ readonly port: number; readonly token: string }>((resolve) => {
	const first = ({ data }: { data: ToHost }): void => {
		if (data.type !== "start") return;
		parent.off("message", first);
		resolve(data);
	};
	parent.on("message", first);
	tell({ type: "waiting" });
});

try {
	const { port, token } = await started;
	const host = await startFromEnv({ port, token, pickFolder, browser: desktopTools(browser?.for, computer) });
	const stop = async (): Promise<void> => {
		// a command that does not end when it is told to holds nobody up
		await Promise.race([host.stopRuns().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 3_000))]);
		await host.close(4_000).catch(() => undefined);
		process.exit(0);
	};
	parent.on("message", ({ data }: { data: ToHost }) => {
		if (data.type === "folder") answered(data.path);
		else if (data.type === "running") tell({ type: "answer", id: data.id, value: host.running() });
		else if (data.type === "code") tell({ type: "answer", id: data.id, value: host.connectCode() });
		else if (data.type === "browser") browser?.answer(data.id, data.reply);
		else if (data.type === "computer") computer?.answer(data.id, data.reply);
		else if (data.type === "waits") host.browserWaits(data.work, data.on);
		else if (data.type === "stop") void stop();
	});
	tell({ type: "ready", origin: host.origin, port: host.port });
} catch (error) {
	tell({ type: "failed", message: inWords(error) });
	// the message is on its way only once the loop has turned
	setTimeout(() => process.exit(1), 100);
}
