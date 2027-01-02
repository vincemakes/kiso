// Size, layout and weight gate (plan section 4). Reads tracked files, so `git add` new files first.
//   per-directory line budgets, 400 lines per file, no new top-level folder, no image, video or HTML mock in the tree
//   (the icon and the web manifest in resources/ excepted, 500 KB for all of it), no build output.
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";

// Budgets raised once, with headroom, on 2026-11-17 (owner ruling, relayed by the leader): src/renderer 7,570 -> 7,700, scripts/proofs 4,080 -> 4,150, src/main 3,940 -> 3,980. A one-time margin, not added for any single PR, so small changes need no budget request each time.
// src/main 4,100, src/renderer 7,900 and scripts/proofs 4,600 from 2026-11-18 (owner headroom 11-18: proofs 4600, renderer 7900, main 4100; one-time, relayed by the leader); they were 3,980, 7,700 and 4,350.
// src/main 4,400, src/renderer 8,300 and scripts/proofs 5,000 from 2026-11-23 (owner headroom 11-23, for the rest of the 0.56 release; relayed by the leader); they were 4,100, 7,900 and 4,600. packages/core is not covered.
// scripts/proofs is 4,350 from 2026-11-18 (owner headroom 4350, 11-18, relayed by the leader); it was 4,270.
// scripts/proofs is 4,270 from 2026-11-18 (owner ruling 2026-11-18: headroom +20, for #492 and #493 landing together); it was 4,250.
// scripts/proofs was 4,250 from 2026-11-17 (owner ruling 2026-11-17: headroom, F15's proof first); it was 4,150. scripts/proofs was 4,080 from 2026-11-17 (owner ruling 2026-11-17: the ADR-0062 coverage proofs, tests 23, 25 and the start_session refusal); it was 4,010. scripts/proofs was 4,010 from 2026-11-16 (owner ruling 2026-11-16: ADR-0062 PR 6, rewind); it was 3,980. src/main is 3,940 from 2026-11-16 (owner ruling 2026-11-16: ADR-0062 PR 6, rewind); it was 3,930. src/renderer is 7,570 from 2026-11-16 (owner ruling 2026-11-16: ADR-0062 PR 6, rewind); it was 7,540. src/main is 3,930 from 2026-11-16 (owner ruling 2026-11-16: ADR-0062 PR 7, ask_user in the web); it was 3,920. src/renderer is 7,540 from 2026-11-16 (owner ruling 2026-11-16: ADR-0062 PR 7, ask_user in the web); it was 7,430. src/renderer is 7,430 from 2026-11-16 (owner ruling 2026-11-16: ADR-0062 PR 5b, S3 and S4); it was 7,400. src/main is 3,920, src/renderer 7,400 and scripts/proofs 3,980 from 2026-11-16 (owner ruling 2026-11-16: ADR-0062 PR 5a, the message rows); they were 3,880, 7,230 and 3,880. src/main is 3,880, src/renderer 7,230 and scripts/proofs 3,880 from 2026-11-16 (owner ruling 2026-11-16: ADR-0062 PR 4, start_session and its cards); they were 3,740, 7,100 and 3,780. src/main is 3,740 and scripts/proofs 3,780 from 2026-11-16 (owner ruling 2026-11-16: ADR-0062 PR 3, the wake budget, the completion wake and the hold); they were 3,680 and 3,700. src/main is 3,680 and scripts/proofs 3,700 from 2026-11-16 (owner ruling 2026-11-16: ADR-0062 PR 2, the inbox and message); they were 3,620 and 3,630. src/main is 3,620 and scripts/proofs 3,630 from 2026-11-16 (owner ruling 2026-11-16: ADR-0062 PR 1, addressing and list_sessions); they were 3,500 and 3,560. src/renderer is 7,100 from 2026-11-14 (owner ruling 2026-11-14: the waiting steer with copy, take-back and Send now, and the wake turn); it was 7,000. scripts/proofs is 3,560 from 2026-11-12 (owner ruling 2026-11-12: the task-name proofs of #449 and the composer's); it was 3,500. src/renderer is 7,000 from 2026-11-11 (owner ruling 2026-11-11: the Work cache, reading position, unsent line and skeleton, with room for small fixes); it was 6,800. src/main is 3,500 and scripts/proofs 3,500 from 2026-11-11 (owner ruling 2026-11-11: main was left over by #433 and #442 landing together; room for the Work cache stack); they were 3,450 and 3,400. scripts/proofs is 3,400 from 2026-11-11 (owner ruling 2026-11-11: #428, #433, #434, #437, #438 and the :(exclude) test); it was 3,300 the same day. src/renderer is 6,800, src/main 3,450 and scripts/proofs was 3,300 from 2026-11-11 (owner ruling 2026-11-11: the Environment page, with room for later small fixes; scripts/proofs 3,200 -> 3,300 the same day, owner ruling 2026-11-11: room for #428, #433 and 0.54's fixes); they were 6,560 (the reconnect indicator's ruling, 2026-11-11; 6,500 before), 3,300 and 3,100. scripts/proofs is 3,100 from 2026-11-10 (owner ruling: "can go to 3100", the UI audit's fixes each carry a proof); it was 3,000 from the sidebar plan's PR C on (owner ruling 2026-11-04: "the web proofs can have some budget"); it was 2,900 before and 2,800 from the sidebar menu plan on (owner ruling 2026-11-02: its proof and the sidebar rebuild's); src/main is 3,100 from the fork plan on (owner ruling 2026-11-02: the fork door, its lineage and its notice); scripts/proofs was 2,600 and src/main 2,800 from the rail and composer plan on (owner ruling 2026-11-02: the rail, composer and git proofs, the task-stop, git and PR doors); scripts/proofs was 2,100 from W1c (owner ruling 2026-11-01, W1c stream, chips and artifact proofs); it was 1,800 from W1b (owner ruling 2026-10-31, W1b stream proofs), 1,600 from S5 (owner ruling 2026-10-26, S5); it was 1,300 from S4 (owner ruling 2026-10-25, S4), 1,000 from S2 (owner ruling 2026-10-23, S2) and 700 before. src/main was 2,500 before; the other budgets are unchanged.
// scripts/proofs is 5,300 from 2026-11-27 (headroom on purpose, relayed by the leader, so the next PRs need not ask: #22's diagnostics first); it was 5,100.
// src/main 4,700, src/renderer 8,600 and scripts/proofs 6,000 from 2026-12-14 (owner, once for the whole first stage of remote sessions); they were 4,400, 8,300 and 5,800.
// src/main 4,800, src/renderer 8,900 and scripts/proofs 6,300 from 2026-12-14 (owner, for the phone layout of remote sessions; relayed by the leader); they were 4,700, 8,600 and 6,000.
// scripts/proofs 6,500 from 2026-12-15 (owner, for #617 and #618 landing with #614; about 90 lines of headroom); it was 6,300.
// scripts/proofs 6,700 from 2026-12-15, the second raise that day (owner, relayed by the leader: #619 and #622 land together past 6,500 though each fits alone); it was 6,500.
// scripts/proofs 7,200 from 2026-12-15, the third raise that day (owner, relayed by the leader: #623's hand-off proofs and #624 land together); it was 6,700.
// src/renderer 9,200 from 2026-12-15 (owner, for the second stage of remote sessions; relayed by the leader); it was 8,900.
// src/renderer 9,200 from 2026-12-15 (owner ruling 2026-12-15, relayed by the leader: the long-session work, finding #57); it was 8,900.
// scripts/proofs 8,000 from 2026-12-15 (owner: whichever of the two remote-and-long-session changes first passes 7,200 sets it; relayed by the leader); it was 7,200.
// scripts/proofs 8,000 from 2026-12-15 (owner ruling 2026-12-15, relayed by the leader; the first to need it is finding #60's equality proof); it was 7,200.
// src/main 5,200 from 2026-12-16 (owner ruling 2026-12-16, relayed by the leader: the host reads only the logs it needs, beside ADR-0067 stage 2); it was 4,800.
// src/renderer 9,450 from 2026-12-16 (owner, for the Workbench: one strip of tabs in place of the panel menu); it was 9,200.
// src/renderer 10,500 and scripts/proofs 9,000 from 2026-12-17 (owner approval 2026-12-17, relayed by the leader: the Workbench's new look and its thumbnail proofs, with room for the desktop look and the settings pages that follow); they were 9,450 and 8,000. src/main stays 5,200.
// src/renderer 10,800 from 2026-12-18 (owner approval 2026-12-18, relayed by the leader: the Memory dialog, the draggable edges and the
// composer's row in the desktop look, with room for the picture card); it was 10,500.
// src/renderer 11,400 from 2026-12-20 (owner approval 2026-12-20, relayed by the leader: "raise it to 11,400"; the desktop page tab's real view, G0, with headroom
// for G1 and H1); it was 10,800.
// src/shared 430 from 2026-12-20 (owner approval 2026-12-20, relayed by the leader: the model setup's request and reply types, PR 1's
// with room for PR 2's); it was 400.
// scripts/proofs 9,100 from 2026-12-20 (owner approval 2026-12-20, relayed by the leader: the model setup's proof, PR 2); it was 9,000.
// src/main 5,300 from 2026-12-21 (owner approval 2026-12-21, relayed by the leader: the model setup PR 2, so a Work opens with no model and its stream stays up); it was 5,200.
// scripts/proofs 9,400 from 2026-12-21 (owner approval 2026-12-21, relayed by the leader: two branches that together come to 9,101, and the proofs that were in no list); it was 9,100.
// src/renderer 11,850, src/shared 450 and scripts/proofs 9,650 from 2026-12-21 (owner approval 2026-12-21, relayed by the leader: the Changes panel and the
// sidebar's pull request card, together); they were 11,400, 430 and 9,400. src/main stays 5,300.
// src/renderer 12,250, scripts/proofs 9,850 and src/main 5,350 from 2026-12-21, the second raise that day (owner approval 2026-12-21, relayed by the leader: the
// Changes panel's file tree and the sidebar's pull request card, together); they were 11,850, 9,650 and 5,300. src/shared stays 450.
// src/main 5,450 from 2026-12-21 (owner approval 2026-12-21, relayed by the leader: the way for the desktop app's browser tool, with room for the sidebar's pull request card); it was 5,350.
// src/renderer 12,600, scripts/proofs 10,200 and src/main 5,500 from 2026-12-21, the third raise that day (owner approval 2026-12-21, relayed by the leader: the
// card of what the desktop app's browser tool saw, with its Open); they were 12,250, 9,850 and 5,450. src/shared stays 450.
// scripts/proofs 10,500 from 2026-12-22 (owner approval 2026-12-22, relayed by the leader: the quiet process and its proofs, with room
// for later work); it was 10,200. src/renderer stays 12,600, src/main 5,500 and src/shared 450.
// src/renderer 13,400 and scripts/proofs 10,900 from 2026-12-22 (owner approval 2026-12-22, relayed by the leader: the phone's page, its three
// pull requests together); they were 12,600 and 10,500. src/main stays 5,500 and src/shared 450.
// src/renderer 14,000, src/main 5,700 and scripts/proofs 11,400 from 2026-12-23 (owner approval 2026-12-23, relayed by the leader: the
// Workbench's gaps before 0.63, the browser's acts and the page comments, together); they were 13,400, 5,500 and 10,900. src/shared stays 450.
// src/renderer 14,800 and scripts/proofs 11,800 from 2026-12-24 (owner-approved 2026-12-24, relayed by the leader: the right side's
// second pass, its "+" menu, Files tree and Background tasks tab, with headroom); they were 14,000 and 11,400. src/main stays 5,700, src/shared 450.
// src/main 6,000 and src/shared 500 from 2026-12-30 (owner approval 2026-12-30, relayed by the leader: Kiso for iPhone's doors, seal and
// sender, ADR-0074); they were 5,700 and 450. src/renderer 15,300 from 2026-12-30 (owner-approved 2026-12-30, relayed by the leader:
// Kiso's window beside an app it uses, its strip and top-row key, with room for the phone app's settings part); it was 14,800.
const BUDGETS = { "src/main": 6000, "src/shared": 500, "src/renderer": 15300, "scripts/gates": 800, "scripts/proofs": 11800 };
const FILE_CAP = 400;
const TOP = new Set([".gitignore", "DEPS.md", "LICENSE", "README.md", "package.json", "resources", "scripts", "src", "tsconfig.build.json", "tsconfig.json", "vite.config.ts"]);
const CODE = /\.(ts|cts|tsx|css|html|mjs)$/;
const MEDIA = /\.(png|jpe?g|gif|webp|mp4|mov|webm|psd|dmg)$/i;

