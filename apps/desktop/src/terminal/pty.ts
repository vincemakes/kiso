import { execFile } from "node:child_process";
import { basename } from "node:path";
import { spawn, type IPty } from "node-pty";

/**
 * One shell in a pty: the only file that has node-pty. A program that prints without end is paused while its page has more than
 * PAUSE_AT characters not yet drawn, and goes on below RESUME_AT (ADR-0068, 3.4a).
 */
export const PAUSE_AT = 512 * 1024;
export const RESUME_AT = 128 * 1024;
const END_MS = 2_000;

const after = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const run = (cmd: string, args: readonly string[]): Promise<string> => new Promise((resolve) => execFile(cmd, args, { timeout: 2_000 }, (_error, out) => resolve(String(out ?? ""))));
/** what is still on the tty, by process and group; a job is in a group of its own */
async function onTty(tty: string): Promise<{ readonly pid: number; readonly pgid: number }[]> {
	const rows = (await run("/bin/ps", ["-t", tty.replace(/^\/dev\//, ""), "-o", "pid=,pgid="])).trim().split("\n");
	return rows.map((r) => r.trim().split(/\s+/).map(Number)).filter(([pid, pgid]) => pid! > 0 && pgid! > 0).map(([pid, pgid]) => ({ pid: pid!, pgid: pgid! }));
}
const signal = (pid: number, name: NodeJS.Signals): void => {
	try {
		process.kill(pid, name);
	} catch {
		// gone already
	}
};

export class Pty {
	readonly #pty: IPty;
	readonly #shell: string;
	readonly #tty: string;
	#inFlight = 0;
	#paused = false;
	#ended = false;
	readonly #exited: Promise<void>;

	constructor(cwd: string, env: Record<string, string>, send: (data: string) => void, exited: () => void) {
		const shell = env["SHELL"] ?? "/bin/zsh";
		this.#shell = basename(shell);
		this.#pty = spawn(shell, ["-l"], { name: "xterm-256color", cwd, env, cols: 80, rows: 24 });
		this.#tty = (this.#pty as unknown as { ptsName?: string }).ptsName ?? "";
		this.#pty.onData((data) => {
			this.#inFlight += data.length;
			send(data);
			if (!this.#paused && this.#inFlight > PAUSE_AT) (this.#paused = true), this.#pty.pause();
		});
		this.#exited = new Promise((resolve) => this.#pty.onExit(() => ((this.#ended = true), exited(), resolve())));
	}

	get inFlight(): number {
		return this.#inFlight;
	}

	write(data: string): void {
		if (!this.#ended) this.#pty.write(data);
	}

	resize(cols: number, rows: number): void {
		if (!this.#ended) this.#pty.resize(cols, rows);
	}

	/** the page drew `chars` of what it was sent */
	drawn(chars: number): void {
		this.#inFlight = Math.max(0, this.#inFlight - chars);
		if (this.#paused && this.#inFlight < RESUME_AT) (this.#paused = false), this.#pty.resume();
	}

	/** what runs in front, or null when it is the shell itself: an idle shell is not busy */
	get running(): string | null {
		if (this.#ended) return null;
		const name = basename(this.#pty.process ?? "").replace(/^-/, "");
		return name === "" || name === this.#shell ? null : name;
	}

	/**
	 * The end (ADR-0068, 3.3): a hang-up to the shell, which passes it to its jobs, and to every group still on the tty. After 2 s, what is
	 * still on the tty and writes to it is killed. What the person started with nohup writes elsewhere and is theirs; what setsid started
	 * has left the tty. Nothing else is touched.
	 */
	async end(): Promise<void> {
		const tty = this.#tty;
		const before = tty === "" ? [] : await onTty(tty);
		signal(this.#pty.pid, "SIGHUP");
		for (const pgid of new Set(before.map((p) => p.pgid))) signal(-pgid, "SIGHUP");
		const start = Date.now();
		await Promise.race([this.#exited, after(END_MS)]);
		let left = tty === "" ? [] : await onTty(tty);
		if (left.length > 0 && Date.now() - start < END_MS) await after(END_MS - (Date.now() - start)), (left = await onTty(tty));
		const pids = left.map((p) => p.pid);
		if (pids.length > 0) {
			const out = await run("/usr/sbin/lsof", ["-a", "-d", "1", "-Fpn", "-p", pids.join(",")]);
			const theirs = new Set([...out.matchAll(/^p(\d+)\nf1\nn(.*)$/gm)].filter(([, , name]) => name !== tty).map(([, pid]) => Number(pid)));
			for (const pid of pids) if (!theirs.has(pid)) signal(pid, "SIGKILL");
		}
		if (!this.#ended) signal(this.#pty.pid, "SIGKILL");
	}
}
