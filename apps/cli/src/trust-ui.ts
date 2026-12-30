/**
 * The ergonomics batch B4 (pure move) — the human-facing question UI: the E3 project
 * trust gate (ADR-0037), the mcp/skills env merges, the W21 approval
 * panel (askPanel — the bounded block, the verdict mapping lives in
 * chat.ts), the don't-ask-again rule writer, and the uncertain-execution
 * decisions. All bodies moved verbatim from index.ts.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { askDeclineAll, askView, projectTrustRows, projectTrustView, projectUntrustedNote, toolTarget, uncertainView, unansweredAskView, type AskResult, type AskSpec, type PanelVerdict, type PanelView, type SaferAnswer } from "@vincemakes/kiso-tui";
import type { AskUI } from "@vincemakes/kiso-ask-ext";
import { projectArtifacts, recordTrust, trustFor, type ProjectArtifacts } from "@vincemakes/kiso-runtime";
import type { AgentSession, KisoExtension } from "@vincemakes/kiso-runtime";
import { body, bodyLog, currentAgentExtensions, dock, extensionsDir, kisoHome, mergedTempPaths, neverInherited, type LineInput } from "./state.js";
import { guardSavedAllow } from "./protected-writes.js";
import { setTitleState, titleState } from "./window-title.js";
import { mergeDirPrefix } from "./temp-sweep.js";
import { loadUserConfig, resolveProjectTrustPolicy } from "./config.js";
import { getDontAsk } from "./mode.js";

/**
 * W21 — ask the human with the approval panel: the bounded block that
 * replaces the running tool's live window while the approval is pending.
 * The editor owns the keys (the digits/tab/esc/enter routing, the rule
 * input, the tab-amend); the compositor renders the block + the leads;
 * the CLI maps the verdict (the bare-No abort, the No+words tool_result,
 * the allow-amend words riding the next turn — all live in chat.ts,
 * never here).
 *
 * Non-interactive stdin (piped, CI) cannot wait forever: the approval
 * AUTO-DENIES, printed loudly — never silently ignored, never hung
 * (Area 7). A TTY without a dock (rows < 4) falls back to the v2a line
 * question (y/n → allow/deny) — the panel cannot render without the
 * dock's live region.
 *
 * rounds 8/10: the ask is ABORTABLE — registered in `pendingAsk`, the
 * SIGINT handler resolves it with { action: "cancel" } (the panel closes
 * through the editor's panelCancel, the dock-less question through
 * cancelQuestion). The dock-less question callback is NOT left dangling:
 * an input that arrives after the cancellation is re-emitted as a fresh
 * "line" — it becomes the next user turn instead of being swallowed by
 * the dead question.
 */
