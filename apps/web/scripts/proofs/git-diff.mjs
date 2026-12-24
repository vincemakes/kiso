// One changed file's lines (`GET /desk/git?diff=`), against real repositories and with no browser: the numbers and the gap; a file a command
// made; a path the folder does not list as changed is refused, and so is a file no door reads; a path is a name and never a pattern; a folder
// that is a part of its repository sees its own files only; the programs a repository's settings name are not started, and the index is not
// written; a binary file, a very large diff and a repository before its first commit are said as what they are. The commit takes the ticked
// paths as names too: a file whose name another's would match as a pattern stays out.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checker, scratch } from "./lib.mjs";

const { check, verdict } = checker("git-diff");
for (const name of Object.keys(process.env)) if (name.startsWith("GIT_")) delete process.env[name]; // a push hook's own repository
const ws = scratch("gd-ws");
process.env.KISO_HOME = join(ws, "home");
const { commit, gitRead } = await import("../../dist/main/git.js");
const { patchLines } = await import("../../dist/renderer/state/diff.js");
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=p", "-c", "user.email=p@x", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
const put = (path, text) => (mkdirSync(join(ws, path, ".."), { recursive: true }), writeFileSync(join(ws, path), text));
const ask = (cwd, diff, scope = "branch") => gitRead(cwd, new URLSearchParams({ diff, scope })).then((r) => r, (e) => ({ status: e.status, why: e.message }));
const lines = (r) => patchLines(r.text).map((l) => `${l.kind === "gap" ? "" : (l.n ?? "")}${{ add: "+", del: "-", ctx: " ", gap: "~" }[l.kind]}${l.text}`);

const rows = Array.from({ length: 40 }, (_, i) => `const v${i + 1} = ${i + 1};`);
git(ws, "init", "-q", "-b", "main");
put("app/[id]/page.ts", `${rows.join("\n")}\n`);
put("app/i/page.ts", "one\n");
put("still.txt", "still\n");
put("gone.txt", "was here\n");
put("sub/in.txt", "in\n");
put("left.txt", "left\n");
git(ws, "add", "."), git(ws, "commit", "-qm", "base"), git(ws, "checkout", "-qb", "feat/x");
put("app/[id]/page.ts", `${rows.with(1, "const v2 = 'two';").toSpliced(30, 1).join("\n")}\n`);
git(ws, "commit", "-qam", "one");
put("app/i/page.ts", "two\n");
rmSync(join(ws, "left.txt"));
put("came.txt", "one\n");
git(ws, "add", "."), git(ws, "commit", "-qm", "two");
put("came.txt", "one\ntwo\n");
put("made here.ts", "// by a command\nexport {};\n");
rmSync(join(ws, "gone.txt"));
put("pic.bin", Buffer.from([1, 0, 2, 0]));
put("big.txt", "a line of words\n".repeat(20_000));
put("home/key.txt", "secret\n");
put("sub/new.txt", "new\n");

const page = await ask(ws, "app/[id]/page.ts");
const got = lines(page);
check(got.join("|") === ["1 const v1 = 1;", "2-const v2 = 2;", "2+const v2 = 'two';", ...[3, 4, 5].map((n) => `${n} const v${n} = ${n};`), "~22", ...[28, 29, 30].map((n) => `${n} const v${n} = ${n};`), "31-const v31 = 31;", ...[31, 32, 33].map((n) => `${n} const v${n + 1} = ${n + 1};`)].join("|"), `a file with a pattern's signs in its name, alone: its lines numbered in the file they are in, 22 unchanged ones between its two parts (${got.length})`);
check(lines(await ask(ws, "made here.ts")).join("|") === "1+// by a command|2+export {};" && lines(await ask(ws, "gone.txt", "uncommitted")).join() === "1-was here", "a file a command made, and one it removed");
const all = await gitRead(ws, new URLSearchParams());
const full = lines(await gitRead(ws, new URLSearchParams({ diff: "app/[id]/page.ts", scope: "branch", whole: "1" })));
check(full.length === 41 && !full.some((l) => l.includes("~")) && full.filter((l) => /[-+]/.test(l[l.search(/\D/)])).length === 3, `asked for whole, the file comes with its unchanged lines too (${full.length} lines)`);
const names = (files) => files.map((f) => f.path).sort().join();
check(names(all.uncommitted) === "big.txt,came.txt,gone.txt,home/key.txt,made here.ts,pic.bin,sub/new.txt" && names(all.files) === "app/[id]/page.ts,app/i/page.ts,big.txt,came.txt,gone.txt,home/key.txt,left.txt,made here.ts,pic.bin,sub/new.txt", "the two lists: the whole branch, and what is in no commit yet");
const state = (files, path) => files.find((f) => f.path === path)?.state;
const states = ["left.txt", "came.txt", "gone.txt", "made here.ts", "app/i/page.ts"].map((p) => `${p} ${state(all.files, p)}/${state(all.uncommitted, p)}`).join();
check(states === "left.txt deleted/undefined,came.txt new/modified,gone.txt deleted/deleted,made here.ts new/new,app/i/page.ts modified/undefined" && lines(await ask(ws, "left.txt")).join() === "1-left", `each view says what became of a file since its own start: one deleted in a commit, one added there and edited since (${states})`);

