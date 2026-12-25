// The model's outside sites over real tabs, a real proxy and attack pages served as public sites (outside-app/main.mjs), then nothing of it left.
// Opens a window: run it on a machine nobody is using.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { alive, below, checker, program, scratch, sleep } from "./lib.mjs";

const { check, verdict } = checker("outside end");
const child = spawn(program().file, [fileURLToPath(new URL("./outside-app", import.meta.url)), `--user-data-dir=${join(scratch("outside"), "profile")}`], { stdio: ["ignore", "pipe", "pipe"] });
let said = "";
let told = "";
child.stdout.on("data", (d) => (told += d, process.stdout.write(d)));
child.stderr.on("data", (d) => (said += d));
const kids = new Set();
const watch = setInterval(() => below(child.pid).forEach((p) => kids.add(p.pid)), 200);
const code = await new Promise((ok) => child.once("exit", ok));
clearInterval(watch);
if (code !== 0 || process.env.KISO_PROOF_TRACE) console.log(said.slice(-3_000));
// an app that is quit half way ends with 0 as well: its own verdict is what counts
check(code === 0 && told.includes("RESULT outside: PASS"), "every step of the tool's in Chromium, to the last");
await sleep(1_000);
check(kids.size > 2 && ![...kids].some(alive), `none of its ${kids.size} processes is left (${[...kids].filter(alive).join(", ")})`);
verdict();