export let pendingAsk: (() => void) | null = null;
export function askPanel(
	input: LineInput,
	view: PanelView,
	// TUI2-R3v2 ③: the safer-options provider, when the caller has one.
	// Only the approval site passes it; every other panel (the ask, the
	// pick, the trust gate, the uncertain resolutions) omits it, so their
	// lists cannot grow a button they have no answer for.
	opts?: { safer?: () => Promise<SaferAnswer> },
): Promise<PanelVerdict> {
	if (!process.stdin.isTTY) {
		console.log(`[non-interactive — no human to ask: ${view.fallbackQuestion}]`);
		return Promise.resolve({ action: "deny", reason: "no human to ask" });
	}
	// Graphite §8.10: while the person is asked, the title says so; the
	// answer (or the cancel) puts back what it said before
	const before = titleState();
	setTitleState("needs-you");
	return new Promise<PanelVerdict>((settle) => {
		const resolve = (v: PanelVerdict): void => {
			setTitleState(before);
			settle(v);
		};
		let settled = false;
		pendingAsk = () => {
			if (settled) return;
			settled = true;
			pendingAsk = null;
			if (dock.active) input.panelCancel();
			else input.cancelQuestion();
			resolve({ action: "cancel" });
		};
		if (dock.active) {
			input.panelAsk(view, (verdict) => {
				if (settled) return; // a cancelled panel's late commit is dead
				settled = true;
				pendingAsk = null;
				resolve(verdict);
			}, opts);
		} else if (view.ask) {
			// RD1B-F6: a multiple-choice ask has NO dock-less form. The
			// fallback said so — "the question is declined" — and then
			// waited for a line anyway, forever, on input nothing in the
			// environment knows to send: the surface has just announced
			// the interaction is over. An unattended run did not fail
			// there, it stopped, silently (RD-1B c9-r2).
			//
			// So the sentence becomes true. There is no panel, therefore
			// no answer is obtainable, therefore the ask declines NOW and
			// the model gets an honest refusal to act on. Waiting could
			// only ever have produced the same decline, later, and every
			// line typed at it was discarded anyway.
			//
			// The y/n fallback below still serves the views that really
			// do take a yes or no — the uncertainty gate and the trust
			// prompt. Those have a dock-less form.
			settled = true;
			pendingAsk = null;
			bodyLog(view.fallbackQuestion);
			resolve({ action: "deny", reason: "no option panel in this terminal" });
		} else {
			// v2c: a TTY without a dock (rows < 4) — the fallback question
			// in the body; the y/n line answer maps to the verdicts.
			bodyLog(view.fallbackQuestion);
			input.question(view.fallbackQuestion, (answer) => {
				if (settled) {
					// The question was cancelled; this line is a NEW user turn.
					input.emitLine(answer);
					return;
				}
				settled = true;
				pendingAsk = null;
				resolve(parseFallbackAnswer(answer));
			});
		}
	});
}

/**
 * The dock-less fallback line → a verdict. `y…` allows. `n <reason>` / `no
 * <reason>` DENIES WITH THE REASON — the words become the tool result and
 * the run continues with the model seeing them, the same verdict the panel's
 * "No + words" produces (chat.ts, the deny case). A bare `n`/`no`, or any
 * other line, is the bare denial that aborts the run — unchanged. (LH-1 ruling
 * 2026-09-08: the default refusal across arms is refuse-with-a-reason-and-
 * continue, and the surface a piped or 0-row leg drives is this one.)
 */
export function parseFallbackAnswer(answer: string): { action: "allow" | "deny"; reason: string } {
	const line = answer.trim();
	if (line.toLowerCase().startsWith("y")) return { action: "allow", reason: "" };
	const m = /^(?:n|no)\b[\s:,-]*(.*)$/is.exec(line);
	return { action: "deny", reason: (m?.[1] ?? "").trim() };
}

/**
 * KC3.5 — the AskUI bridge: the panel the ask extension asks through.
 *
 * It is deliberately three lines of GLUE. Everything an ask needs was
 * already built for W21 and is reused whole: askPanel owns the
 * abortable ask (the SIGINT/esc path resolves it), the non-interactive
 * refusal (printed loudly, never hung) and the dock-less fallback; the
 * editor owns the keys and the buffer stash; the tui owns the rows and
 * the walk. What is left here is the mapping — the panel's `answers`
 * verdict IS the tool's result, and EVERY other verdict is the decline,
 * which is an honest recorded outcome naming what went unanswered.
 *
 * (A cancel, a non-interactive deny and a dock-less y/n all land in the
 * same place on purpose: none of them is an answer to a multiple-choice
 * question, and inventing one would be the dishonesty the whole round
 * is built to avoid.)
 */
export function askUi(input: LineInput): AskUI {
	return {
		ask: async (spec: AskSpec): Promise<AskResult> => {
			// Launch-weekend plan §2: dontAsk asks nobody anything — a
			// question the model puts is declined, recorded as unanswered,
			// exactly as a non-interactive session declines it.
			if (getDontAsk()) {
				body.notice("[dontAsk] the model's question was declined — nothing asks in dontAsk");
				return askDeclineAll(spec);
			}
			const verdict = await askPanel(input, askView(spec));
			return verdict.action === "answers" ? verdict.result : askDeclineAll(spec);
		},
	};
}

