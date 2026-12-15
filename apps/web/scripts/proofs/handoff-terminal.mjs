// ADR-0067 PR 3: a web host and a terminal take turns on one Work. Each lets it go when it is idle, so the other's turn lands after
// it: one log, no gap. While one of them works the other is refused and nothing of its line is written. No browser.
import { spawn } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checker, clientFor, launch, scratch, waitUntil } from "./lib.mjs";

const { check, verdict } = checker("handoff-terminal");
const say = (text, ms = 0) => ({ events: [...(ms > 0 ? [{ type: "delay", ms }] : []), { type: "text_delta", text }, { type: "stop", reason: "end_turn" }] });
const [data, ws, faux] = [scratch("ht-data"), scratch("ht-ws"), scratch("ht-faux")];
const script = (name, turns) => (writeFileSync(join(faux, name), JSON.stringify(turns)), join(faux, name));
const web = await launch({ data, workspace: ws, env: { KISO_WEB_FAUX: script("web.json", [say("WEB-1"), say("WEB-2"), say("WEB-3", 2500), say("WEB-4")]) } });
const w1 = clientFor(web).session("w1");
const turn = async (text) => (await w1.run(text), waitUntil(async () => !(await w1.state()).running, 8000));
const events = () => {
	const dir = join(data, "projects", readdirSync(join(data, "projects"))[0]);
	return readFileSync(join(dir, "w1.jsonl"), "utf8").split("\n").filter((l) => l !== "").map((l) => JSON.parse(l).event);
};
const nobody = () => waitUntil(async () => (await w1.state()).heldBy === undefined, 5000, 20);
await turn("one");

// a terminal on the same Work: its keys on stdin, its screen on stdout. The scripted model's place in its script is the number of
// turns the session has had, so the terminal's script has the web's turns in it too
const CLI = fileURLToPath(new URL("../../../cli/dist/index.js", import.meta.url));
const BRIDGE = `
import pty, os, sys, select, struct, fcntl, termios
pid, fd = pty.fork()
if pid == 0: os.execvp(sys.argv[1], sys.argv[1:])
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 160, 0, 0))
while True:
    for r in select.select([fd, 0], [], [])[0]:
        try: d = os.read(r, 65536)
        except OSError: d = b""
        if not d: sys.exit(0)
        os.write(1 if r == fd else fd, d)
`;
const env = { PATH: process.env.PATH, HOME: data, TERM: "xterm-256color", COLORTERM: "truecolor", KISO_HOME: data, KISO_FAUX_SCRIPT: script("term.json", [say("-"), say("TERM-2"), say("-"), say("TERM-4", 2500), say("-"), say("TERM-6"), say("TERM-7")]), KISO_NO_UPDATE_CHECK: "1", KISO_AUTO_TITLE: "off", KISO_FOLLOWUP: "off" };
const term = spawn("python3", ["-c", BRIDGE, process.execPath, CLI, "--mode", "bypass", "chat", "w1"], { cwd: ws, env, stdio: ["pipe", "pipe", "inherit"] });
let screen = "";
term.stdout.on("data", (d) => (screen += d));
let from = 0;
const shows = async (text) => {
	const ok = await waitUntil(() => screen.indexOf(text, from) >= 0, 10_000, 20).catch(() => false);
	if (ok) from = screen.indexOf(text, from) + text.length;
	return ok;
};
const type = (text) => term.stdin.write(text);
try {
	check(await shows("WEB-1") && await shows("/mode to switch"), "the terminal opens the Work the web host has idle, with its turn");
	type("two\r");
	check(await shows("TERM-2") && await nobody(), "the terminal's turn lands, and it lets the Work go");
	await turn("three");
	type("f");
	check(await shows("Continued in another kiso process") && await shows("three") && await shows("WEB-2"), "at the first key the terminal shows the web's turn");
	type("our\r");
	await waitUntil(() => events().some((e) => e.content === "four"), 5000, 20);
	const refused = await w1.run("too early").then(() => null, (e) => e);
	check(refused?.code === "locked", `while the terminal works the web host is refused (${refused?.code})`);
	check(await shows("TERM-4") && await nobody(), "and the terminal finishes and lets go");
	await w1.run("five");
	await waitUntil(() => events().some((e) => e.content === "five"), 5000, 20);
	type("six\r");
	check(await shows("This session is running in another kiso process") && await shows("six"), "while the web host works the terminal is refused, and the line is back in the box");
	await waitUntil(async () => !(await w1.state()).running, 8000);
	await nobody();
	type("\r");
	check(await shows("WEB-3") && await shows("Not sent"), "after that Enter shows the web's turn first, and does not send a line written before it");
	type("\r");
	check(await shows("TERM-6") && await nobody(), "the next Enter sends it");
	await turn("seven");
	const log = events();
	check(JSON.stringify(log.filter((e) => e.type === "user_input").map((e) => e.content)) === JSON.stringify(["one", "two", "three", "four", "five", "six", "seven"]), "seven lines in one log, in the order they were taken; the refused one is nowhere");
	check(log.every((e, i) => e.seq === i), "no gap and no repeated seq");
	type("exit\r");
	check(await Promise.race([new Promise((r) => term.once("exit", () => r(true))), new Promise((r) => setTimeout(() => r(false), 8000))]), "the terminal exits");
} finally {
	term.kill();
	web.child.kill("SIGTERM");
}
verdict();
process.exit(process.exitCode ?? 0);
