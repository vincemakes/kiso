import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";

/**
 * The environment of the person's login shell. An app opened from Finder or the Dock gets a bare one: no Homebrew on the PATH and no
 * key that a shell profile sets, so the model's commands and the sign-ins would not be those of the terminal. The shell is asked once,
 * for a few seconds at most; whatever it prints around the answer is ignored, and no value is ever logged.
 */

type Env = Readonly<Record<string, string | undefined>>;

const LIMIT_MS = 5_000;
/** the shell's own, or this process's: never taken over */
const OWN = /^(_|PWD|OLDPWD|SHLVL|TERM|(ELECTRON|KISO_DESKTOP|KISO_WEB|__CF)\w*)$/;
const USUAL = ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin"];

/** What `env -0` printed between the two marks, or null when the shell did not get that far. */
function parse(output: string, mark: string): Record<string, string> | null {
	const [, between, after] = output.split(mark);
	if (between === undefined || after === undefined) return null;
	return Object.fromEntries(between.split("\0").flatMap((line) => (line.includes("=") ? [[line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]] : [])));
}

function askShell(shell: string, env: Env, limitMs: number): Promise<Record<string, string> | null> {
	return new Promise((resolve) => {
		const mark = randomBytes(12).toString("hex");
		// in a session of its own: an interactive shell takes no terminal from anyone, and is ended with all it started
		const child = spawn(shell, ["-ilc", `printf %s ${mark}; /usr/bin/env -0; printf %s ${mark}`], { env, stdio: ["ignore", "pipe", "ignore"], detached: true });
		const chunks: Buffer[] = [];
		const done = (found: Record<string, string> | null): void => {
			clearTimeout(timer);
			child.stdout.destroy();
			try {
				process.kill(-child.pid!, "SIGKILL");
			} catch {
				// it has ended
			}
			resolve(found);
		};
		const timer = setTimeout(() => done(null), limitMs);
		child.stdout.on("data", (chunk: Buffer) => {
			chunks.push(chunk);
			// as soon as the answer is whole: a profile that leaves something running keeps the pipe open
			const found = parse(Buffer.concat(chunks).toString("utf8"), mark);
			if (found !== null) done(found);
		});
		child.once("error", () => (clearTimeout(timer), resolve(null)));
		child.stdout.once("end", () => done(null));
	});
}

/** The environment the host gets. Started from a terminal, the app has the right one already. */
export async function hostEnv(env: Env = process.env, limitMs = LIMIT_MS): Promise<Env> {
	if (env["SHLVL"] !== undefined) return env;
	const found = await askShell(env["SHELL"] || "/bin/zsh", env, limitMs);
	if (found !== null) return { ...env, ...Object.fromEntries(Object.entries(found).filter(([name]) => !OWN.test(name))) };
	const path = (env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin").split(":");
	return { ...env, PATH: [...USUAL.filter((dir) => !path.includes(dir)), ...path].join(":") };
}