/**
 * W21/R3 — the "2 Yes, don't ask again for <tool>" rule: a GENERATED
 * extension, ALLOW-ONLY by construction (it never emits deny or ask —
 * the mode moat and the safe-defaults moat keep their teeth). The file
 * is HUMAN-EDITABLE and HUMAN-DELETABLE — that IS the revocation path.
 * The loader sorts *.mjs alphabetically, so dont-ask-again.mjs binds
 * BEFORE safe-defaults.mjs: the allow is the chain's first word, the
 * safe-defaults deny moat still wins (deny > allow — the R3 order).
 */
export async function addDontAskAgainRule(rule: string): Promise<void> {
	const dir = extensionsDir();
	const file = join(dir, "dont-ask-again.mjs");
	// §2.5: the LIVE extension, found by name in the array the chain reads.
	// This is the only handle on the rules that is guaranteed to be the one
	// in force, and finding it also tells us whether this is a first rule.
	const at = currentAgentExtensions.findIndex((e) => e.name === "dont-ask-again");
	const live = at >= 0 ? (currentAgentExtensions[at] as KisoExtension & { rules?: Set<string> }) : undefined;
	// Every rule the session already grants, plus this one (RL-F2: the file
	// used to be rewritten with ONLY the newest rule, so a second grant
	// erased the first from disk — invisible in-session, because the
	// in-memory Set kept both, and only discovered at the next start).
	//
	// RL-F5: a file generated BEFORE this change exports RULES and puts
	// nothing on the extension, so `live.rules` is undefined for it and a
	// union starting from nothing would rewrite the file with this grant
	// alone — every rule the human gave under 0.31.x gone, in exactly the
	// way RL-F2 was invisible. The rules come out of the file instead, and
	// the migration costs one grant.
	const existing = live?.rules !== undefined ? [...live.rules] : rulesInFile(file);
	const rules = [...new Set([...existing, rule])].sort();
	const module = [
		"// generated by kiso — the \"2 Yes, don't ask again for <tool>\" rule.",
		"// HUMAN-EDITABLE and HUMAN-DELETABLE — this file IS the revocation path:",
		"// delete a rule from the set (or the whole file) to be asked again.",
		"// ALLOW-ONLY by design (R3): never emits deny or ask — the mode moat",
		"// and the safe-defaults moat keep their teeth.",
		`const RULES = new Set(${JSON.stringify(rules)});`,
		"",
		"export default {",
		'  name: "dont-ask-again",',
		"  // the live handle: kiso mutates THIS set to make a new rule take",
		"  // effect without a reload. It is the same object the decide below",
		"  // closes over, which is the whole point.",
		"  rules: RULES,",
		"  approvals: [",
		"    {",
		"      decide(call) {",
		'        return RULES.has(call.name) ? { action: "allow" } : { action: "abstain" };',
		"      },",
		"    },",
		"  ],",
		"};",
		"",
	].join("\n");
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	writeFileSync(file, module, { encoding: "utf8", mode: 0o600 });
	// The live in-session effect. This used to re-import the plain file URL
	// and mutate the module's exported Set, on the stated assumption that a
	// file the loader imported is ONE namespace. §2.5's loader appends a
	// per-load nonce so `/reload` can pick up edited code, and that
	// assumption died with it: the loader holds `file?load=N` and a plain
	// import is the startup namespace. A rule granted after any reload
	// would mutate a Set nothing reads — the human clicks don't-ask-again
	// and is asked again on the very next identical call.
	//
	// So there is no second import. The rule is added THROUGH the live
	// extension, which is one source of truth by construction.
	if (live?.rules !== undefined) {
		live.rules.add(rule);
		return;
	}
	// Either a FIRST rule (no such extension loaded) or the RL-F5 migration
	// (a legacy extension is loaded but has no live handle). The freshly
	// written file is imported and joins the chain — REPLACING the legacy
	// entry rather than sitting beside it, because two extensions of the
	// same name in the chain is a second source of truth and the whole point
	// of the handle is that there is one. The chain is fixed at a run's
	// start, so a first rule applies from the NEXT run (run.ts re-reads the
	// session config's extensions array, shared by reference).
	//
	// The nonce is the loader's own lesson applied here: a plain file URL is
	// cached forever, so a second grant in one process would import the
	// bytes of the first.
	const mod = (await import(`${pathToFileURL(file).href}?grant=${(grantSerial += 1)}`)) as { default?: unknown };
	if (mod.default === undefined) return;
	// 0.40.0: wrapped as at startup — a first grant must not carry what a
	// saved allow never carries.
	const joined = guardSavedAllow(mod.default as KisoExtension, neverInherited);
	if (at >= 0) currentAgentExtensions[at] = joined;
	else currentAgentExtensions.push(joined);
}

