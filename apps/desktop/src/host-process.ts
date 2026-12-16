import { startFromEnv } from "@vincemakes/kiso-web/dist/main/env.js";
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

try {
	const host = await startFromEnv({ port: Number(process.env["KISO_WEB_PORT"]), pickFolder });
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
		else if (data.type === "stop") void stop();
	});
	tell({ type: "ready", origin: host.origin, port: host.port });
} catch (error) {
	tell({ type: "failed", message: error instanceof Error ? error.message : String(error) });
	// the message is on its way only once the loop has turned
	setTimeout(() => process.exit(1), 100);
}
