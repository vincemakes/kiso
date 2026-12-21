// The model's partition through Chromium's own requests (browser-app/main.mjs), then nothing of it left: after it ends, after a kill.
// Opens a window: run it on a machine nobody is using.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { below, checker, program, scratch, sleep, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("browser ends");
const { file } = program();
const harness = fileURLToPath(new URL("./browser-app", import.meta.url));

function launch(env = {}) {
	const home = scratch("browser");
	const child = spawn(file, [harness, `--user-data-dir=${join(home, "profile")}`], { env: { ...process.env, KISO_PROOF_DOWNLOADS: scratch("browser-dl"), ...env }, stdio: ["ignore", "pipe", "pipe"] });
	let said = "";
	child.stdout.on("data", (d) => (said += d, process.stdout.write(d)));
	child.stderr.on("data", (d) => (said += d));
	const exited = new Promise((ok) => child.once("exit", (code, signal) => ok({ code, signal })));
	return { child, exited, said: () => said };
}

{
	const run = launch();
	const kids = new Set();
	const watch = setInterval(() => below(run.child.pid).forEach((p) => kids.add(p.pid)), 200);
	const { code } = await run.exited;
	clearInterval(watch);
	if (code !== 0 && !run.said().includes("RESULT browser")) console.log(run.said());
	// an app that is quit half way ends with 0 as well: its own verdict is what counts
	check(code === 0 && run.said().includes("RESULT browser: PASS"), "every refusal in Chromium, to the last");
	await sleep(1_000);
	const left = [...kids].filter((pid) => { try { return process.kill(pid, 0); } catch { return false; } });
	check(kids.size > 2 && left.length === 0, `after it ends, none of its ${kids.size} processes is left (${left.join(", ")})`);
}
{
	const run = launch();
	await waitUntil(() => run.said().includes("a model tab opens"), 30_000);
	const kids = below(run.child.pid).map((p) => p.pid);
	run.child.kill("SIGKILL");
	await run.exited;
	const gone = await waitUntil(() => kids.every((pid) => { try { return !process.kill(pid, 0); } catch { return true; } }), 10_000);
	check(kids.length > 2 && gone, `main killed: its ${kids.length} processes, the tabs' among them, end`);
}
verdict();