/** RL-F5 — the rules a generated file already holds. The `new Set([...])`
 *  literal is JSON, which is what makes reading it back honest rather than
 *  a parser. An unreadable or hand-edited-past-recognition file yields
 *  nothing, and the new rule stands alone — the file is documented as
 *  human-editable, so kiso must not fail on what a human wrote there. */
function rulesInFile(file: string): string[] {
	try {
		const m = /new Set\((\[[^\]]*\])\)/.exec(readFileSync(file, "utf8"));
		return m === null ? [] : (JSON.parse(m[1]!) as string[]);
	} catch {
		return [];
	}
}

/** RL-F5: distinguishes each grant's import of the generated file. */
let grantSerial = 0;

/**
 * W21 — the §3.5 fix-hint table: per speaker, the ONE-line path to stop
 * being asked. The hint names the FIX, never a bypass ("switch to
 * bypass" would be an approval-hole nudge — the R3 ruling). The
 * extension hint collapses the home prefix to ~ (the hint must stay
 * short enough for the one-row rule line at narrow widths).
 */
export function fixHintFor(speaker: string, tool: string): string | undefined {
	if (speaker === "mode:default") {
		if (tool === "shell") return undefined;
		return "/mode accept-edits auto-approves edits";
	}
	if (speaker === "mode:manual" || speaker === "mode:plan") return "/mode default";
	if (speaker === "mode:accept-edits" || speaker === "mode:full-access") return undefined;
	return `edit ${join(extensionsDir(), `${speaker}.mjs`).replace(homedir(), "~")}`;
}

/**
 * E3 — the project-level trust gate (ADR-0037): capability is trusted by
 * content digest, not by directory. Runs BEFORE any extension loads — the
 * mcp/skills merges must be in the env before the user-level extensions are
 * loaded (the mcp factory reads KISO_MCP_CONFIG at load time, the skills
 * extension scans KISO_SKILLS_DIR at load time).
 *
 * Verdicts: granted → load; refused → never load, never re-ask (refused is
 * sticky — re-evaluate by deleting the trust line or changing a file); no
 * record → only a HUMAN may decide, TTY only — non-TTY refuses with one
 * stderr line. Returns the artifacts on grant, null on anything else.
 */
