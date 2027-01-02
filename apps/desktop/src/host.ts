import { randomBytes } from "node:crypto";
import { createWriteStream, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { app, utilityProcess, type UtilityProcess } from "electron";
import type { BrowserReply, FromTools } from "@vincemakes/kiso-browser/host";
import type { FromComputer } from "./computer-tool.js";
import type { FromHost, ToHost } from "./messages.js";
import { withRelay } from "./relay.js";

/** Beside `kiso web`'s 4317, and not 4318, where people run a second one. Fixed, so that the page keeps what it remembers (its address is its storage's name). */
const PORT = Number(process.env["KISO_DESKTOP_PORT"] || 4377);
const RESTART_MS = 300;
/** this many ends in a minute and the host is not started again by itself */
const MAX_ENDS = 5;
/** the host's own orderly stop takes 7 s at most */
const STOP_MS = 8_000;

/** The environment without the two names the host is told by message: one a person set by hand is not handed on either. */
const withoutHostNames = (env: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> => {
	const { KISO_WEB_TOKEN: _token, KISO_WEB_PORT: _port, ...rest } = env;
	return rest;
};

/** The wanted port, or 0 (any) when another program has it. */
const freePort = (port: number): Promise<number> =>
	new Promise((resolve) => {
		const probe = createServer();
		probe.once("error", () => resolve(0));
		probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(port)));
	});

export interface HostEvents {
	/** The host listens: the first time, or again after it ended. */
	readonly ready: (origin: string) => void;
	/** It did not start, or it keeps ending: the person decides (`start` tries again). */
	readonly failed: (why: string) => void;
	readonly pickFolder: () => Promise<string | null>;
	/** The model's browser tool, in a host started with it: a call, which is answered through `reply`, or news of a conversation. */
	readonly tools: (message: FromTools | FromComputer, reply: (reply: BrowserReply) => void) => void;
	/** The process ended, whatever comes next. */
	readonly ended: () => void;
}

/** The host's process: started, started again when it ends by itself, asked, and stopped in order. */
export class HostProcess {
	readonly #events: HostEvents;
	/** whether the model gets the browser tool, and the computer tool */
	readonly #browser: boolean;
	readonly #computer: boolean;
	/** a new one for each launch, kept over a restart; scripts use it, the page never sees it */
	readonly #token = randomBytes(32).toString("hex");
	readonly #log = join(app.getPath("logs"), "host.log");
	readonly #asked = new Map<number, (value: number | string | undefined) => void>();
	#env: Readonly<Record<string, string | undefined>> = process.env;
	#child: UtilityProcess | undefined;
	#port: number | undefined;
	#ends: number[] = [];
	#nextId = 0;
	#stopping = false;

	constructor(events: HostEvents, browser: boolean, computer = false) {
		this.#events = events;
		this.#browser = browser;
		this.#computer = computer;
	}

	/** A conversation waits for the person to sign in, or no longer does: the host shows it as an approval waiting. */
	waits = (work: string, on: boolean): void => this.#tell({ type: "waits", work, on });
	pid(): number | undefined {
		return this.#child?.pid;
	}

	async start(env: Readonly<Record<string, string | undefined>> = this.#env): Promise<void> {
		this.#env = withRelay(env);
		this.#ends = [];
		this.#port ??= await freePort(PORT);
		this.#fork();
	}

	#fork(): void {
		const child = utilityProcess.fork(fileURLToPath(new URL("./host-process.js", import.meta.url)), [], {
			serviceName: "kiso host",
			stdio: "pipe",
			// an upgrade of the npm package is not an upgrade of the app
			// the packaged app's own Node runs the background tasks' runner (ADR-0070): its Electron cannot run as Node
			// the port and the token go by message ("start"), not in the environment, which every command the host starts would inherit
			env: { ...withoutHostNames(this.#env), ...(app.isPackaged ? { KISO_TASK_NODE: join(process.resourcesPath, "../Helpers/kiso-node"), KISO_TASK_RUNNER: join(process.resourcesPath, "app.asar.unpacked/node_modules/@vincemakes/kiso-tools-node/dist/task-runner.js") } : {}), KISO_NO_UPDATE_CHECK: "1", KISO_DESKTOP_BROWSER: this.#browser ? "1" : "0", KISO_DESKTOP_COMPUTER: this.#computer ? "1" : "0" } as Record<string, string>,
		});
		this.#child = child;
		let why = "";
		let ready = false;
		mkdirSync(app.getPath("logs"), { recursive: true });
		const log = createWriteStream(this.#log, { mode: 0o600 });
		child.stdout?.pipe(log, { end: false });
		child.stderr?.on("data", (text: Buffer) => (log.write(text), (why = `${why}${text}`.slice(-600))));
		child.on("message", (message: FromHost) => {
			if (message.type === "waiting") this.#child === child && this.#tell({ type: "start", port: this.#port ?? 0, token: this.#token });
			else if (message.type === "ready") {
				ready = true;
				this.#port = message.port;
				this.#events.ready(message.origin);
			} else if (message.type === "failed") log.write(`${(why = message.message)}\n`);
			else if (message.type === "answer") this.#asked.get(message.id)?.(message.value);
			else if (message.type === "pick-folder") void this.#events.pickFolder().then((path) => this.#tell({ type: "folder", path }));
			// a host that is gone hears no answer; the next one did not ask
			else this.#events.tools(message, (reply) => (message.type === "browser" || message.type === "computer") && this.#child === child && this.#tell({ type: message.type, id: message.id, reply }));
		});
		child.once("exit", () => {
			log.end();
			this.#child = undefined;
			this.#events.ended();
			for (const answer of this.#asked.values()) answer(undefined);
			if (this.#stopping) return;
			this.#ends = [...this.#ends.filter((at) => Date.now() - at < 60_000), Date.now()];
			// one that never listened would fail the same way again
			if (!ready || this.#ends.length >= MAX_ENDS) return this.#events.failed(why.trim() || "Its background process ended without saying why.");
			setTimeout(() => this.#stopping || this.#fork(), RESTART_MS);
		});
	}

	#tell(message: ToHost): void {
		this.#child?.postMessage(message);
	}

	/** Undefined: there is no host now, or it does not answer. */
	#ask(type: "running" | "code"): Promise<number | string | undefined> {
		if (this.#child === undefined) return Promise.resolve(undefined);
		const id = this.#nextId++;
		return new Promise<number | string | undefined>((resolve) => {
			this.#asked.set(id, resolve);
			setTimeout(resolve, 2_000);
			this.#tell({ type, id });
		}).finally(() => this.#asked.delete(id));
	}

	async running(): Promise<number> {
		return Number((await this.#ask("running")) ?? 0);
	}

	async code(): Promise<string | undefined> {
		const code = await this.#ask("code");
		return code === undefined ? undefined : String(code);
	}

	/** The host stops its runs and closes its logs, so that each conversation can go on later; one that hangs is killed. */
	async stop(): Promise<void> {
		this.#stopping = true;
		const child = this.#child;
		if (child === undefined) return;
		const ended = new Promise<void>((resolve) => child.once("exit", () => resolve()));
		this.#tell({ type: "stop" });
		await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, STOP_MS))]);
		child.kill();
	}
}