const files = execFileSync("git", ["ls-files"], { encoding: "utf8" }).split("\n").filter((f) => f !== "");
const problems = [];
const used = Object.fromEntries(Object.keys(BUDGETS).map((d) => [d, 0]));
for (const file of files) {
	const top = file.split("/")[0];
	if (!TOP.has(top)) problems.push(`${file}: a new top-level entry "${top}" needs a plan change`);
	if (/(^|\/)(out|dist)\//.test(file)) problems.push(`${file}: build output is never committed`);
	if (MEDIA.test(file) && !file.startsWith("resources/")) problems.push(`${file}: no image, video or package in the tree outside resources/`);
	if (file.endsWith(".html") && file !== "src/renderer/index.html") problems.push(`${file}: no HTML mock in the tree`);
	if (!CODE.test(file)) continue;
	const lines = readFileSync(file, "utf8").split("\n").length - 1;
	if (lines > FILE_CAP) problems.push(`${file}: ${lines} lines, the cap is ${FILE_CAP}`);
	for (const dir of Object.keys(BUDGETS)) if (file.startsWith(`${dir}/`)) used[dir] += lines;
}
const resources = files.filter((f) => f.startsWith("resources/")).reduce((n, f) => n + statSync(f).size, 0);
if (resources > 500 * 1024) problems.push(`resources/: ${resources} bytes, the budget is 500 KB`);
for (const [dir, budget] of Object.entries(BUDGETS)) if (used[dir] > budget) problems.push(`${dir}: ${used[dir]} lines, the budget is ${budget}`);
if (problems.length > 0) {
	console.error(`[size] ${problems.length} problem(s):\n${problems.join("\n")}`);
	process.exit(1);
}
console.log(`[size] OK: ${Object.entries(used).map(([d, n]) => `${d} ${n}/${BUDGETS[d]}`).join(", ")}`);
