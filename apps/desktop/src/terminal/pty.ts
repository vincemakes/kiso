import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import { spawn, type IPty } from "node-pty";
import { procs, survivors, type Proc } from "./ends.js";

/**
 * One shell in a pty: the only file that has node-pty. A program that prints without end is paused while its page has more than
 * PAUSE_AT characters not yet drawn, and goes on below RESUME_AT (ADR-0068, 3.4a).
 */
export const PAUSE_AT = 512 * 1024;
export const RESUME_AT = 128 * 1024;
const END_MS = 2_000;

const after = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const canRun = (file: string): boolean => {
	try {
		return accessSync(file, constants.X_OK), statSync(file).isFile();
	} catch {
		return false;
	}
};
const run = (cmd: string, args: readonly string[]): Promise<string> => new Promise((resolve) => execFile(cmd, args, { timeout: 2_000 }, (_error, out) => resolve(String(out ?? ""))));
const ps = async (...which: string[]): Promise<Proc[]> => procs(await run("/bin/ps", [...which, "-o", "pid=,pgid=,lstart="]));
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

	/** started at the page's first size, so nothing it prints is sent before the page listens */
	constructor(cwd: string, env: Record<string, string>, cols: number, rows: number, send: (data: string) => void, exited: () => void) {
		const shell = env["SHELL"] ?? "/bin/zsh";
		// node-pty starts a missing shell and has it end at once: say why instead (view.ts shows it in the tab)
		if (!isAbsolute(shell) || !canRun(shell)) throw new Error(`there is no shell at ${shell}`);
		this.#shell = basename(shell);
		this.#pty = spawn(shell, ["-l"], { name: "xterm-256color", cwd, env, cols, rows });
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
	 * The end (ADR-0068, 3.3). A shell that has ended by itself is not signalled at all: its tty may be another terminal's by now.
	 * Otherwise what is on the tty is listed while the shell lives; the shell and every group of that list get a hang-up (the shell passes
	 * it to its jobs); after 2 s, of that list, what is still the same process and still writes to the tty is killed. What the person
	 * started with nohup writes elsewhere and is theirs; what setsid started has left the tty.
	 */
	async end(): Promise<void> {
		if (this.#ended || this.#tty === "") return;
		const before = await ps("-t", this.#tty.replace(/^\/dev\//, ""));
		if (this.#ended) return;
		signal(this.#pty.pid, "SIGHUP");
		for (const pgid of new Set(before.map((p) => p.pgid))) signal(-pgid, "SIGHUP");
		const start = Date.now();
		await Promise.race([this.#exited, after(END_MS)]);
		const same = async (): Promise<number[]> => (before.length === 0 ? [] : survivors(before, await ps("-p", before.map((p) => p.pid).join(","))));
		let left = await same();
		if (left.length > 0 && Date.now() - start < END_MS) await after(END_MS - (Date.now() - start)), (left = await same());
		if (left.length === 0) return;
		const out = await run("/usr/sbin/lsof", ["-a", "-d", "1", "-Fpn", "-p", left.join(",")]);
		const theirs = new Set([...out.matchAll(/^p(\d+)\nf1\nn(.*)$/gm)].filter(([, , name]) => name !== this.#tty).map(([, pid]) => Number(pid)));
		for (const pid of left) if (!theirs.has(pid)) signal(pid, "SIGKILL");
	}
}