export async function resolveProjectTrust(input: LineInput): Promise<ProjectArtifacts | null> {
	const artifacts = await projectArtifacts(process.cwd());
	if (artifacts === null) return null; // no .kiso artifacts — nothing to gate
	// #704: what could not all be hashed is not trusted — no question (the
	// answer could not bind to the files), no record, nothing loads
	if (artifacts.unchecked !== undefined) {
		console.error(`[project .kiso] ${artifacts.root} holds ${artifacts.unchecked}, so the project is not trusted and nothing in it loads. Move dependencies such as node_modules to the project's own folder, outside .kiso.`);
		return null;
	}
	// merge round B: projectTrust "never" (user config) — the gate auto-refuses:
	// no ask, no record, nothing loads. There is deliberately no "always".
	if (resolveProjectTrustPolicy(loadUserConfig() ?? {}) === "never") {
		bodyLog(`[project .kiso] projectTrust: never — ${artifacts.root} not loaded`);
		return null;
	}
	const record = trustFor(artifacts.root, artifacts.digest);
	if (record?.decision === "granted") {
		applyProjectMerges(artifacts);
		return artifacts;
	}
	if (record?.decision === "refused") return null; // refused is sticky — no re-ask
	// First discovery — list every artifact (file name + digest short
	// prefix) and ask the human ONCE.
	// The lead's review of #63, B5: dontAsk takes this same path — nothing
	// asks, so the project is not loaded, the note says so, and no refusal
	// is recorded (a later asking session can still decide).
	if (!process.stdin.isTTY || getDontAsk()) {
		console.error(`${getDontAsk() ? "[dontAsk] " : ""}${projectUntrustedNote(artifacts.listing.length, artifacts.root)}`);
		return null;
	}
	// v2c: the shared input (the editor on a TTY) reads the answer.
	// W21: the trust gate is the panel's SIMPLE flavor — the ruleOverride
	// carries the question, the args the artifact listing (the same rows
	// the bodyLog below records, verbatim — the listing still lands in
	// the scrollback; the panel is a bounded block, the record is not).
	// The tasks round (owner, 2026-10-06): on a dock the question lists the
	// files itself, so nothing is printed above it; the record lands after
	// the answer (below). Off a dock the listing is the record, as before.
	if (!dock.active) {
		bodyLog(`[project .kiso] ${artifacts.root}`);
		bodyLog(projectTrustRows(artifacts.listing, "  ").join("\n")); // DC-51: one call, one cell
	}
	const home = homedir();
	const shownRoot = artifacts.root === home ? "~" : artifacts.root.startsWith(`${home}/`) ? `~${artifacts.root.slice(home.length)}` : artifacts.root;
	const verdict = await askPanel(input, projectTrustView(artifacts.root, artifacts.listing, shownRoot));
	// A cancel is a "no" HERE — refused is sticky, the project does not
	// load (re-evaluate by deleting the trust line or changing a file).
	// The non-TTY branch above returned WITHOUT a record so an interactive
	// run can still decide later.
	const granted = verdict.action === "allow";
	recordTrust({ root: artifacts.root, digest: artifacts.digest, decision: granted ? "granted" : "refused" });
	// the record of what was trusted stays in the scrollback: ONE meta row,
	// once the person has answered — `PROJECT  trusted · ~/w/.kiso · <files>`
	if (dock.active) {
		const word = granted ? "trusted" : "not trusted";
		const files = projectTrustRows(artifacts.listing, "").map((r) => r.trim().replace(/\s{2,}/g, " ")).join(", ");
		// a long root outside home keeps its last two parts — the folder's
		// own name — so the row still has room for what was trusted
		const parts = shownRoot.split("/");
		const where = shownRoot.length > 40 && !shownRoot.startsWith("~") && parts.length > 3 ? `\u2026/${parts.slice(-2).join("/")}` : shownRoot;
		body.metaNotice(`[project .kiso] ${word} \u2014 ${artifacts.root}`, [{ label: "PROJECT", sentence: `${word} \u00b7 ${where} \u00b7 ${files}`, ...(granted ? { mark: { text: word, tone: "ok" as const } } : {}) }]);
	}
	if (!granted) return null;
	applyProjectMerges(artifacts);
	return artifacts;
}

/**
 * E3 — merge the project's mcp.json and skills into the env BEFORE the
 * extension load. A server name in BOTH configs is a LOUD error (a silent
 * override would be a supply-chain surprise); a skill name in both merges
 * with project-wins and a stderr note. Exported for tests.
 */
export function applyProjectMerges(artifacts: ProjectArtifacts): void {
	if (artifacts.files.some((f) => f.kind === "mcp")) applyMcpMerge(artifacts.root);
	if (artifacts.files.some((f) => f.kind === "skill")) applySkillsMerge(artifacts.root);
}

