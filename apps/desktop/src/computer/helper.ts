import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

/**
 * Main's side of Kiso Computer Use (ADR-0071), the program that holds the person's Accessibility and Screen Recording permissions for Kiso.
 * Run from a copy outside Kiso.app, made the same as the one inside before each start, since macOS may count a helper inside an app
 * as that app for Screen Recording. Started through LaunchServices, with a folder made here: it listens there, and only there is it
 * looked for. One that is not this Kiso's version is not used. A helper that some other program started first holds the one-instance lock; the
 * helper started here then ends, and this says it could not start, within `within`, without looking for the other one. Nothing calls
 * this in a normal run: the model's tool (a later change) will.
 */

export type Answer = Record<string, unknown> & { ok: boolean; error?: string };
export interface HelperLink {
	call(request: Record<string, unknown>): Promise<Answer>;
	/** what the helper says unasked (its overlay's bar was pressed, a held window went), with `event` and no id */
	heard?: (event: Record<string, unknown>) => void;
	close(): void;
	readonly closed: Promise<void>;
}

/** Kiso.app around this main process: `.../Kiso.app/Contents/MacOS/Kiso`. */
export const kisoApp = (exe: string): string => exe.replace(/\/Contents\/MacOS\/[^/]+$/, "");
export const helperApp = (kiso: string): string => join(kiso, "Contents/Helpers/Kiso Computer Use.app");
/** Where the copy lives: the person's own folder, which any program of theirs can write; so it is checked before every start. */
export const helperHome = (): string => join(homedir(), "Library/Application Support/Kiso/Kiso Computer Use.app");

/** Every entry of `app` by its path inside: a link by where it points, a file by its mode and SHA-256; undefined when it is not there. */
function entries(app: string): Map<string, string> | undefined {
	if (!existsSync(app)) return undefined;
	const out = new Map<string, string>();
	for (const e of readdirSync(app, { recursive: true, withFileTypes: true })) {
		const full = join(e.parentPath, e.name), s = lstatSync(full);
		out.set(relative(app, full), s.isSymbolicLink() ? `-> ${readlinkSync(full)}` : s.isDirectory() ? `dir ${(s.mode & 0o7777).toString(8)}` : `${(s.mode & 0o7777).toString(8)} ${createHash("sha256").update(readFileSync(full)).digest("hex")}`);
	}
	return out;
}
const same = (a?: Map<string, string>, b?: Map<string, string>): boolean => a !== undefined && b !== undefined && a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);

/** The copy at `home` kept when it is file for file the helper in Kiso.app; else replaced whole: a fresh copy, checked, renamed in. */
export function placeHelper(bundled: string, home: string): "kept" | "replaced" {
	const want = entries(bundled);
	if (same(want, entries(home))) return "kept";
	mkdirSync(dirname(home), { recursive: true, mode: 0o700 });
	const fresh = mkdtempSync(join(dirname(home), ".kiso-computer-"));
	try {
		const app = join(fresh, "Kiso Computer Use.app");
		cpSync(bundled, app, { recursive: true, verbatimSymlinks: true });
		if (!same(want, entries(app))) throw new Error("the copy of Kiso Computer Use is not the one in Kiso.app");
		rmSync(home, { recursive: true, force: true });
		renameSync(app, home);
	} finally {
		rmSync(fresh, { recursive: true, force: true });
	}
	return "replaced";
}

/** Why the helper that answered may not be used: it is not the version of the one this Kiso holds (an older copy keeps the grants). */
export function helperRefusal(hello: Answer, version: string): string | undefined {
	return hello["version"] === version ? undefined : `Kiso Computer Use ${String(hello["version"] ?? "(no version)")} is not this Kiso's (${version})`;
}
const versionOf = (app: string): string => /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]*)<\/string>/.exec(readFileSync(join(app, "Contents/Info.plist"), "utf8"))?.[1] ?? "";

/** A process running `exe` (the copy's own program), as this user, still after `ms` (one ending gets that long): its exact path, never a pattern. */
export async function held(exe: string, ms = 2_000): Promise<boolean> {
	const uid = String(process.getuid?.());
	const runs = (): boolean => (spawnSync("/bin/ps", ["-axww", "-o", "uid=,comm="], { encoding: "utf8" }).stdout ?? "").split("\n").some((l) => /^\s*(\d+) (.+)$/.exec(l)?.slice(1).join(" ") === `${uid} ${exe}`);
	for (const until = Date.now() + ms; runs(); await new Promise((r) => setTimeout(r, 100))) if (Date.now() > until) return true;
	return false;
}

