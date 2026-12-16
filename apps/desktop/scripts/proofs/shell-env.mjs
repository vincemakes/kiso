// The login shell's environment (src/shell-env.ts): taken when the app was started from Finder, whatever the shell prints around it, and
// never in the way when the shell hangs, dies or is missing. Plain node; no window.
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hostEnv } from "../../dist/shell-env.js";
import { checker, scratch } from "../../../web/scripts/proofs/lib.mjs";

const { check, verdict } = checker("shell-env");
const dir = scratch("shell");
/** a login shell with this profile: it is called as `shell -ilc <command>` */
const shell = (name, profile) => (writeFileSync(join(dir, name), `#!/bin/sh\n${profile}\n`), chmodSync(join(dir, name), 0o755), join(dir, name));
const finder = { PATH: "/usr/bin:/bin", HOME: dir, KISO_HOME: "/from/finder" };
const timed = async (env, limit) => { const t = Date.now(); const r = await hostEnv(env, limit); return [r, Date.now() - t]; };

const printed = [];
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = (s, ...rest) => (printed.push(String(s)), write(s, ...rest));

const run = 'eval "$2"';
const noisy = shell("noisy", `echo "Welcome = to my shell"; printf 'A=1\\0B=2\\0'; echo oops >&2; export PATH=/opt/mine:$PATH DEMO_API_KEY=not-for-any-log MULTI="one\ntwo=2" KISO_WEB_PORT=1 ELECTRON_RUN_AS_NODE=1; ${run}; echo bye; printf 'PATH=/wrong\\0'`);
const [a, aMs] = await timed({ ...finder, SHELL: noisy });
check(a.PATH === "/opt/mine:/usr/bin:/bin" && a.DEMO_API_KEY === "not-for-any-log" && a.MULTI === "one\ntwo=2", `a shell that prints noise before and after: its PATH, a key and a value of two lines are taken (${aMs} ms)`);
check(a.HOME === dir && a.KISO_HOME === "/from/finder" && a.A === undefined && a.KISO_WEB_PORT === undefined && a.ELECTRON_RUN_AS_NODE === undefined, "what the noise looked like is not taken, nor the names that are the app's own");

const child = join(dir, "left-running");
const hangs = shell("hangs", `(sleep 3; touch ${child}) & sleep 60`);
const [b, bMs] = await timed({ ...finder, SHELL: hangs }, 700);
check(bMs < 1_500 && b.PATH === "/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin" && b.HOME === dir, `a shell that hangs: the start waits for the limit only (${bMs} ms), with the usual folders on the PATH`);
await new Promise((r) => setTimeout(r, 3_200));
check(!existsSync(child), "and the shell is ended with what it had started");

const [c, cMs] = await timed({ ...finder, SHELL: shell("keeps", `${run}; sleep 60`) });
check(cMs < 2_000 && c.PATH === "/usr/bin:/bin", `a shell that answers and then hangs does not hold the start (${cMs} ms)`);
for (const [what, SHELL] of [["that ends with an error", shell("dies", "exit 3")], ["that is not there", join(dir, "nothing")]]) {
	const [d, dMs] = await timed({ ...finder, SHELL });
	check(dMs < 2_000 && d.PATH.startsWith("/opt/homebrew/bin:"), `a shell ${what}: the usual folders (${dMs} ms)`);
}
const terminal = { ...finder, SHLVL: "2", SHELL: hangs };
check((await hostEnv(terminal)) === terminal, "started from a terminal, the app asks no shell");
const [real, realMs] = await timed({ HOME: process.env.HOME, USER: process.env.USER, PATH: "/usr/bin:/bin", SHELL: "/bin/zsh" });
check(real.PATH !== undefined && realMs < 5_000, `this machine's own zsh answers (${realMs} ms)`);
check(!printed.join("").includes("not-for-any-log"), "no value was printed");
verdict();