/** Read an mcp.json with the mcp extension's tolerance: absent/unreadable →
 *  {}, present-but-broken → throw (the loader convention). */
function readMcpConfig(path: string): { mcpServers?: Record<string, unknown> } {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch {
		return {};
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch (err) {
		throw new Error(`[project .kiso] cannot parse ${path}: ${(err as Error).message}`);
	}
	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error(`[project .kiso] ${path} must be an object with an mcpServers map`);
	}
	return parsed as { mcpServers?: Record<string, unknown> };
}

/** Merge user-level + project-level mcp.json into one temp file and point
 *  KISO_MCP_CONFIG at it — the mcp extension reads it at load time. */
/**
 * RL-F4 — the user mcp.json as it was BEFORE any merge, and RL-F1's exact
 * sibling one function up. `applyMcpMerge` read `KISO_MCP_CONFIG` and then
 * assigned the merged file to it, so a second merge — which is what a
 * reload is — took the first merged file as the user config. That file
 * already holds the project's servers, so the "exists in both" check
 * throws for every one of them and EVERY reload fails in exactly the
 * projects that carry MCP servers.
 *
 * Found by the lead reviewing the commit that fixed RL-F1 in the function
 * below. The lesson is the sibling, not the loop: a defect found in one
 * function is a question to ask of every function beside it, and I fixed
 * one merge without looking at the other.
 */
let originalUserMcpPath: string | undefined;

function applyMcpMerge(root: string): void {
	originalUserMcpPath ??= process.env.KISO_MCP_CONFIG ?? join(kisoHome(), "mcp.json");
	const userPath = originalUserMcpPath;
	const user = readMcpConfig(userPath);
	const project = readMcpConfig(join(root, "mcp.json"));
	const userServers = user.mcpServers ?? {};
	const projectServers = project.mcpServers ?? {};
	if (Object.keys(projectServers).length === 0) return; // nothing to merge
	for (const name of Object.keys(projectServers)) {
		if (name in userServers) {
			throw new Error(`[project .kiso] mcp server "${name}" exists in both the user-level and the project-level mcp.json`);
		}
	}
	const merged = { mcpServers: { ...userServers, ...projectServers } };
	// RL-F4, second half: the path used to be `kiso-mcp-merged-<pid>.json`,
	// the SAME file on every merge in one process — so a reload's cleanup of
	// the paths the previous set owned deleted the file the new set had just
	// been merged into. One directory per merge, and the directory is what is
	// recorded, so the cleanup removes exactly what that merge created.
	const dir = mkdtempSync(mergeDirPrefix("mcp")); // 0.40.7: the owner's pid in the name (temp-sweep.ts)
	const temp = join(dir, "mcp.json");
	writeFileSync(temp, `${JSON.stringify(merged, null, 2)}\n`, "utf8");
	process.env.KISO_MCP_CONFIG = temp;
	mergedTempPaths.push(dir);
}

/** Merge user-level + project-level skills into one temp scan dir (project
 *  skill dirs symlinked first; a name in both → project wins + a stderr
 *  note) and point KISO_SKILLS_DIR at it — the skills extension's existing
 *  scan reads it at load time and per read_skill call. */
/**
 * §2.5 — the user skills directory as it was BEFORE any merge.
 *
 * `applySkillsMerge` ends by pointing `KISO_SKILLS_DIR` at the merged
 * directory it just made. Read twice — which is exactly what a reload
 * does — that is a loop: the second merge takes the FIRST merge as its
 * user directory. A skill deleted from the real user directory would
 * survive forever, and each merge would produce a temp directory the
 * previous one's symlinks depend on, so none of them could ever be
 * removed. This tree has already lost an afternoon to 449,956 stale
 * temp directories.
 */
let originalUserSkillsDir: string | undefined;

