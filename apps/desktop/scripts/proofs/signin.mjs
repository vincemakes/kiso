// A call of the model's that met a sign-in waits for the person to give the page back, and answers with the page then (ADR-0069
// Amendment 3), with a scripted model behind a provider's wire (signin-app/main.mjs). Opens a window: run it on a machine nobody is using.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { alive, below, checker, program, scratch, sleep } from "./lib.mjs";

const { check, verdict } = checker("sign-in wait end");
const child = spawn(program().file, [fileURLToPath(new URL("./signin-app", import.meta.url)), `--user-data-dir=${join(scratch("signin"), "profile")}`], { stdio: ["ignore", "pipe", "pipe"] });
let said = "";
let told = "";
child.stdout.on("data", (d) => ((told += d), process.stdout.write(d)));
child.stderr.on("data", (d) => (said += d));
const kids = new Set();
const watch = setInterval(() => below(child.pid).forEach((p) => kids.add(p.pid)), 200);
const code = await new Promise((ok) => child.once("exit", ok));
clearInterval(watch);
if (code !== 0 || process.env.KISO_PROOF_TRACE) console.log(said.slice(-3_000));
check(code === 0 && told.includes("RESULT sign-in wait: PASS"), "every step, to the last");
await sleep(1_000);
check(kids.size > 2 && ![...kids].some(alive), `none of its ${kids.size} processes is left (${[...kids].filter(alive).join(", ")})`);
verdict();