/** `program` and `open` are the checks' to replace, so that no check runs a program in an app of its own or opens one (macOS calls it damaged) */
export async function startHelper(kiso: string, within = 10_000, home = helperHome(), program = join(home, "Contents/MacOS/Kiso Computer Use"), open = (args: string[]) => spawn("/usr/bin/open", args, { stdio: "ignore", env: { PATH: "/usr/bin:/bin" } })): Promise<HelperLink | { failed: string }> {
	const bundled = helperApp(kiso);
	if (!existsSync(bundled)) return { failed: "Kiso Computer Use is not in this Kiso" };
	// another Kiso's helper runs from the copy: replacing the copy under it would take its permissions away, and a second one cannot start
	if (await held(program)) return { failed: "Kiso Computer Use is in use by another Kiso. Quit that Kiso, then try again." };
	const app = home;
	try {
		placeHelper(bundled, home);
	} catch {
		return { failed: "Kiso Computer Use could not be put in place" };
	}
	const dir = mkdtempSync(join(tmpdir(), "kiso-computer-"));
	const socket = join(dir, "h.sock");
	const gone = (why: string): { failed: string } => (rmSync(dir, { recursive: true, force: true }), { failed: why });
	const opened = await new Promise<number | null>((done) => {
		const opening = open(["-g", "-n", "-a", app, "--args", "--dir", dir, "--kiso", kiso]);
		opening.once("error", () => done(null));
		opening.once("exit", (code) => done(code));
	});
	if (opened !== 0) return gone("Kiso Computer Use could not start");
	const until = Date.now() + within;
	while (!existsSync(socket)) {
		if (Date.now() > until) return gone("Kiso Computer Use could not start");
		await new Promise((r) => setTimeout(r, 50));
	}
	const link = await connect(socket, dir);
	if (link === undefined) return gone("Kiso Computer Use could not start");
	const hello = await link.call({ call: "hello" });
	if (!hello.ok) {
		link.close();
		return gone(`Kiso Computer Use refused Kiso (${String(hello["why"] ?? hello.error)})`);
	}
	const refused = helperRefusal(hello, versionOf(bundled));
	if (refused !== undefined) {
		link.close();
		return gone(refused);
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
		let next = 0, answered = false;
		// what the helper said before any call was answered (its refusal at accept): every call is answered it, the hello first
		let refused: Answer | undefined;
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
				if (typeof answer["event"] === "string" && answer["id"] === undefined) {
					link.heard?.(answer);
					continue;
				}
				// a refusal comes before any request has been answered, and with no id; it may come before the hello is asked
				if (answer["id"] === undefined && !answer.ok && !answered) refused ??= answer;
				answered = true;
				const id = typeof answer["id"] === "number" ? answer["id"] : [...waiting.keys()][0];
				if (id === undefined) continue;
				waiting.get(id)?.(answer);
				waiting.delete(id);
			}
		});
		socket.once("close", () => {
			for (const done of waiting.values()) done(refused ?? { ok: false, error: "HELPER_GONE", result: "uncertain" });
			waiting.clear();
			rmSync(dir, { recursive: true, force: true });
			ended();
		});
		const link: HelperLink = {
			call: (request) =>
				new Promise((done) => {
					const send = (): void => {
						if (refused !== undefined) return done(refused);
						if (socket.destroyed) return done({ ok: false, error: "HELPER_GONE" });
						const id = ++next;
						waiting.set(id, done);
						socket.write(`${JSON.stringify({ ...request, id })}\n`);
					};
					// before any answer, what the helper wrote is read first (a turn with a poll in it): a write that meets a socket it has closed
					// ends ours before its refusal is read, and the refusal's reason is lost (the CI run answered HELPER_GONE for pins, 2026-12-31)
					if (answered) send();
					else setImmediate(() => setImmediate(send));
				}),
			close: () => socket.destroy(),
			closed,
		};
		socket.once("connect", () => resolve(link));
	});
}