function applySkillsMerge(root: string): void {
	originalUserSkillsDir ??= process.env.KISO_SKILLS_DIR ?? join(kisoHome(), "skills");
	const userDir = originalUserSkillsDir;
	const projectDir = join(root, "skills");
	const merged = mkdtempSync(mergeDirPrefix("skills"));
	mergedTempPaths.push(merged);
	for (const dir of readdirSyncSafe(projectDir)) {
		symlinkSync(join(projectDir, dir), join(merged, dir)); // project wins on collision
	}
	for (const dir of readdirSyncSafe(userDir)) {
		const target = join(merged, dir);
		if (existsSync(target)) {
			console.error(`[project .kiso] skill "${dir}" exists in both user and project skills — project wins`);
			continue;
		}
		symlinkSync(join(userDir, dir), target);
	}
	process.env.KISO_SKILLS_DIR = merged;
}

function readdirSyncSafe(dir: string): string[] {
	try {
		return readdirSync(dir);
	} catch {
		return []; // no skills dir on either level = nothing to merge
	}
}

/** Decide every uncertain execution with the human — the panel's simple
 *  flavor: 1 Yes = rerun, 3 No = abandon; a cancel records NOTHING (the
 *  execution stays uncertain and durable — no rerun/abandoned is
 *  fabricated, round 10). The resolution feedback lands in the body —
 *  the body is the single stdout writer, never a stray console.log. */
/** Graphite P1b — what an uncertain execution's panel quotes: a shell
 *  command verbatim (every line of it), any other call's target as its
 *  tool card names it. From the execution record's own input. */
export function uncertainTarget(name: string, input: Readonly<Record<string, unknown>>): string[] {
	if (name === "shell") return String(input.command ?? "").split(/\r\n|\n|\r/);
	return [toolTarget(name, { ...input })];
}

/** Graphite P1b — an interrupted ask_user's questions, as the model wrote
 *  them; empty when the input carries none (the panel then quotes the id). */
export function askedQuestions(input: Readonly<Record<string, unknown>>): string[] {
	const qs = input.questions;
	if (!Array.isArray(qs)) return [];
	return qs.flatMap((q) => (typeof q === "object" && q !== null && typeof (q as { question?: unknown }).question === "string" ? [(q as { question: string }).question] : []));
}

export async function resolveUncertains(
	session: AgentSession,
	input: LineInput,
	isCancelled: () => boolean,
): Promise<void> {
	// The lead's review of #63, B5: under dontAsk nothing asks, so the
	// uncertain executions are left exactly as a cancel leaves them —
	// uncertain and durable, no rerun or abandon fabricated — and the one
	// line says what to do. An unattended session must not sit on a panel.
	if (getDontAsk()) {
		const n = session.uncertainExecutions().length;
		// Graphite P1b: a notice, so a dock draws it as the UNCERTAIN meta row
		// (notice-meta.ts); a pipe prints the same line it always did
		if (n > 0) body.notice(`[dontAsk] ${n} uncertain execution${n === 1 ? "" : "s"} left unresolved — resolve them in an asking mode`);
		return;
	}
	for (const uncertain of session.uncertainExecutions()) {
		// KC3.5 §4: an interrupted ask_user is not a side effect that may
		// have applied — it is a question nobody answered. The COPY says
		// so; the mechanism is untouched (allow → the runtime's own rerun
		// resolution, whose error-fill text this round never edits).
		const view = uncertain.name === "ask_user" ? unansweredAskView(uncertain.executionId, askedQuestions(uncertain.input)) : uncertainView(uncertain.name, uncertain.executionId, uncertainTarget(uncertain.name, uncertain.input));
		const verdict = await askPanel(input, view);
		if (isCancelled() || verdict.action === "cancel") {
			// round 10: a cancellation NEVER records a verdict — the execution
			// stays uncertain and durable; no rerun/abandoned is fabricated.
			return;
		}
		const resolution = verdict.action === "allow" ? "rerun" : "abandoned";
		await session.resolveUncertain(uncertain.executionId, resolution);
		bodyLog(`  ${resolution}`);
	}
}
