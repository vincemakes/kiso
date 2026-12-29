import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Main's side of Kiso Computer (ADR-0071), the program that holds the person's Accessibility and Screen Recording permissions for Kiso.
 * Started through LaunchServices, so that macOS counts it as its own program and not as part of Kiso, with a folder made here: it
 * listens there, and only there is it looked for. A helper that some other program started first holds the one-instance lock; the
 * helper started here then ends, and this says it could not start, within `within`, without looking for the other one. Nothing calls
 * this in a normal run: the model's tool (a later change) will.
 */

export type Answer = Record<string, unknown> & { ok: boolean; error?: string };
export interface HelperLink {
	call(request: Record<string, unknown>): Promise<Answer>;
	close(): void;
	readonly closed: Promise<void>;
}

/** Kiso.app around this main process: `.../Kiso.app/Contents/MacOS/Kiso`. */
export const kisoApp = (exe: string): string => exe.replace(/\/Contents\/MacOS\/[^/]+$/, "");
export const helperApp = (kiso: string): string => join(kiso, "Contents/Helpers/Kiso Computer.app");

export async function startHelper(kiso: string, within = 10_000): Promise<HelperLink | { failed: string }> {
	const app = helperApp(kiso);
	if (!existsSync(app)) return { failed: "Kiso Computer is not in this Kiso" };
	const dir = mkdtempSync(join(tmpdir(), "kiso-computer-"));
	const socket = join(dir, "h.sock");
	const gone = (why: string): { failed: string } => (rmSync(dir, { recursive: true, force: true }), { failed: why });
	const opened = await new Promise<number | null>((done) => {
		const open = spawn("/usr/bin/open", ["-g", "-n", "-a", app, "--args", "--dir", dir], { stdio: "ignore", env: { PATH: "/usr/bin:/bin" } });
		open.once("error", () => done(null));
		open.once("exit", (code) => done(code));
	});
	if (opened !== 0) return gone("Kiso Computer could not start");
	const until = Date.now() + within;
	while (!existsSync(socket)) {
		if (Date.now() > until) return gone("Kiso Computer could not start");
		await new Promise((r) => setTimeout(r, 50));
	}
	const link = await connect(socket, dir);
	if (link === undefined) return gone("Kiso Computer could not start");
	const hello = await link.call({ call: "hello" });
	if (!hello.ok) {
		link.close();
		return gone(`Kiso Computer refused Kiso (${String(hello["why"] ?? hello.error)})`);
	}
	return link;
}

/**
 * The helper's answers, one per line, from text decoded as it arrives (a character may lie across two chunks). Only the new chunk is
 * searched, and a line's pieces are joined once, so that a long line (a picture of some MB) costs its length once, not once per chunk.
 */
export class Lines {
	private parts: string[] = [];
	push(text: string): string[] {
		const out: string[] = [];
		let start = 0;
		for (let nl = text.indexOf("\n"); nl >= 0; nl = text.indexOf("\n", start)) {
			this.parts.push(text.slice(start, nl));
			out.push(this.parts.join(""));
			this.parts = [];
			start = nl + 1;
		}
		if (start < text.length) this.parts.push(text.slice(start));
		return out;
	}
}

/** The connection to a helper already listening at `path`; `dir` is removed when it closes. Exported for the checks. */
export function connect(path: string, dir: string): Promise<HelperLink | undefined> {
	return new Promise((resolve) => {
		const socket: Socket = createConnection(path);
		const waiting = new Map<number, (a: Answer) => void>();
		let next = 0;
		const lines = new Lines();
		let ended = (): void => undefined;
		const closed = new Promise<void>((r) => (ended = r));
		socket.once("error", () => resolve(undefined));
		socket.setEncoding("utf8");
		socket.on("data", (text: string) => {
			for (const line of lines.push(text)) {
				let answer: Answer;
				try {
					answer = JSON.parse(line) as Answer;
				} catch {
					continue;
				}
				// a refusal comes before any request has been answered, and with no id
				const id = typeof answer["id"] === "number" ? answer["id"] : [...waiting.keys()][0];
				if (id === undefined) continue;
				waiting.get(id)?.(answer);
				waiting.delete(id);
			}
		});
		socket.once("close", () => {
			for (const done of waiting.values()) done({ ok: false, error: "HELPER_GONE", result: "uncertain" });
			waiting.clear();
			rmSync(dir, { recursive: true, force: true });
			ended();
		});
		socket.once("connect", () =>
			resolve({
				call: (request) =>
					new Promise((done) => {
						if (socket.destroyed) return done({ ok: false, error: "HELPER_GONE" });
						const id = ++next;
						waiting.set(id, done);
						socket.write(`${JSON.stringify({ ...request, id })}\n`);
					}),
				close: () => socket.destroy(),
				closed,
			}),
		);
	});
}