const refused = {};
for (const path of ["still.txt", "app", "app/*/page.ts", ".", "", "../x", "/etc/hosts", "no.txt", "a\0b", "--output=x"]) refused[path] = (await ask(ws, path)).status;
check(Object.values(refused).every((s) => s === 404 || s === 400) && (await ask(ws, "app/i/page.ts", "uncommitted")).status === 404 && (await ask(ws, "app/i/page.ts", "HEAD~1")).status === 400, `refused: what is not a changed file of the view asked for (${JSON.stringify(refused)})`);
check((await ask(ws, "home/key.txt")).status === 403, "a changed file under the kiso home is refused, as every door refuses it");
put(".env", "TOKEN=DECOY-ENV\n");
const env = (await gitRead(ws, new URLSearchParams())).uncommitted.find((f) => f.path === ".env");
check(env !== undefined && (await ask(ws, ".env", "uncommitted")).status === 403, "a changed file that may hold keys is listed, and its lines are refused, as Files refuses it");
rmSync(join(ws, ".env"));
check((await ask(ws, "pic.bin")).kind === "binary" && (await ask(ws, "big.txt")).kind === "large", "a binary file and a diff over 256 KB are named so, with no text");

// a folder that is a part of the repository: its own files, named from it
const sub = join(ws, "sub");
const part = await gitRead(sub, new URLSearchParams());
check(names(part.files) === "new.txt" && lines(await ask(sub, "new.txt")).join() === "1+new" && (await ask(sub, "../made here.ts")).status === 404 && (await ask(sub, "sub/new.txt")).status === 404, "a folder inside its repository lists and reads its own files, none beside it");

// what a repository's settings name is not started. The trap itself works: a plain `git diff` springs it
const sprung = join(scratch("gd-trap"), "sprung");
const trap = `${sprung}.sh`;
writeFileSync(trap, `#!/bin/sh\necho "$0" >> "${sprung}"\n`), chmodSync(trap, 0o755);
put(".git/info/attributes", "*.ts diff=spy\n");
for (const [key, value] of [["diff.external", trap], ["diff.spy.textconv", trap], ["diff.spy.command", trap], ["core.fsmonitor", trap], ["color.ui", "always"], ["diff.noprefix", "true"], ["diff.context", "0"]]) git(ws, "config", key, value);
utimesSync(join(ws, "still.txt"), 1, 1); // git would now write its index, to remember this file's new time
const index = () => statSync(join(ws, ".git/index"), { bigint: true });
const before = index();
const again = await ask(ws, "app/[id]/page.ts");
await gitRead(ws, new URLSearchParams());
check(again.text === page.text && !existsSync(sprung) && index().mtimeNs === before.mtimeNs && index().ino === before.ino, "with a diff program, a text converter, a file watcher and colours set, the answer is the same, none was started, and the index was not written");
try { git(ws, "diff", "HEAD~2"); } catch { /* the trap's empty answer */ }
check(existsSync(sprung), "(the trap works: a plain git diff starts it)");

const fresh = scratch("gd-new");
git(fresh, "init", "-q", "-b", "main");
writeFileSync(join(fresh, "a.txt"), "first\n");
git(fresh, "add", "a.txt");
check(lines(await ask(fresh, "a.txt", "uncommitted")).join() === "1+first", "before the first commit, everything is new");

const tick = scratch("gd-tick");
const at = (path, text) => (mkdirSync(join(tick, path, ".."), { recursive: true }), writeFileSync(join(tick, path), text));
git(tick, "init", "-q", "-b", "main"), git(tick, "config", "user.name", "p"), git(tick, "config", "user.email", "p@x");
for (const p of ["app/[id]/page.ts", "app/i/page.ts", "app/[id]/gone.ts", "app/i/gone.ts"]) at(p, "one\n");
git(tick, "add", "."), git(tick, "commit", "-qm", "base");
for (const p of ["app/[id]/page.ts", "app/i/page.ts"]) at(p, "two\n");
for (const p of ["app/[id]/made.ts", "app/i/made.ts"]) at(p, "made\n");
for (const p of ["app/[id]/gone.ts", "app/i/gone.ts"]) rmSync(join(tick, p));
const took = {};
for (const name of ["page", "made", "gone"]) await commit(tick, name, [`app/[id]/${name}.ts`]), (took[name] = git(tick, "show", "--name-only", "--format=", "HEAD").trim().split("\n").join("+"));
const left = git(tick, "status", "--porcelain", "-uall").trimEnd();
check(["page", "made", "gone"].every((n) => took[n] === `app/[id]/${n}.ts`) && left === " D app/i/gone.ts\n M app/i/page.ts\n?? app/i/made.ts", `ticking app/[id]/… commits that file alone, edited, new or deleted; app/i/… stays uncommitted (${JSON.stringify(took)}; left ${JSON.stringify(left)})`);
verdict();
