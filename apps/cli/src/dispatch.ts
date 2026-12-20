/**
 * The ergonomics batch B4 (pure move) — the ONE dispatcher: slash commands, exit, and
 * turns. The bodies moved verbatim from chat()'s closure; chat provides
 * the context (the chain, the run state, the prompt arming).
 */

import type { SessionRoute } from "./projects.js";
import { STATUS_GLYPHS, contextRows, contextSheetRows, contextUnavailableRows, contextUnavailableSheetRows, displayVerb, escapeTerminal, helpRows, toolTarget, infoSheetRows, kUnit, modePickView, modelPickView, namedPickView, settingsPickView, compactingStatus, liveRow, type CompactingProgress, palette, renderEvent, settledLabel, slashCommandNames, type PickOption, type PickResult } from "@vincemakes/kiso-tui";
import { newSessionId } from "./session-id.js";
import { buildAdapter, isForkNote, lookupModelMetadata, readSessionName, resolveContinuationScope, resolveReasoning, sessionTitle, writeSessionName, type StoreRecord } from "@vincemakes/kiso-runtime/internal";
import { isEnvironmentNote } from "@vincemakes/kiso-runtime";
import { ForkRefusedError, SessionStore, type AgentSession } from "@vincemakes/kiso-runtime";
import type { SessionCardView } from "@vincemakes/kiso-tui";
import { MODE_LABEL, MODE_NOTE, OFFERED_MODES, applyModeSetting, getDontAsk, getMode, modeDisplay, parseMode, setDontAsk, type ModeSetting } from "./mode.js";
import { clipboardWrite, lastAnswer } from "./clipboard.js";
import { protectedBangReason, protectedShellVerdict } from "./protected-shell.js";
import { activeStoreDir, sessionStoreRef, agentBaseUrl, currentProfileName, setCurrentProfileName, currentModelName, agentModel, body, bodyLog, codingToolOptions, protectedFiles, kisoHome, configModels, dock, lastBinding, loadedSkillsCatalog, mergedConfig, readContextLedger, retryOnRow, sessionsDir, setAgentModel, setConfiguredWindow, setCurrentModelName, setModelChoice, setRetryShown, upstreamOf, VERSION, type LineInput , setLastBinding } from "./state.js";
import { adapterOptionsFor } from "./auth/adapter-options.js";
import { profileProviderLabel, providerLabel } from "./provider-label.js";
import { installedVersion, versionStatusLine } from "./stale-version.js";
import { preferences, rememberEffort, setPreference } from "./preferences.js";
import { compactionChoices, compactionWords, parseCompactAt } from "./autocompact.js";
import { settingRow, settingsFacts, settingsRows } from "./settings.js";
import { floorOn, settingsLayers } from "./state.js";
import { currentGround } from "@vincemakes/kiso-tui-cells/render";
import { queuedSwitchLines, tasksFor } from "./state.js";
import { lostReason, taskOutput, taskRow, taskStateLabel, taskOutputSheetRows } from "./task-notice.js";
import type { TaskInfo } from "@vincemakes/kiso-runtime/internal";
import { contextWindowTokens, knownContextWindow, startStatusSpinner, statedContextWindow, windowSourceNote } from "./chat.js";
import { authForProfile, directWriteProfile, profileAvailable, resolveContextWindow, unavailableReason, type ModelProfile } from "./config.js";
import { shellTool } from "@vincemakes/kiso-tools-node";
import { dirname, join } from "node:path";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import type { UserInputVia } from "@vincemakes/kiso-core";
import { resolveSkillLine, skillsRows, skillsSheetRows } from "./skill-invoke.js";
import { setTitleName, setTitleState } from "./window-title.js";

/** Where a skill directory really lives. Project and user skills are
 *  merged into one scan directory by symlink, so the scan root names a
 *  temp directory; the link's target is the answer a person can use. */
function skillSource(dir: string): string {
	const scan = process.env.KISO_SKILLS_DIR ?? join(kisoHome(), "skills");
	try {
		return tildePath(dirname(realpathSync(join(scan, dir))));
	} catch {
		return tildePath(scan); // a broken link has no target to name
	}
}

function tildePath(p: string): string {
	const home = homedir();
	return p === home || p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p;
}

/** The picker's CLI half (owner 2026-09-08): a profile's LEGAL effort levels
 *  and its default, from the registry, shown wherever the profile is listed
 *  — kiso never silently drops a level, and now it shows the ones it takes.
 *  A model the registry does not know shows `unknown` (nothing is guessed);
 *  it must not read `none`, which is a REAL level since the Responses rows. */
/** A context figure for a NOTICE, in the status row's own form.
 *
 *  `displayCtxRatio` returns NaN as its honest "nobody states this model's
 *  window", and the status row renders that as `ctx ?`. The `/compact`
 *  recap multiplied it and interpolated the result, so the same unknown
 *  reached the screen as `ctx NaN% → NaN%`: one value with a contract, and
 *  a second consumer that had not read it. The `%` moves inside, because
 *  the unknown form does not carry one. */
function ctxPercent(ratio: number): string {
	return Number.isFinite(ratio) ? `${Math.round(ratio * 100)}%` : "?";
}

function effortNote(p: ModelProfile): string {
	const reasoning = lookupModelMetadata(p.model, p.baseUrl)?.capabilities.reasoning ?? null;
	const effort = reasoning?.effort ?? null;
	if (effort === null) return "effort: unknown";
	return `effort: ${effort.levels.map((l) => (l === effort.default ? `[${l}]` : l)).join(" · ")}`;
}

/** OR-7 — the pick panel's second axis, as DATA. `effortNote` above stays
 *  the PRINTED list's string (a machine-readable surface whose bytes do
 *  not move); the panel gets the levels structured so its cursor can walk
 *  them, and so the bracket can mean "the cursor is here" rather than
 *  "the registry default".
 *
 *  Where the cursor starts: the session's CURRENT effort when this model
 *  has that level, else the model's default, else nowhere — a row whose
 *  registry default is null (the model page states none) marks nothing,
 *  and enter on it applies the profile alone. Nothing is invented. */
function effortAxis(p: ModelProfile): Pick<PickOption, "levels" | "level" | "disabled" | "levelNote"> {
	const reasoning = lookupModelMetadata(p.model, p.baseUrl)?.capabilities.reasoning ?? null;
	if (reasoning === null) return {};
	const effort = reasoning.effort;
	if (effort === null) return {};
	const levels = effort.levels;
	const carried = lastBinding()?.reasoning?.effort;
	const carriedIdx = carried === undefined || carried === "default" ? -1 : levels.indexOf(carried as (typeof levels)[number]);
	const defaultIdx = effort.default === null ? -1 : levels.indexOf(effort.default);
	const level = carriedIdx >= 0 ? carriedIdx : defaultIdx;
	// the forbidden set is per THINKING mode, and the panel applies its
	// pick as thinking "default" — the same setting `/model <p> <e>`
	// builds — so only pairs forbidden at that mode are dimmed here.
	const disabled = (reasoning.forbidden ?? []).filter((f) => f.thinking === "default").map((f) => levels.indexOf(f.effort as (typeof levels)[number])).filter((i) => i >= 0);
	return {
		levels,
		...(level >= 0 ? { level } : {}),
		...(disabled.length > 0 ? { disabled } : {}),
		// the sentence the coordination note asked for: said only when the
		// cursor could NOT land where the previous selection asked.
		...(carried !== undefined && carried !== "default" && carriedIdx < 0 && defaultIdx >= 0
			? { levelNote: `effort ${carried} \u2192 ${levels[defaultIdx]}: this model's default (it has no ${carried})` }
			: effort.declared === true
				? { levelNote: "levels declared in your profile" }
				: {}),
	};
}

/** What signs a profile in, for the listing: `stored key` when a key in
 *  auth.json pays (a vendor's, or a gateway's `kiso login --endpoint`),
 *  `oauth` for a subscription sign-in, else the env var's name, or `no key`
 *  for an unauthenticated endpoint.
 *
 *  0406-F1: this named the env var whenever a profile had one, so a row
 *  paid by the stored key read `DEEPSEEK_API_KEY (available)` with that
 *  variable unset — and after 0.40.6's endpoint login every gateway row
 *  would have named a variable nobody exports any more. */
/** MP-1 (0.40.7): who a profile's requests are billed to — the endpoint
 *  and the credential that pays there (`@api.deepseek.com · stored key`). */
function payeeOf(p: ModelProfile, name = "?"): string {
	const host = profileProviderLabel(p.kind, p.baseUrl, p.upstream);
	const who = signInNote(p, name).replace(/, expired — renews on use$/, "");
	return host === "" ? who : `${host} · ${who}`;
}

function signInNote(p: ModelProfile, name = "?"): string {
	try {
		const auth = authForProfile(name, p);
		// 0.40.7: an access token past its expiry is not a dead sign-in — the
		// next use renews it — but the row says so rather than nothing
		if (auth.type === "oauth") return auth.expires !== undefined && auth.expires < Date.now() ? "oauth, expired — renews on use" : "oauth";
		if (auth.source === "store") return "stored key";
	} catch {
		// unavailable — the availability mark says so; the env name still names what would sign it in
	}
	return p.apiKeyEnv ?? "no key";
}

/** Graphite P3: why a profile cannot run, for its opened row — the words a
 *  pick of it prints (`unavailableReason`), without the `model <name>:
 *  unavailable —` the row already says and the config aside. */
function unavailableWhy(name: string, p: ModelProfile): string {
	const head = `model ${name}: `;
	const said = unavailableReason(name, p);
	return (said.startsWith(head) ? said.slice(head.length) : said)
		.replace(/^unavailable \u2014 /, "")
		.replace(/ \(configs never store keys, only the env-var name\)$/, "")
		.replaceAll("`", "");
}

/** Everything dispatch touches that chat() owns. */
export interface DispatchCtx {
	readonly session: AgentSession;
	readonly input: LineInput;
	/** the turn chain — every dispatch segment appends onto it (the queue
	 *  replay and the REPL share the chain). */
	readonly chainRef: { current: Promise<void> };
	/** true while a run is in flight — /compact refuses mid-run. */
	readonly isRunning: () => boolean;
	/** the /mode switch repaints the status bar at once. */
	readonly paintIdle: () => void;
	/** ADR-0067: before a command writes to the session. False: another process has it (said), and nothing may be written. True:
	 *  it is held here until `wrote()`. */
	readonly mayWrite: () => Promise<boolean>;
	readonly wrote: () => void;
	/** DF-0311-F1: a successful /model switch repaints the row with NO meter.
	 *  The meter is the last TURN's figure, measured on the binding that is
	 *  gone; a binding that has not run yet paints none — an unmeasured
	 *  cache is not a 0% cache, and it is not the previous model's either. */
	readonly modelSwitched: () => void;
	/** submit a real turn: queue + chain (the turn closure lives in chat).
	 *  0.40.0: `via` marks a skill turn — `line` is then the composed
	 *  content, and the chip shows `via.line`. */
	readonly submitTurn: (line: string, via?: UserInputVia) => void;
	/** the /status context estimate. */
	readonly estimateCtx: () => number;
	/** TUI2-R1 (E): the model's context window, as the session is
	 *  configured — the /context ledger's denominator. */
	readonly contextWindow: () => number;
	/** the /resume+/clear mini-spec: end this chat() with a switch to
	 *  another session — main re-enters chat there; the editor survives. */
	readonly requestSwitch: (id: string) => void;
	/** DC-57: true once this entry has been asked to leave — the guard that keeps a departing session from answering a batch's later lines. */
	readonly leaving: () => boolean;
	/** ADR-0058 (3e): with live tasks, ask before exiting; true = exit. */
	readonly confirmExit: () => Promise<boolean>;
	/** §2.5: end this chat() with a REBUILD of the agent on the SAME
	 *  session — extensions, skills and config are read again. */
	readonly requestReload: () => void;
	/** every durable session id (the /resume validation + listing). */
	readonly sessions: () => readonly string[];
	/** 0.40.0: an id outside this project's folder — refused with where to
	 *  go, or opened where it is with a line (absent: every such id is "no
	 *  such"). */
	readonly route?: (id: string) => SessionRoute | null;
	/** the dock's session picker, when one exists (bare /resume). */
	readonly pickSession?: () => Promise<string | null>;
}

/** The ONE dispatcher — slash commands, exit, and turns. The recovery
 *  replay routes through it too — a queued "/last" must never become a
 *  user turn (v2c: the rl lives in main, so lines arrive earlier and the
 *  queue is the common path). */
/** §2.2 — the `!` command in flight, if one is. A `!` command and a model
 *  run are never both running (the dispatcher is serialized on the chain),
 *  so one slot is the whole state. */
let activeBang: AbortController | null = null;

/** esc while a `!` command runs kills it — the SAME abort the shell tool
 *  gives a model's call, so the whole process group goes, children
 *  included. Exported because the esc key reaches the editor first: chat
 *  offers it here before it reaches a model run, and only one of the two
 *  can be in flight. */
export function abortBangCommand(): boolean {
	if (activeBang === null) return false;
	activeBang.abort();
	return true;
}

/** §2.2 — what a submitted line asks for, if it asks for a shell at all.
 *  Split out from the dispatcher so the rule is testable without a
 *  terminal: `null` means this is not the gesture and the line is a turn.
 *
 *  `!!` is checked before `!` because the longer prefix is the narrower
 *  claim; testing `!` first would swallow both. */
export function parseBang(trimmed: string): { readonly command: string; readonly send: boolean } | null {
	// a multi-line paste that merely begins with `!` is prose, the same
	// rule `/` already follows one branch below.
	if (trimmed.includes("\n") || !trimmed.startsWith("!")) return null;
	const send = !trimmed.startsWith("!!");
	return { command: trimmed.slice(send ? 1 : 2).trim(), send };
}

/** §2.2 — `!cmd` runs a command and SENDS it, `!!cmd` runs one and shows
 *  it. Both go through the shell tool's own runner, so the timeout (30 s),
 *  the output cap (100,000 chars, which names what it dropped), the
 *  whole-tree kill and the STRIPPED environment are the tool's and not a
 *  second set of rules. The `!`/`!!` difference is what the MODEL sees,
 *  never what leaves the machine.
 *
 *  No approval panel, at any tier including plan: the human typed the
 *  command. That is not a policy exemption, it is structural — this
 *  dispatcher only ever sees lines a human submitted, so a model cannot
 *  reach this branch.
 *
 *  One check it does take: kiso never serves its own credential store to a
 *  model, and `!cmd` hands its output to one. `!!cmd` does not — but the
 *  two are one keystroke apart, so a line naming a protected file runs
 *  under neither, and the store stays one `cat` away in the person's own
 *  terminal. */
function runBang(command: string, send: boolean, ctx: DispatchCtx): void {
	ctx.chainRef.current = ctx.chainRef.current.then(async () => {
		const guard = protectedShellVerdict(command, codingToolOptions().workspaceRoot, protectedFiles(), { home: homedir(), kisoHome: kisoHome() });
		if (guard.refused) {
			bodyLog(protectedBangReason(guard));
			ctx.input.prompt();
			return;
		}
		const controller = new AbortController();
		activeBang = controller;
		try {
			const tool = shellTool(codingToolOptions());
			const result = await tool.execute({ command }, { signal: controller.signal });
			// one fenced block, read as a terminal transcript: the command
			// and what it printed. The tool's own overflow note rides inside
			// `content`, so a capped run says so in the same words a model's
			// call would.
			const block = ["```console", `$ ${command}`, result.content, "```"].join("\n");
			if (send) {
				// an ORDINARY user turn: durable, in the log, and the model
				// sees exactly what the human saw.
				ctx.submitTurn(block);
				return; // submitTurn owns the prompt from here
			}
			// G3 (R2d): `!!` is the person's command card, `not sent` — its
			// output escaped like every tool's (the raw block this replaced
			// printed the fence's markers and did not escape the output)
			body.bang(command, result.content, result.isError === true);
		} finally {
			activeBang = null;
		}
		ctx.input.prompt();
	});
}

/** Graphite R3d: a name is cut where a derived title is (`sessionTitle`). */
const NAME_MAX = 60;

/** Graphite §8.7 (R3b): the next /compact was dispatched by kiso, not
 *  typed — its row says why: `auto` (the opt-in threshold), or P1b's
 *  `cold cache` (a resumed session whose cache expired). Typed, it is
 *  `manual`. Read once by the next /compact. */
let nextCompactWhy: string | null = null;
export function markCompactWhy(why: string): void {
	nextCompactWhy = why;
}
export function markAutoCompact(): void {
	markCompactWhy("auto");
}

export function dispatch(line: string, ctx: DispatchCtx): void {
	// DC-57 (the owner's ruling, 2026-09-21): a session that is LEAVING — a
	// switch or a reload has been requested from an earlier segment of the
	// chain — does not answer new lines. They are queued for the session the
	// person asked for and replayed by its `chat()` entry. The guard lives
	// HERE, not only at the input edge: a batch that arrived before the
	// switch was requested still runs its segments after it (the chain is
	// FIFO), which is exactly how a pasted prompt used to land in the
	// departing session.
	if (ctx.leaving()) {
		queuedSwitchLines.push(line);
		return;
	}
	const trimmed = line.trim();
	// §2.2 — the `!` gesture is the COMPOSER's alone. A piped session, `-p`
	// and `--task-file` keep `!` as ordinary text: those lines are content,
	// and a headless run that shelled out because a prompt began with `!`
	// would be executing its input.
	if (dock.active && !trimmed.includes("\n")) {
		if (trimmed.startsWith("\\!")) {
			// the ONE escape: `\!` sends the literal text starting with `!`.
			ctx.submitTurn(line.replace("\\!", "!"));
			return;
		}
		const bang = parseBang(trimmed);
		if (bang !== null) {
			const { command, send } = bang;
			if (command === "") {
				ctx.chainRef.current = ctx.chainRef.current.then(async () => {
					bodyLog("!<command> runs it and sends the result · !!<command> runs it and shows it here · \\! sends a literal !");
					ctx.input.prompt();
				});
				return;
			}
			runBang(command, send, ctx);
			return;
		}
	}
	if (trimmed === "/help") {
		// KC3.5 slice ⓪ (the extraction): the ROWS moved to the terminal
		// layer's strings module (helpRows — the KC3 §1 pattern: what the
		// human reads is presentation). The FLOW is what stays here, and
		// it is unchanged: print on the chain, then re-prompt. The rows
		// are byte-identical to the eight bodyLog calls they replace —
		// the last one still carries its own \n, so `exit` and `keys`
		// land as two rows from one call (bodyLog splits on \n).
		ctx.chainRef.current = ctx.chainRef.current.then(async () => {
			// TUI2-R1.5 9 (VD-10): /help is sentences for a human — the keys
			// row in particular is one long line that hard-folded mid-word.
			// DC-51: ONE call, because one call is ONE CELL. D1 puts a blank
			// between any two elements, so a row-per-call group comes out
			// double-spaced — which is what the owner photographed on the
			// ctrl+o expansion.
			//
			// The sheets round (owner, 2026-10-06): on a dock /help opens the
			// command list — the band a typed `/` opens, every command and
			// installed skill with its description, filtered as you type —
			// so the list you read is the list you pick from (§8.16). Its
			// keys and gestures are the keys sheet's (`?`). Off a dock (a
			// pipe, -p) the table below is what it always printed.
			if (dock.active && ctx.input.openCommands !== undefined) {
				ctx.input.openCommands();
				ctx.input.prompt();
				return;
			}
			bodyLog(helpRows().join("\n"), "words");
			ctx.input.prompt();
		});
		return;
	}
	if (trimmed === "/think") {
		// v2b/v2d: print the last COMPLETE thinking block — the body holds
		// it (the ThinkingCell's fold closes at the block's end).
		ctx.chainRef.current = ctx.chainRef.current.then(async () => {
			const t = body.lastThinking();
			if (t === null) {
				body.notice("[no thinking yet]");
			} else {
				// the last sweep (owner, 2026-10-06): on the terminal a THINKING
				// row and the block in thinking's own look; a pipe prints the text
				const lines = t.trim().split("\n").length;
				body.recall(escapeTerminal(t), "THINKING", `the last block \u00b7 ${lines} line${lines === 1 ? "" : "s"}`, [{ text: t, style: "thinking" }]);
			}
			ctx.input.prompt();
		});
		return;
	}
	if (trimmed === "/last") {
		// B area/v2d: print the FULL input/output of the most recent tool
		// call — the body holds it (the ToolCell's final state). Runs on
		// the chain: after any in-flight turn completes.
		ctx.chainRef.current = ctx.chainRef.current.then(async () => {
			const tool = body.lastTool();
			if (tool === null) {
				body.notice("[no tool call yet]");
			} else {
				// TUI2-R2pre ④: the SECTION HEADERS say the act ("--- read
				// input ---") on the interactive SCREEN; the two payloads
				// between them are the RAW input JSON and the RAW result
				// content and are byte-identical either way.
				//
				// The dock check is the round's one conditional, and it is
				// deliberate: /last is a single code path serving two
				// surfaces, and the ruling covers the screen while the pipe
				// is a machine-readable log whose bytes other things (the
				// e2e gates, anyone's script) already depend on. Without the
				// dock, this is that log — so it keeps the call's own name.
				//
				// The last sweep (owner, 2026-10-06): the screen's form is no
				// longer the rules with a display verb — it is a LAST CALL row
				// (the card's verb and target, how much came back) and the two
				// payloads under dim titles, one cell. The pipe keeps the log.
				const input = escapeTerminal(JSON.stringify(tool.input, null, 2));
				const output = escapeTerminal(tool.result.content);
				const pipe = [`--- ${tool.name} input ---`, input, `--- ${tool.name} output${tool.result.isError ? " (error)" : ""} ---`, output].join("\n");
				const n = tool.result.content.replace(/\n+$/, "").split("\n").length;
				const head = `${displayVerb(tool.name).toUpperCase()} ${toolTarget(tool.name, tool.input)}`.trim();
				const said = tool.result.content === "" ? "no output" : `${n} line${n === 1 ? "" : "s"}${tool.result.isError ? " \u00b7 failed" : ""}`;
				body.recall(pipe, "LAST CALL", `${head} \u00b7 ${said}`, [
					{ title: "input", text: input, style: "output" },
					{ title: tool.result.isError ? "output (error)" : "output", text: output, style: "output" },
				]);
			}
			ctx.input.prompt();
		});
		return;
	}
	if (trimmed === "\x12expand") {
		// DC-50 / R14 — ONE SWITCH, AND THE SESSION IS PRINTED AGAIN.
		//
		// What stood here: the key picked a TARGET at press time. A live
		// tool cell toggled in place; a committed one could not, because
		// ADR-0046 §3 forbade rewriting history — so its body was
		// APPENDED as new content, chained behind any in-flight turn,
		// with a ring choosing which card was next, `#opened` keeping the
		// ring from repeating, `#lastAppend` stopping a held key printing
		// the same rows three times (DC-35), and a two-branch "nothing to
		// expand" message for the two ways it could decline.
		//
		// Amendment 1 removes the premise the whole apparatus served: the
		// terminal's scrollback is ours to erase, so a committed card can
		// be re-rendered where it stands. The key flips one boolean and
		// the session is reprinted; every settled card obeys it, running
		// cards keep their own window (E2/DC-43).
		//
		// It no longer chains. There is no content to land after an
		// in-flight turn — nothing is appended — so the repaint is
		// immediate, exactly as the live-cell toggle always was.
		body.toggleExpanded();
		ctx.input.prompt();
		return;
	}
	if (trimmed === "\x07editor") {
		// §2.4 — ctrl+g hands the composer to the human's own editor.
		//
		// The split: the EDITOR owns the terminal handover (raw mode, the
		// mouse, bracketed paste — see `externalEdit`), and this owns the
		// spawn, because the tui package is pure terminal and spawning is
		// not. Neither reaches into the other.
		//
		// $VISUAL before $EDITOR — VISUAL is the variable for a full-screen
		// editor and EDITOR is the fallback — and NO guess beyond them. In
		// an environment that sets neither, dropping someone into an editor
		// they did not choose is the product deciding for them.
		//
		// It never SUBMITS. What comes back is text in the composer and
		// enter is still the human's: one key that both opens an editor and
		// sends is a gesture with no way back.
		const bin = process.env.VISUAL ?? process.env.EDITOR ?? "";
		if (bin.trim() === "") {
			ctx.chainRef.current = ctx.chainRef.current.then(async () => {
				bodyLog("no editor configured — set $VISUAL or $EDITOR to open one with ctrl+g");
				ctx.input.prompt();
			});
			return;
		}
		// The process spawn lives in its own module, reached HERE and not
		// imported at the top. The PTY manifest gate classifies a test by
		// the RESOURCE closure of what it imports, so a static process
		// import in the dispatcher moves every test that imports the
		// dispatcher into the single-file-serial pool — it took `!cmd`'s
		// millisecond-long parser test with it. Loading the module at the
		// key makes the closure honest: importing the dispatcher cannot
		// start a process.
		//
		// (The gate scans SOURCE, comments included, so naming the node
		// module here in prose would reclassify this file just as surely as
		// importing it. Deliberately over-wide — see the gate's own note.)
		//
		// Joining the chain is a FIX, not the price of that. Handing the
		// terminal to a full-screen editor while a turn is streaming rows
		// into that same terminal gives the child a screen kiso is still
		// painting over. An idle chain resolves on the next microtask, so
		// the press that is not mid-turn is unchanged.
		ctx.chainRef.current = ctx.chainRef.current.then(async () => {
			const { runExternalEditor } = await import("./external-editor.js");
			const root = join(kisoHome(), "tmp");
			ctx.input.externalEdit?.((text) => runExternalEditor(bin, root, text, (msg) => body.notice(msg)));
			// the external program drew over the screen; the model is the only
			// authority on what should be there (R14).
			body.reprint();
			ctx.input.prompt();
		});
		return;
	}
	if (trimmed === "\x02background") {
		// ADR-0058 (3e) — ctrl+b: the running foreground command(s) to the
		// background, through the session's TaskManager (§6), at once — a
		// steer waits for a command to be 2 s old (D1), the key never does.
		// Off the chain on purpose: it is pressed DURING a run.
		const moved = tasksFor(ctx.session.id)?.detachAll("person") ?? [];
		if (moved.length === 0) body.notice("nothing to move to the background");
		return;
	}
	if (trimmed === "\x14think") {
		// §2.3 / 0.40.6 — ctrl+t hides thinking (one italic line per block,
		// the open one included) and shows it again. DC-50's mechanism: one
		// boolean, then the session is reprinted, so the blocks already on
		// screen obey the switch. The choice is REMEMBERED (preferences.json)
		// — the owner, 2026-09-23, after the reference implementation's
		// persisted toggle; shown stays the default. The pipe keeps its own
		// one-line fold whatever the choice.
		body.toggleThinking();
		setPreference("thinking", body.thinkingHidden() ? "hidden" : "shown");
		ctx.input.prompt();
		return;
	}
	if (trimmed === "\x18copy" || trimmed === "/copy") {
		// E1 §3 — the last answer onto the clipboard, as RAW MARKDOWN.
		//
		// The source is the session's PROJECTION, which is derived from
		// committed events: a message a retry or an abort voided is already
		// absent from it, and anything still streaming has not landed in it
		// yet. Deliberately NOT the rendered rows (folded, washed, cut —
		// that is the terminal's layout, not the answer) and NOT a join of
		// the trailing text_delta frames (a live projection, not a record).
		//
		// One implementation for the key and the command: they are the same
		// action reached two ways, and two implementations would be two
		// behaviours waiting to drift.
		// IT CHAINS, like `/last` and unlike `ctrl+o`. The distinction is
		// what the action DEPENDS ON: ctrl+o repaints what is already on
		// screen and can answer at once, while a copy reads the last
		// ANSWER — which may be the turn currently in flight.
		//
		// Found by the pipe gate: a pipe hands the CLI every line at once,
		// so an unchained `/copy` typed after `go` ran BEFORE the turn and
		// said "nothing to copy — no answer yet" above the answer it was
		// asked to copy.
		ctx.chainRef.current = ctx.chainRef.current.then(async () => {
			const answer = lastAnswer(ctx.session.projected());
			if (answer === null) {
				body.notice("[nothing to copy — no answer yet]");
			} else {
				const r = clipboardWrite(answer);
				// The MESSAGE comes from clipboardWrite, never from here —
				// the claim and the act must not be able to drift apart. On
				// the dock it rides the W18 hint slot (gone at the next
				// keypress); in a pipe it is a line like any other.
				if (dock.active) dock.flash(r.message);
				else bodyLog(`[${r.message}]`);
			}
			ctx.input.prompt();
		});
		return;
	}
	if (trimmed === "/rewrap") {
		// R4 (C4d): re-print the recent PROSE at the CURRENT width, at the
		// bottom. kiso hard-folds every row before committing it (invariant
		// ①), which is what makes the transcript the terminal's own — and
		// is also why the terminal cannot re-wrap it on a resize: there is
		// no soft-wrap flag to reflow. Appending is the one move ADR-0046
		// allows, so this is the whole of what can be offered, and it says
		// so rather than pretending the history changed.
		ctx.chainRef.current = ctx.chainRef.current.then(async () => {
			const r = body.rewrap();
			if (r.lines.length === 0) {
				body.notice("[/rewrap] no prose to re-wrap yet");
			} else {
				body.notice(`--- re-wrapped ${r.blocks} block${r.blocks === 1 ? "" : "s"} at the current width (appended — the history above is unchanged) ---`);
				bodyLog(r.lines.join("\n")); // DC-51: one call, one cell
				if (r.skipped > 0) body.notice(`--- ${r.skipped} earlier block${r.skipped === 1 ? "" : "s"} not re-wrapped (bounded at two screens) ---`);
			}
			ctx.input.prompt();
		});
		return;
	}
	if (trimmed === "/context") {
		// TUI2-R1 (E): the rent-ledger attribution — where the context went,
		// read from the session's TRACE SIDECAR (the observation file E1/E3
		// already write, per request).
		//
		// THE PURITY GATE IS UNTOUCHED and this is why: the trace surface is
		// an OBSERVATION surface (ADR-0051 §6, ruling R7) and correctness
		// never reads it. /context is a DISPLAY command — nothing it reads
		// reaches a recovery plan, a projection, or a request. The read is
		// best-effort by construction: a missing, partial or unparseable
		// ledger renders the honest fallback, never an error and never a
		// guess. recovery-purity.test.ts's probes are unaffected: the
		// derivation still does zero I/O and still ignores trace-shaped data.
		ctx.chainRef.current = ctx.chainRef.current.then(async () => {
			const ledger = readContextLedger(ctx.session.id, ctx.contextWindow());
			const compaction = ctx.session.compaction();
			const words = compaction === null ? null : compactionWords(compaction, knownContextWindow() === null);
			const reason = "the ledger is written per request \u2014 run a turn, then ask again";
			// the sheets round (owner, 2026-10-06): on a dock /context is a
			// sheet over the input, read and then typed past (§8.16); off one
			// (a pipe, -p) the lines below are what it always printed
			if (dock.active && ctx.input.openSheet !== undefined) {
				const at = compaction === null ? null : { at: compaction.trigger / compaction.window, words: words! };
				ctx.input.openSheet((W) => (ledger === null ? contextUnavailableSheetRows(reason, W) : contextSheetRows(ledger, at, W)));
				ctx.input.prompt();
				return;
			}
			for (const row of ledger === null
				? contextUnavailableRows(reason)
				: contextRows(ledger)) {
				bodyLog(row);
			}
			if (words !== null) bodyLog(`  ${words}`);
			ctx.input.prompt();
		});
		return;
	}
	if (trimmed === "/autocompact" || trimmed.startsWith("/autocompact ")) {
		// ADR-0055 Amendment 4: where the context is compacted, for all
		// sessions of both apps (preferences.json). Allowed while a run is in
		// flight: the choice is read before each request.
		const asked = trimmed.slice("/autocompact".length).trim();
		const answer = (): void => {
			const c = ctx.session.compaction();
			const assumed = knownContextWindow() === null;
			if (c === null) body.notice("[/autocompact] this session does not compact by itself");
			else if (asked === "") {
				bodyLog(compactionWords(c, assumed));
				bodyLog(`/autocompact ${compactionChoices(c)} · applies to all conversations`);
			} else {
				const at = parseCompactAt(asked);
				if (at === null || (typeof at === "number" && at < c.min)) body.notice(`[/autocompact] ${at === null ? `not a choice: ${escapeTerminal(asked)}` : `${kUnit(at)} is too low`} — ${compactionChoices(c)}`);
				else {
					setPreference("compactAt", at);
					const now = ctx.session.compaction()!;
					body.notice(`[/autocompact] ${compactionWords(now, assumed)} · all conversations${ctx.session.contextUsed() > now.trigger ? ` · compacts ${ctx.isRunning() ? "before the next request" : "with your next message"}` : ""}`);
				}
			}
		};
		// during a run, at once: behind it, the choice would miss the requests it is for
		if (ctx.isRunning()) answer();
		else ctx.chainRef.current = ctx.chainRef.current.then(() => (answer(), ctx.input.prompt()));
		return;
	}
	if (trimmed === "/settings") {
		// 0.40.6 — what kiso runs with, each value's layer, and how to change
		// it (settings.ts). Read-only: the config file stays the human's.
		ctx.chainRef.current = ctx.chainRef.current.then(async () => {
			const w = statedContextWindow();
			const profile = currentProfileName;
			const input = {
				user: settingsLayers.user,
				project: settingsLayers.project,
				env: process.env,
				...(settingsLayers.modeFlag !== undefined ? { modeFlag: settingsLayers.modeFlag } : {}),
				...(settingsLayers.modelFlag !== undefined ? { modelFlag: settingsLayers.modelFlag } : {}),
				dontAskFlag: settingsLayers.dontAskFlag,
				mode: getMode(),
				dontAsk: getDontAsk(),
				model: { label: `${agentModel}${providerLabel(agentBaseUrl, upstreamOf(agentBaseUrl))}${profile === null ? "" : ` · profile ${profile}`}`, profile, switched: settingsLayers.modelSwitched },
				ground: currentGround(),
				floorOn,
				window: windowSourceNote(w).replace(/^window /, ""),
				compaction: ((c) => (c === null ? null : compactionWords(c, w === null)))(ctx.session.compaction()),
				compactionChosen: preferences().compactAt !== undefined,
				thinkingHidden: body.thinkingHidden(),
				thinkingRemembered: preferences().thinking !== undefined,
				version: versionStatusLine(installedVersion(), VERSION).replace(/^version /, ""),
			};
			// Graphite R3e (owner, 2026-09-29): on a dock /settings is a panel.
			// The session's own settings change in it — the mode (←→, the same
			// path as /mode), thinking shown/hidden (←→, ctrl+t's path), the
			// model (⏎ opens /model). What lives in a config file shows its
			// value and source, and ⏎ prints how to change it: kiso never
			// writes the person's config (0.40.6's rule stands for those).
			if (dock.active && ctx.input.panelAsk !== undefined) {
				const facts = settingsFacts(input);
				const mode = getMode();
				const hidden = body.thinkingHidden();
				const THINK = ["shown", "hidden"] as const;
				const DONT_ASK = ["off", "on"] as const;
				// Graphite P3 (owner, 2026-10-04): the session's own four first —
				// model, mode, don't ask, thinking — then what lives in a config
				// file. An order, not groups: no caption between them. The printed
				// form keeps its own order.
				const OWN = ["model", "mode", "don't ask", "thinking"];
				const order = [...OWN.flatMap((n) => facts.filter((f) => f.name === n)), ...facts.filter((f) => !OWN.includes(f.name))];
				const options = order.map((f): PickOption => {
					const cols = [f.brief ?? f.value, f.from];
					if (f.name === "mode") return { label: "mode", cols: [MODE_LABEL[mode] ?? f.value, f.from], levels: OFFERED_MODES.map((m) => MODE_LABEL[m]), axisLabel: "mode", enter: "\u23ce applies", ...(OFFERED_MODES.indexOf(mode) >= 0 ? { level: OFFERED_MODES.indexOf(mode) } : {}) };
					// the switch is the session's own, as /dont-ask is: walked here, never written to a config
					if (f.name === "don't ask") return { label: "don't ask", cols, levels: DONT_ASK, level: getDontAsk() ? 1 : 0, axisLabel: "don't ask", enter: "\u23ce applies" };
					if (f.name === "thinking") return { label: "thinking", cols, levels: THINK, level: hidden ? 1 : 0, axisLabel: "thinking", enter: "\u23ce applies" };
					if (f.name === "model") {
						const host = providerLabel(agentBaseUrl, upstreamOf(agentBaseUrl)).replace(/^@/, "");
						return { label: "model", cols: [agentModel, f.from], opened: [host, profile === null ? "" : `profile ${profile}`].filter((t) => t !== "").join(" \u00b7 "), enter: "\u23ce opens /model" };
					}
					// a config file's setting: what its value means, and how it changes
					return { label: f.name, cols, opened: [f.means ?? "", `change: ${f.change}`].filter((t) => t !== "").join(" \u00b7 "), enter: "\u23ce prints how" };
				});
				let level: number | undefined;
				const picked = await new Promise<PickResult | null>((resolve) => {
					ctx.input.panelAsk!(
						settingsPickView(
							{ header: "settings", noun: "", input: "arrows", columns: ["plain", "dim"], levelColumn: 0, ...(ctx.isRunning() ? { facts: "run paused" } : {}), options },
							ctx.isRunning() ? "\u276f run paused" : `\u25b8 ${mode}`,
						),
						(v) => {
							if (v.action === "picked") level = v.level;
							resolve(v.action === "picked" ? v.result : null);
						},
					);
				});
				ctx.paintIdle();
				const f = picked !== null && "index" in picked ? order[picked.index] : undefined;
				if (f === undefined) {
					ctx.input.prompt();
					return; // esc — nothing changed, nothing said
				}
				if (f.name === "mode") {
					const chosen = level === undefined ? undefined : OFFERED_MODES[level];
					if (chosen !== undefined && chosen !== mode) {
						const wasOn = getDontAsk();
						applyModeSetting({ mode: chosen });
						body.modeNotice(`mode \u2192 ${MODE_LABEL[chosen]}`, MODE_LABEL[mode], MODE_LABEL[chosen]);
						if (getDontAsk() !== wasOn) body.dontAskNotice(`don't ask \u2192 ${getDontAsk() ? "on" : "off"}`, getDontAsk());
						ctx.paintIdle();
					}
					ctx.input.prompt();
					return;
				}
				if (f.name === "don't ask") {
					// /dont-ask's own path: the switch, its row, and nothing written
					const want = level === undefined ? undefined : DONT_ASK[level] === "on";
					if (want !== undefined && want !== getDontAsk()) {
						setDontAsk(want);
						body.dontAskNotice(`don't ask \u2192 ${want ? "on" : "off"}`, want);
						ctx.paintIdle();
					}
					ctx.input.prompt();
					return;
				}
				if (f.name === "thinking") {
					const want = level === undefined ? undefined : THINK[level];
					if (want !== undefined && (want === "hidden") !== hidden) {
						dispatch("\x14think", ctx); // ctrl+t's own path: the toggle, remembered
						return;
					}
					ctx.input.prompt();
					return;
				}
				if (f.name === "model") {
					dispatch("/model", ctx); // the picker's own segment re-arms the prompt
					return;
				}
				bodyLog(settingRow(f), "words");
				ctx.input.prompt();
				return;
			}
			bodyLog(
				settingsRows(input).join("\n\n"),
				"words",
			);
			ctx.input.prompt();
		});
		return;
	}
	if (trimmed === "/name" || trimmed.startsWith("/name ")) {
		// Graphite R3d: the person names the session. The name lives in the
		// session's sidecar (the runtime's `name` tenant) — the terminal
		// title, the /resume row and the session list read it, the title
		// derived from the first real line is the fallback. Control and
		// format characters never reach it; it is cut at 60 like a title.
		ctx.chainRef.current = ctx.chainRef.current.then(async () => {
			const words = trimmed.slice("/name".length).replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim();
			const root = activeStoreDir;
			if (words === "") {
				const named = readSessionName(root, ctx.session.id);
				const derived = sessionTitle(ctx.session.log.all.map((event) => ({ runId: "", ts: 0, event }) as StoreRecord));
				body.notice(named !== null ? `name: ${escapeTerminal(named)} \u00b7 /name - clears it` : `unnamed \u2014 /resume lists it as "${escapeTerminal(derived)}" \u00b7 /name <words> names it`);
			} else {
				const name = words === "-" ? null : [...words].slice(0, NAME_MAX).join("");
				// ADR-0067: the write can be refused (the name file's lock held by another process): said in words, never a throw
				// into the command chain, which would end the terminal
				try {
					writeSessionName(root, ctx.session.id, name);
				} catch (err) {
					body.notice(`not renamed: ${escapeTerminal(err instanceof Error ? err.message : String(err))}`);
					ctx.input.prompt();
					return;
				}
				setTitleName(name);
				// the tasks round: the tab says kiso since the card round, so what the
				// first line names again is the session in /resume
				body.notice(name === null ? "name cleared \u2014 /resume lists it by its first line again" : `named "${escapeTerminal(name)}"`);
			}
			ctx.input.prompt();
		});
		return;
	}
	if (trimmed === "/status") {
		// B area: session id, durable event count, and the ~ context
		// estimate — all read straight from the live session, nothing
		// stored separately. Runs on the chain after any in-flight turn.
		ctx.chainRef.current = ctx.chainRef.current.then(async () => {
			const ctxRatio = ctx.estimateCtx();
			const ctxPct = Number.isFinite(ctxRatio) ? `~${Math.round(ctxRatio * 100)}%` : "~?";
			// Graphite R3e: on a dock /status is a sheet over the input — the
			// same facts, one per row, read and then typed past; off one (a
			// pipe, -p) the lines below are what it always printed
			if (dock.active && ctx.input.openSheet !== undefined) {
				const w = statedContextWindow();
				const named = readSessionName(activeStoreDir, ctx.session.id);
				const compaction = ctx.session.compaction();
				const pal = palette();
				const profileOf = currentProfileName === null ? "" : ` · profile ${currentProfileName}`;
				const facts = [
					{ label: "session", value: `${ctx.session.id}${named === null ? "" : ` · ${named}`} · ${ctx.session.log.all.length} events` },
					{ label: "model", value: `${agentModel}${providerLabel(agentBaseUrl, upstreamOf(agentBaseUrl))}${profileOf}` },
					{ label: "context", value: `${ctxPct} used · ${windowSourceNote(w)}` },
					...(compaction === null ? [] : [{ label: "compaction", value: `${compactionWords(compaction, w === null)} · /autocompact changes it` }]),
					{ label: "colour", value: `${pal.tier === null ? "off" : pal.tier === "24bit" ? "24-bit" : "256"} · ground ${currentGround()}` },
					{ label: "version", value: versionStatusLine(installedVersion(), VERSION).replace(/^version /, "") },
				];
				ctx.input.openSheet((W) => infoSheetRows("status", facts, W));
				ctx.input.prompt();
				return;
			}
			bodyLog(`session ${ctx.session.id}`);
			bodyLog(`${ctx.session.log.all.length} events`);
			// CW-1: the percentage names its denominator and who stated it — a
			// window inferred from the model reads differently from one the
			// registry states for this endpoint.
			bodyLog(`ctx ${ctxPct} · ${windowSourceNote(statedContextWindow())}`);
			// The owner, 2026-09-21: /status is where "what am I actually
			// running on" is answered, so the identity is spelled out HERE —
			// the model, the host the request goes to, the profile it came
			// from and the key it spends. The status row stays short; this
			// line is the disambiguation two same-named profiles need.
			//
			// REVIEW (2026-09-21): the profile is named only when what is in
			// hand IS a profile key. `currentModelName` holds whatever the
			// resolution produced — a profile alias after `/model`, a MODEL ID
			// after a switch or a resume — so printing it unconditionally
			// claimed `profile deepseek-v4-flash` for a session that was
			// restored, not switched. (The real fix is to stop overloading that
			// variable; until then, a label that cannot lie.)
			const profileOf = currentProfileName === null ? "" : ` · profile ${currentProfileName}`;
			bodyLog(`model ${agentModel}${providerLabel(agentBaseUrl, upstreamOf(agentBaseUrl))}${profileOf}`);
			// 0.40.5: the version this session RUNS, and the installed one when
			// an upgrade (or a rollback) since start-up made them differ.
			bodyLog(versionStatusLine(installedVersion(), VERSION));
			ctx.input.prompt();
		});
		return;
	}
	if (trimmed === "/mode" || trimmed.startsWith("/mode ")) {
		// Modes: /mode alone prints the current tier + the list;
		// /mode <name> switches — the notice cell leaves the audit
		// line in the body, the status bar repaints at once.
		ctx.chainRef.current = ctx.chainRef.current.then(async () => {
			const arg = trimmed.slice(5).trim();
			// a tier switch, old names included — and when the switch came
			// with the old dontAsk tier and leaves with it, a line says so
			const switchTier = (s: ModeSetting): void => {
				const was = getMode();
				const wasOn = getDontAsk();
				applyModeSetting(s);
				// Graphite R3e / the main-sync round: the MODE row, and the DON'T
				// ASK row when the switch moved with it, on a terminal; a pipe
				// prints these words as they are
				body.modeNotice(`mode → ${MODE_LABEL[getMode()]}`, MODE_LABEL[was], MODE_LABEL[getMode()]);
				if (getDontAsk() !== wasOn) body.dontAskNotice(`don't ask → ${getDontAsk() ? "on" : "off"}`, getDontAsk());
				ctx.paintIdle();
			};
			if (arg === "") {
				// DC-36 — BARE /mode PICKS, the way bare /model has since
				// TUI2-R2 ④. The tiers are a CLOSED set, which makes this the
				// least defensible place in the product to have asked a human
				// to type the answer: everything needed to make it a choice
				// was on screen and only the choosing was missing.
				//
				// The printed form survives wherever there is no panel to
				// draw — a pipe, a dock-less TTY — because that is a
				// machine-readable surface. `/mode <name>` is untouched.
				if (dock.active && ctx.input.panelAsk !== undefined) {
					const current = getMode();
					const picked = await new Promise<PickResult | null>((resolve) => {
						ctx.input.panelAsk!(
							modePickView(
								{
									// the header names the switch when it is on; the
									// rows are the tiers alone — don't ask is not a tier
									// and is not offered beside them (owner, 2026-09-30)
									// Graphite P3: the current tier rides the band's name, in
									// the owner's words of 2026-09-30 (`current: full access ·
									// don't ask`) — the row that said it is gone
									header: "mode",
									facts: `current: ${modeDisplay()}${ctx.isRunning() ? " \u00b7 run paused" : ""}`,
									enter: "\u23ce switches",
									// the main-sync design: no `· current` suffix — the cursor
									// opens on the current tier and the band names it; at 80
									// columns the suffix was cut to `· c`
									options: OFFERED_MODES.map((name) => ({ label: MODE_LABEL[name], note: MODE_NOTE[name] })),
									// MP-1 (0.40.7): the cursor opens on the tier in force
									...(OFFERED_MODES.indexOf(current) >= 0 ? { initial: OFFERED_MODES.indexOf(current) } : {}),
								},
								// DC-12 (design §4): a panel WAITING ON A HUMAN says ❯.
								ctx.isRunning() ? "❯ run paused" : `▸ ${modeDisplay()}`,
							),
							(v) => resolve(v.action === "picked" ? v.result : null),
						);
					});
					ctx.paintIdle();
					if (picked === null) {
						ctx.input.prompt();
						return; // esc — nothing switched, nothing said
					}
					const chosen = "index" in picked ? (OFFERED_MODES[picked.index] === undefined ? undefined : { mode: OFFERED_MODES[picked.index]! }) : parseMode(picked.custom);
					if (chosen === undefined) {
						body.notice(`no such mode: ${"index" in picked ? String(picked.index) : picked.custom.trim()}\ntiers: ${OFFERED_MODES.join(" ")}`);
					} else {
						switchTier(chosen);
					}
					ctx.input.prompt();
					return;
				}
				bodyLog(`mode ${getMode()}`);
				if (getDontAsk()) bodyLog("don't ask on");
				bodyLog(`tiers: ${OFFERED_MODES.join(" ")}`);
			} else {
				const typed = parseMode(arg);
				if (typed === undefined) {
					body.notice(`no such mode: ${arg}\ntiers: ${OFFERED_MODES.join(" ")}`);
				} else {
					switchTier(typed);
				}
			}
			ctx.input.prompt();
		});
		return;
	}
	if (trimmed === "/dont-ask" || trimmed.startsWith("/dont-ask ")) {
		// The don't-ask switch on its own — the tier stays. Bare flips it;
		// `on` / `off` set it. A switch set here outlives tier changes.
		ctx.chainRef.current = ctx.chainRef.current.then(async () => {
			const arg = trimmed.slice(9).trim();
			const want = arg === "" ? !getDontAsk() : arg === "on" ? true : arg === "off" ? false : undefined;
			if (want === undefined) {
				bodyLog("usage: /dont-ask [on|off]");
			} else {
				const wasOn = getDontAsk();
				setDontAsk(want);
				if (want !== wasOn) body.dontAskNotice(`don't ask → ${want ? "on" : "off"}`, want);
				else body.dontAskNotice(`don't ask → ${want ? "on" : "off"}`, want, true);
				ctx.paintIdle();
			}
			ctx.input.prompt();
		});
		return;
	}
	if (trimmed === "/model" || trimmed.startsWith("/model ")) {
		// merge round B: /model lists the profiles (with availability — the
		// config never stores keys, only apiKeyEnv NAMES; an unset env
		// marks the profile unavailable, never a crash) and switches the
		// session's adapter — the NEXT turn uses it (session.setAdapter),
		// the notice cell leaves the audit line in the body.
		ctx.chainRef.current = ctx.chainRef.current.then(async () => {
			let arg = trimmed.slice(6).trim();
			// TUI2-R2 ④ — bare /model PICKS. It used to print a list and a
			// sentence telling you to go and edit a JSON file: everything
			// needed to make it a choice was already on screen, and only the
			// choosing was missing. The panel adds the choosing and nothing
			// else — what a switch MEANS is unchanged below, and the printed
			// list survives verbatim wherever there is no panel to draw (a
			// pipe, a dock-less TTY), because that is a machine-readable
			// surface and this round moves no bytes on one.
			if (arg === "" && dock.active && ctx.input.panelAsk !== undefined) {
				const names = Object.keys(configModels);
				let pickedLevel: number | undefined;
				const picked = await new Promise<PickResult | null>((resolve) => {
					ctx.input.panelAsk(
						modelPickView(
							{
								// Graphite P3 (owner, 2026-10-04): the band counts the
								// profiles and the rows are a table — the model, its host,
								// and a state word only where there is one (`current`, or
								// why it cannot run). Typing FILTERS, as /resume does: the
								// model, then the host, then the profile's name; a typed
								// `provider/model` that no profile is becomes a row of its
								// own — DECLARED REVERSAL of the `t` row (TUI2-R2 ④) and of
								// the digits here (a digit is a letter of a model name).
								header: "model",
								noun: "profiles",
								...(ctx.isRunning() ? { facts: "run paused" } : {}),
								input: "filter",
								// PH-1a (finding PH-F4): the example is a syntax
								// directWriteProfile ACCEPTS — the fresh install sees it
								filterHint: names.length === 0 ? "type provider/model (e.g. openai-compat/deepseek-reasoner)" : "filter, or type provider/model",
								direct: true,
								enter: "\u23ce switches",
								options: names.map((name): PickOption => {
									const profile = configModels[name]!;
									const available = profileAvailable(profile, name);
									// 0.40.1 took the `profile: <key>` prefix off every row and
									// the kind/ prefix rode the label; P3 moves both to the
									// selected row's opened line (owner: the profile name kept
									// there), beside what signs it in. The owner, 2026-09-21:
									// two profiles can name ONE model id, so `current` follows
									// the PROFILE, not the id.
									const host = profileProviderLabel(profile.kind, profile.baseUrl, profile.upstream).replace(/^@/, "");
									const state = name === currentProfileName ? "current" : available ? "" : profile.apiKeyEnv === undefined ? "sign in" : "no key";
									return {
										label: profile.model,
										cols: [host, state],
										opened: available ? `profile ${name} \u00b7 ${profile.kind} \u00b7 ${signInNote(profile, name)}` : unavailableWhy(name, profile),
										...(available ? {} : { off: true }),
										match: [name],
										...effortAxis(profile),
									};
								}),
								// MP-1 (0.40.7): the cursor opens on the session's own
								// profile — opening on row 0 plus one Enter changed who pays
								...(currentProfileName !== null && names.indexOf(currentProfileName) >= 0 ? { initial: names.indexOf(currentProfileName) } : {}),
								// the zero-profile copy is TODAY'S, verbatim: the
								// user who sees it is exactly the user who needs
								// the path spelled out
								...(names.length === 0 ? { emptyNote: "no profiles — define models in ~/.kiso/config.json" } : {}),
							},
							// DC-12 (design §4): a panel WAITING ON A HUMAN says ❯. The
							// else-branch keeps ▸ — it names the current tier, which is
							// what ▸ means everywhere else.
							ctx.isRunning() ? "❯ run paused" : `▸ ${modeDisplay()}`,
						),
						(v) => {
							// OR-7: the level rides beside the result, so a pick
							// with no second axis is byte-for-byte the old one.
							if (v.action === "picked") pickedLevel = v.level;
							resolve(v.action === "picked" ? v.result : null);
						},
					);
				});
				ctx.paintIdle();
				if (picked === null) {
					ctx.input.prompt();
					return; // esc — nothing switched, nothing said
				}
				if ("index" in picked) {
					// OR-7: the panel hands back both axes and the command
					// string is where they meet — everything below is the
					// typed `/model <profile> <effort>` path, unchanged, so
					// the refusal wording and the durable revision are its.
					const name = names[picked.index]!;
					const level = pickedLevel === undefined ? undefined : effortAxis(configModels[name]!).levels?.[pickedLevel];
					arg = level === undefined ? name : `${name} ${level}`;
				} else arg = picked.custom;
			}
			if (arg === "") {
				bodyLog(`model: ${agentModel}`);
				const names = Object.keys(configModels);
				if (names.length === 0) {
					bodyLog("profiles: (none — define models in ~/.kiso/config.json)");
				} else {
					for (const name of names) {
						const p = configModels[name]!;
						const hostOf = profileProviderLabel(p.kind, p.baseUrl, p.upstream);
						bodyLog(
							`  ${name} → ${p.kind}/${p.model}${hostOf === "" ? "" : ` ${hostOf}`} · ${signInNote(p, name)} ${profileAvailable(p, name) ? "(available)" : "(unavailable)"} · ${effortNote(p)}`,
						);
					}
				}
				bodyLog("switch with /model <profile-name|provider/model>");
			} else {
				let wrote: (() => void) | null = null;
				try {
					// XP-1: /model owns the model PLUS the reasoning selector —
					// an optional second token is the effort, validated
					// against the NATIVE matrix (refused with the levels
					// named; never silently downgraded).
					const [profName = "", effortTok] = arg.split(/\s+/);
					const direct = directWriteProfile(profName);
					const profile = direct ?? configModels[profName];
					if (profile === undefined) {
						body.notice(`no such model profile: ${profName}`);
					} else if (!profileAvailable(profile, profName)) {
						// the PROFILE name, not the whole argument: what is
						// unavailable is the credential, and an effort token
						// riding along ("claude high: unavailable") reads as
						// though the level were part of the problem. The panel
						// began producing that token in OR-7; the typed path
						// could always produce it too.
						bodyLog(
							unavailableReason(profName, profile),
						);
					} else {
						const auth = authForProfile(profName, profile);
						// Astra F1 (P0): the wire config is built in ONE place
						// (auth/adapter-options.ts) — this site and the startup
						// site were the same spread written twice, which is the
						// finding's own defect class.
						const adapter = await buildAdapter(profile.kind, adapterOptionsFor(profile, auth, ctx.session.id));
						// PH-1a (finding PH-F8, P0): the switch is ATOMIC —
						// adapter, model id, and provider route move together.
						// setAdapter alone left the session's frozen config
						// carrying the OLD model, so the status row claimed the
						// new model while every request still sent the old id
						// (and usage canonicalized under the old route).
						// MG-1 (A5): the scope moves WITH the adapter — the same
						// atomic switch PH-F8 demanded, one more passenger.
						const scope = resolveContinuationScope(profile.kind, profile.model, profile.baseUrl);
						let reasoning: import("@vincemakes/kiso-runtime/internal").ReasoningSetting | undefined;
						let refused: string | null = null;
						if (effortTok !== undefined) {
							const candidate = { thinking: "default", effort: effortTok } as import("@vincemakes/kiso-runtime/internal").ReasoningSetting;
							// OR-1: the endpoint narrows the row — the same model id answers
							// differently at the first-party API and at the subscription backend
							const resolved = resolveReasoning(profile.model, candidate, profile.baseUrl);
							if (resolved.ok) reasoning = candidate;
							else refused = resolved.reason;
						}
						if (refused !== null) {
							// native-only, never a silent downgrade: the switch
							// does NOT happen — the refusal names the levels.
							bodyLog(refused);
						} else {
							const binding = {
								adapter,
								model: profile.model,
								provider: profile.kind,
								// A1b: the in-run tiers are drawn from the LIVE model's
								// window, so it moves with the binding (CTX-1).
								contextWindow: contextWindowTokens({ model: profile.model, ...(profile.baseUrl !== undefined ? { baseUrl: profile.baseUrl } : {}) }),
								// OR-1: the endpoint is the fourth passenger — the cost
								// path and the window lookup key on (model, endpoint).
								...(profile.baseUrl !== undefined ? { baseUrl: profile.baseUrl } : {}),
								...(scope !== undefined ? { scope } : {}),
								...(reasoning !== undefined ? { reasoning } : {}),
								// 0.40.0: the NAME the person switched to, recorded for
								// display — a direct provider/model has none.
								profileName: direct === null ? profName : null,
							};
							// ADR-0067: the switch is recorded in the session. Refused, nothing has moved: the old model stays
							if (!(await ctx.mayWrite())) {
								body.notice(`still on ${currentProfileName ?? agentModel}`);
								ctx.input.prompt();
								return;
							}
							wrote = ctx.wrote;
							// MP-1 (0.40.7): who pays BEFORE the switch, read while the
							// session still names the outgoing profile
							const prevProfile = currentProfileName !== null ? configModels[currentProfileName] : undefined;
							const payeeBefore = prevProfile !== undefined ? payeeOf(prevProfile, currentProfileName!) : null;
							// the notices round (owner, 2026-10-14): the MODEL row says what it
							// switched FROM, read before the outgoing binding is replaced
							const fromName = currentProfileName ?? agentModel;
							ctx.session.setModelBinding(binding);
							setLastBinding(binding);
							setAgentModel(profile.model, profile.baseUrl);
							setCurrentModelName(arg);
							setCurrentProfileName(direct === null ? null : profName);
							settingsLayers.modelSwitched = true;
							// §2.5: the ONE source a reload reads for the model — a
							// switch made here must survive the rebuild.
							setModelChoice(arg);
							// B1: an explicit effort (typed, or the panel's level) is
							// remembered for the profile — where its next NEW session
							// starts (preferences.json)
							if (direct === null && effortTok !== undefined && reasoning !== undefined) rememberEffort(profName, effortTok);
							// The window a PROFILE states travels with the switch,
							// like the model id and the endpoint. Leaving it behind
							// is CTX-1 one field over: the row would show a
							// percentage of the OUTGOING model's window. An
							// explicit env still wins, which resolveContextWindow
							// decides.
							setConfiguredWindow(resolveContextWindow(mergedConfig, profile));
							// OR-7 (owner, 2026-09-09): the status row is repainted BY the
							// switch — it used to keep the old model until the next
							// recap repainted it, so "takes effect on the next turn"
							// read as "did not take". Painted BEFORE the notice so the
							// frame that carries the notice already carries the row.
							// DF-0311-F1: repainted with NO meter — the 0.31.1 dogfood
							// (and the owner's) read `gpt-6-astra · CH 92%`, the new
							// model beside the previous model's figure.
							ctx.modelSwitched();
							const hostLabel = providerLabel(profile.baseUrl, profile.upstream);
							body.modelNotice(
								`model → ${profName} (${profile.model}${hostLabel === "" ? "" : ` ${hostLabel}`}${effortTok !== undefined ? ` · ${effortTok}` : ""}) — takes effect on the next turn`,
								fromName,
								profName,
								`${profile.model}${hostLabel === "" ? "" : ` ${hostLabel}`}${effortTok !== undefined ? ` \u00b7 ${effortTok}` : ""} \u00b7 takes effect on the next turn`,
							);
							// MP-1 (0.40.7): when the switch changes WHO PAYS — another
							// endpoint, or another credential for it — say so, once,
							// under the switch line. A switch between two models on the
							// same account says nothing more.
							const payeeAfter = payeeOf(profile, profName);
							if (payeeBefore !== null && payeeBefore !== payeeAfter) body.metaNotice(`paid by ${payeeAfter} from the next turn — was ${payeeBefore}`, [{ label: "PAYER", sentence: `${payeeAfter} from the next turn \u00b7 was ${payeeBefore}` }]);
						}
					}
				} catch (err) {
					body.notice(`[/model] failed: ${err instanceof Error ? err.message : String(err)}`);
				} finally {
					wrote?.();
				}
			}
			ctx.input.prompt();
		});
		return;
	}
	if (trimmed === "/compact" || trimmed.startsWith("/compact ")) {
		// /compact (ADR-0044): the older conversation becomes one
		// model summary — an OFF-LOOP call through the session's own
		// adapter, so it must never race a running turn: refused
		// mid-run, with a hint to wait for the turn to end.
		// Graphite §8.7 (R3b): the row says why — the person asked, or the
		// opt-in threshold did (`markAutoCompact`, read once here)
		const compactWhy = nextCompactWhy ?? "manual";
		nextCompactWhy = null;
		if (ctx.isRunning()) {
			body.notice("[/compact] a turn is running — wait for it to finish");
			return;
		}
		ctx.chainRef.current = ctx.chainRef.current.then(async () => {
			if (!(await ctx.mayWrite())) {
				ctx.input.prompt();
				return;
			}
			// W18: the compaction indicator — the whole call runs under
			// a live status row (the INDETERMINATE form: the summary is
			// ONE adapter call, no fraction exists — kiso never invents
			// a percentage), with a REAL cancel: esc aborts the signal,
			// which the runtime observes at every phase boundary.
			const abort = new AbortController();
			let compactCancelled = false;
			const onEscape = (): void => {
				if (abort.signal.aborted) return;
				compactCancelled = true;
				abort.abort();
			};
			const offEscape = ctx.input.onEscape(onEscape);
			let compactStart = 0;
			let repaintCompacting: () => void = () => {};
			// 0.40.0 (the owner's dogfood): the row walks the WORKING twinkle,
			// the same spinner as a running turn — a static glyph repainted
			// once a second read as a stalled screen while the model thought
			let glyph: string = STATUS_GLYPHS[0]!;
			let stopSpinner = null as (() => void) | null;
			// the `as` on the initializer keeps the flow type the full union —
			// onStart fills this during the call, but a closure assignment
			// never re-narrows the outer scope (it would read `never`)
			let compactInfo: { rounds: number; tokens: number } | null = null as { rounds: number; tokens: number } | null;
			// the ctx estimate BEFORE the summarized event lands (the used
			// fraction — the recap's "ctx 91% → 34%" drops after compacting)
			let ctxBefore: string | null = null;
			// 0.40.0: the summary call's progress against its output budget —
			// the latest report, read by the row; the runtime reports per
			// streamed chunk and the row repaints at most every 200 ms
			let progress: CompactingProgress | null = null;
			let lastProgressPaint = 0;
			const compacting = (info: { rounds: number; tokens: number }): void => {
				// 0.40.0: composed by the row seam, not a template here — the row
				// is where the launch build's progress segment plugs in.
				// Graphite §8.7: compacting is a LIVE state — its row rides above
				// the composer, the status bar below keeps the session. Composed
				// against the width the row has (it used to be composed blind).
				const W = (): number => (process.stdout.columns > 0 ? process.stdout.columns : 80);
				const text = (elapsed: number): string => liveRow(compactingStatus(glyph, info.rounds, info.tokens, elapsed, W() - 20, retryOnRow(), progress, compactWhy), ["esc to cancel"], W());
				repaintCompacting = () => dock.setLive(text(Math.round((Date.now() - compactStart) / 1000)));
				compactStart = Date.now();
				ctxBefore = ctxPercent(ctx.estimateCtx());
				dock.setLive(text(0));
				setTitleState("working"); // §8.10; the idle paint after it says ready again
				stopSpinner = startStatusSpinner((next) => {
					glyph = next;
					repaintCompacting();
				});
			};
			try {
				// R3a: /compact <focus> — the words after the command steer
				// the summary ("keep the auth details"); bare /compact is
				// byte-identical to the pre-round call.
				const focus = trimmed.slice(8).trim();
				setRetryShown(null);
				const result = await ctx.session.summarize({
					signal: abort.signal,
					// 0.39.2: the gesture gets the measured output budget and
					// thinking off where the registry can vouch for turning it
					// off. A fixed 4,000 was failing live sessions with "the
					// summary turn ended with max_tokens"; a complete checkpoint
					// of the reported size measured 18,837.
					manualBudget: true,
					...(focus !== "" ? { focus } : {}),
					onStart: (info) => {
						compactInfo = info;
						compacting(info);
					},
					onProgress: (p) => {
						progress = { produced: p.produced, budget: p.budget, reasoningUnseen: p.reasoningUnseen };
						const now = Date.now();
						if (now - lastProgressPaint < 200) return;
						lastProgressPaint = now;
						repaintCompacting();
					},
				});
				if (result === null) {
					body.notice("[/compact] nothing to compact — fewer than 5 rounds yet");
				} else {
					// W18: the settled RECAP replaces the bare saved-token
					// notice — it names what actually happened: the covered
					// rounds, the one summary, the savings, the ctx drop
					// (the estimate BEFORE vs AFTER — the same chars/4
					// proxy the status bar shows, marked ~), and the time.
					const ctxAfter = ctxPercent(ctx.estimateCtx());
					const elapsed = compactStart > 0 ? settledLabel((Date.now() - compactStart) / 1000) : "?s";
					// a non-null result implies onStart ran — the "?" is
					// reachable only at the type level
					body.notice(
						`[/compact] ✦ compacted · ${compactInfo?.rounds ?? "?"} rounds → 1 summary · saved ~${kUnit(result.savedTokens)} · ctx ${ctxBefore ?? "?"} → ${ctxAfter} · ${elapsed}`,
					);
					// 0.39.1 — the boundary row, under the recap.
					//
					// `summarized` is appended OFF-LOOP: session.summarize()
					// writes it to the log and persists it, and no hook
					// carries it to a renderer. So the row that marks where
					// the transcript was cut had exactly one producer — a
					// `case "summarized"` in lines.ts whose own comment says
					// it is there "for the switch's completeness only" — and
					// zero callers. The durable log said a compaction
					// happened at seq N; no screen ever did.
					//
					// Rendered THROUGH that case rather than written again
					// here: the line a resumed or replayed view would draw is
					// the line drawn now, by construction, and the row cannot
					// drift into two spellings of one fact.
					//
					// 0.47.1 (finding 0470-F2, owner 2026-10-07): on a dock the
					// COMPACTED row above already says it, as the in-run path's
					// does (§7.12) — the raw row under it is drawn on a pipe only.
					const boundary = renderEvent({ type: "summarized", coversToSeq: result.coversToSeq });
					if (boundary.text !== "" && !dock.active) body.raw(boundary.text.replace(/\n$/, "").split("\n"));
				}
			} catch (err) {
				// Honest failure: nothing was persisted, the session
				// is unchanged (ADR-0044 crash semantics).
				if (compactCancelled) {
					body.notice("[/compact] cancelled — nothing was persisted");
				} else {
					// 0.39.1 — two repairs on one line. A failure the ADAPTER
					// classified is a plain object, not an Error: `String(err)`
					// rendered it `[object Object]`, which became reachable the
					// moment the adapters started THROWING the
					// transport-failure class instead of stopping with it. And
					// a transport failure is worth saying so about: summarize
					// already retried it once (it has no kernel behind it to do
					// that), so a second failure means the gateway is still
					// dropping the stream — the run is fine and the gesture is
					// worth repeating. A permanent failure is not, and must not
					// be dressed up as one that is.
					const e = err as { code?: unknown; retryable?: unknown; message?: unknown };
					const classified = typeof e.code === "string" && typeof e.message === "string";
					const detail = classified ? String(e.message) : err instanceof Error ? err.message : String(err);
					const again = classified && e.retryable === true ? " — the connection dropped again; /compact is worth another try" : "";
					body.notice(`[/compact] failed: ${escapeTerminal(detail)}${again}`);
				}
			} finally {
				offEscape?.();
				ctx.wrote();
				stopSpinner?.();
				// ADR-0005 Amendment 2: a retry belongs to the call that
				// announced it — none may outlive the compaction into the idle row.
				setRetryShown(null);
				ctx.paintIdle();
			}
			ctx.input.prompt();
		});
		return;
	}
	if (trimmed === "" && dock.active) {
		// DC-57 (owner ruling 2026-09-10): a bare Enter on the EMPTY composer
		// does nothing. It used to fall through to the exit below — a rule
		// from the readline era, where an empty line on a pipe means the
		// input is over — and the docked editor inherited it, so a stray
		// Enter at the idle prompt ended the session (measured on 0.32.0).
		// The pipe path keeps its byte-pinned end; the dock keeps `exit`
		// and ctrl+c as the ways out.
		ctx.input.prompt();
		return;
	}
	if (trimmed === "exit" || trimmed === "") {
		// PH-1a (finding PH-F11): closing the input MID-RUN killed the very
		// surface a later approval would ask through ("readline was
		// closed", the v2b-era edge). On the DOCKED interactive surface the
		// close now queues on the chain — the run finishes (approvals and
		// all), then the REPL exits. DOCK-GATED on purpose: the pipe path
		// is byte-pinned (a notice there would corrupt machine-read
		// streams), a pipe's "exit" always arrives mid-run, and the
		// approval panel the fix protects only exists on the dock. An idle
		// exit is immediate, byte-for-byte as before, on every surface.
		// 3e: with live tasks the dock asks first; staying re-prompts
		const exitAfterAsking = async (): Promise<void> => {
			if (await ctx.confirmExit()) ctx.input.close();
			else ctx.input.prompt();
		};
		if (ctx.isRunning() && dock.active) {
			if (trimmed === "exit") body.notice("[exit queued — closing after the current run completes]");
			ctx.chainRef.current = ctx.chainRef.current.then(exitAfterAsking);
			return;
		}
		void exitAfterAsking();
		return;
	}
	if (trimmed === "/tasks" || trimmed.startsWith("/tasks ")) {
		// ADR-0058 (3e): the session's tasks, for the PERSON. Everything here
		// is drawn on the screen and nowhere else — no user_input, no event
		// in the session log, nothing the model sees, no wake.
		ctx.chainRef.current = ctx.chainRef.current.then(async () => {
			await tasksCommand(trimmed.slice("/tasks".length).trim(), ctx);
			ctx.paintIdle();
			ctx.input.prompt();
		});
		return;
	}
	if (trimmed === "/clear") {
		// the mini-spec: /clear = a FRESH conversation. The old session
		// stays on disk, resumable — the append-only law does not move;
		// what clears is the CONTEXT, never the history.
		if (ctx.isRunning()) {
			body.notice("[/clear] a run is in flight — let it finish (esc stops it), then clear");
			ctx.input.prompt();
			return;
		}
		ctx.requestSwitch(newSessionId(sessionsDir()));
		return;
	}
	if (trimmed === "/reload") {
		// §2.5: extensions, skills and config, read again into a session that
		// keeps its conversation. It is a REBUILD — the tool registry is
		// built in the agent's constructor and has no unregister, so nothing
		// short of constructing the agent again can drop a tool or add one.
		// The durable log is untouched: a reload is invisible in the record,
		// because nothing the model said or did changes.
		if (ctx.isRunning()) {
			body.notice("[/reload] a run is in flight — let it finish (esc stops it), then reload");
			ctx.input.prompt();
			return;
		}
		ctx.requestReload();
		return;
	}
	if (trimmed === "/fork") {
		// owner 2026-11-03: the web app's fork, one rule — a new session from after one of this session's replies
		// (SessionStore.fork), then the terminal switches to it as /resume does; the replies are picked in /resume's band
		if (ctx.isRunning()) {
			body.notice("[/fork] a run is in flight — let it finish (esc stops it), then fork");
			ctx.input.prompt();
			return;
		}
		ctx.chainRef.current = ctx.chainRef.current.then(async () => {
			const cards = replyCards(sessionStoreRef?.load(ctx.session.id) ?? []);
			if (cards.length === 0) {
				body.notice("no finished reply to fork after yet");
				ctx.input.prompt();
				return;
			}
			const fork = (afterSeq: number): void => {
				try {
					const made = new SessionStore(activeStoreDir).fork(ctx.session.id, { afterSeq });
					body.notice(`forked "${escapeTerminal(readSessionName(activeStoreDir, made.id) ?? made.id)}" — switching to it`);
					ctx.requestSwitch(made.id);
				} catch (error) {
					body.notice(error instanceof ForkRefusedError ? `[/fork] ${error.message}` : `[/fork] ${error instanceof Error ? error.message : String(error)}`);
					ctx.input.prompt();
				}
			};
			// no band (a pipe, a dock-less terminal): after the last reply, the sidebar's Fork
			if (ctx.input.pick === undefined || !dock.active) return fork(Number(cards[0]!.id));
			ctx.input.pick(
				() => cards,
				(picked) => {
					if (picked === null) ctx.input.prompt(); // esc: nothing forked, nothing said
					else fork(Number(picked));
				},
				undefined,
				"fork",
			);
		});
		return;
	}
	if (trimmed === "/resume" || trimmed.startsWith("/resume ")) {
		// the mini-spec: the in-session door to the durable sessions —
		// /resume <id> switches directly; bare /resume opens the SAME
		// picker `kiso resume` owns (dock), or lists ids (no dock).
		if (ctx.isRunning()) {
			body.notice("[/resume] a run is in flight — let it finish (esc stops it), then switch");
			ctx.input.prompt();
			return;
		}
		const arg = trimmed.slice(7).trim();
		if (arg !== "") {
			// a switch never silently CREATES a session — agent.session()
			// would; the validation is the difference
			if (!ctx.sessions().includes(arg)) {
				ctx.chainRef.current = ctx.chainRef.current.then(async () => {
					const route = ctx.route?.(arg) ?? null;
					if (route === null || route.kind === "refused") {
						body.notice(route?.line ?? `no such session: ${escapeTerminal(arg)} — /resume lists them`);
						ctx.input.prompt();
						return;
					}
					if (route.kind === "elsewhere" && route.line !== null) body.notice(route.line);
					ctx.requestSwitch(arg);
				});
				return;
			}
			ctx.requestSwitch(arg);
			return;
		}
		const others = ctx.sessions().filter((id) => id !== ctx.session.id);
		if (others.length === 0) {
			ctx.chainRef.current = ctx.chainRef.current.then(async () => {
				body.notice("no other sessions — /clear starts a fresh one");
				ctx.input.prompt();
			});
			return;
		}
		if (ctx.pickSession !== undefined && dock.active) {
			ctx.chainRef.current = ctx.chainRef.current.then(async () => {
				const picked = await ctx.pickSession!();
				if (picked === null) {
					ctx.input.prompt(); // esc — nothing switched, nothing said
					return;
				}
				// 0.40.0: `tab` lists every project; another project's recorded
				// session is refused with where to go
				const route = ctx.sessions().includes(picked) ? null : (ctx.route?.(picked) ?? null);
				if (route?.kind === "refused") {
					body.notice(route.line);
					ctx.input.prompt();
					return;
				}
				if (route?.kind === "elsewhere" && route.line !== null) body.notice(route.line);
				ctx.requestSwitch(picked);
			});
			return;
		}
		ctx.chainRef.current = ctx.chainRef.current.then(async () => {
			for (const id of others) bodyLog(`  ${escapeTerminal(id)}`);
			bodyLog("switch with /resume <id>");
			ctx.input.prompt();
		});
		return;
	}
	// 0.40.0 — a person's skill: `/skills`, `/skill <name> [args]`, or
	// `/<name> [args]` for a name no built-in above claimed. Placed AFTER
	// every built-in so a built-in always wins, and BEFORE the unknown-
	// command line so an installed skill is never called unknown.
	const skill = resolveSkillLine(trimmed, loadedSkillsCatalog(), slashCommandNames());
	if (trimmed === "/skills" || trimmed === "/skill" || skill !== null) {
		if (skill?.kind === "submit") {
			ctx.submitTurn(skill.content, skill.via);
			return;
		}
		ctx.chainRef.current = ctx.chainRef.current.then(async () => {
			// the sheets round: on a dock /skills is a sheet over the input
			// (§8.16); off one it prints the lines it always printed
			if (skill?.kind === "list" && dock.active && ctx.input.openSheet !== undefined) {
				const catalog = loadedSkillsCatalog();
				const userDir = tildePath(join(kisoHome(), "skills"));
				ctx.input.openSheet((W) => skillsSheetRows(catalog, skillSource, userDir, W));
			} else if (skill?.kind === "list") bodyLog(skillsRows(loadedSkillsCatalog(), skillSource, tildePath(join(kisoHome(), "skills"))).map(escapeTerminal).join("\n"));
			else if (skill?.kind === "error") body.notice(escapeTerminal(skill.message));
			ctx.input.prompt();
		});
		return;
	}
	// PH-1a (finding PH-F1): an unrecognized slash command is an ERROR,
	// never a turn — the fallthrough used to hand "/clear", "/exit", or a
	// typo to the model, burning a request on text the user meant as a
	// command. A multi-line paste that merely begins with "/" is prose and
	// still submits.
	if (trimmed.startsWith("/") && !trimmed.includes("\n")) {
		ctx.chainRef.current = ctx.chainRef.current.then(async () => {
			// The word, not the line: a command that EXISTS but was handed an
			// argument it does not take reaches here too, and calling it
			// unknown is a lie the user cannot get past — `/help` lists it,
			// they typed what `/help` said, and kiso answers that there is no
			// such command. (Reported on `/reload extensions`, 0.39.1.) The
			// commands that DO take an argument matched on their own prefix
			// far above, so a known word arriving here means exactly one
			// thing: it takes none. `slashCommandNames` is the help sheet's
			// own table, so this line cannot drift from the list the user was
			// reading when they typed it.
			const word = trimmed.split(/\s+/)[0] ?? trimmed;
			const known = slashCommandNames().includes(word);
			body.notice(
				known
					? `${escapeTerminal(word)} takes no arguments — /help says what it does`
					: `unknown command: ${escapeTerminal(word)} — /help lists the commands`,
			);
			ctx.input.prompt();
		});
		return;
	}
	// v2c: a turn submitted while another runs waits on the chain — the
	// live count rides the status bar (+N queued).
	ctx.submitTurn(line);
}

/** ADR-0058 (3e) — `/tasks`, `/tasks show <id>`, `/tasks stop <id>`. On a
 *  dock the bare command is a pick: a task, then what to do with it. A
 *  stop is REQUESTED here; the row says `stopping` until the journal says
 *  how it ended. A task kiso lost track of says why in `show`
 *  (Amendment 8). */
async function tasksCommand(arg: string, ctx: DispatchCtx): Promise<void> {
	const manager = tasksFor(ctx.session.id);
	if (manager === undefined) {
		body.notice("no tasks here — this session has no task manager");
		return;
	}
	let list: TaskInfo[];
	try {
		list = manager.list();
	} catch (err) {
		body.notice(`tasks: ${(err as Error).message}`);
		return;
	}
	const show = (t: TaskInfo): void => {
		// the tasks round (owner, 2026-10-06): on a dock a task's output is a
		// sheet over the input (§8.16) — the newest lines a screen can hold
		// beside the composer; off one, the lines it always printed
		if (dock.active && ctx.input.openSheet !== undefined) {
			const lines = taskOutput(t, 12);
			ctx.input.openSheet((W) => taskOutputSheetRows(t, lines, W));
			return;
		}
		const lines = taskOutput(t);
		// Amendment 8: a lost task says why, before its output
		const why = lostReason(t);
		if (why !== undefined) bodyLog(`${t.id} — lost track: ${why}; it may still be running`);
		bodyLog(`${t.id} — ${t.agent !== undefined ? "its answer" : "its last output"}${lines.length === 0 ? ": nothing yet" : ""}`);
		for (const line of lines) bodyLog(`  ${line}`);
	};
	const stop = (t: TaskInfo): void => {
		body.notice(manager.stop(t.id, "person") ? `${t.id}: stop requested` : `${t.id}: nothing to stop (${taskStateLabel(t)})`);
	};
	const [verb, id] = arg.split(/\s+/);
	if (verb === "show" || verb === "stop") {
		const t = list.find((x) => x.id === id);
		if (t === undefined) body.notice(`no task ${id ?? ""} in this session`);
		else if (verb === "show") show(t);
		else stop(t);
		return;
	}
	if (arg !== "") {
		body.notice("usage: /tasks · /tasks show <id> · /tasks stop <id>");
		return;
	}
	if (list.length === 0) {
		body.notice("no tasks in this session");
		return;
	}
	if (!dock.active) {
		for (const t of list) {
			const r = taskRow(t);
			bodyLog(`${r.label}  ${r.note}`);
		}
		return;
	}
	const ask = (header: string, options: readonly PickOption[]): Promise<number | null> =>
		new Promise((resolve) => {
			ctx.input.panelAsk(namedPickView("tasks", { header, options }, ctx.isRunning() ? "❯ run paused" : "▸ tasks", "which task? (id) "), (v) => resolve(v.action === "picked" && "index" in v.result ? v.result.index : null));
		});
	const shown = list.slice(-20); // the newest twenty; /tasks show <id> reaches any
	const which = await ask(`tasks — ${list.length} in this session`, shown.map((t) => taskRow(t)));
	const task = which === null ? undefined : shown[which];
	if (task === undefined) return;
	const live = task.state.kind === "running" || task.state.kind === "starting";
	const actions = [task.agent !== undefined ? "show its answer" : "show its output", ...(live ? ["stop it"] : [])];
	const action = await ask(`${task.id} · ${taskStateLabel(task)} · ${taskRow(task).note}`, actions.map((label) => ({ label })));
	if (action === 0) show(task);
	else if (action === 1) stop(task);
}

/** /fork's rows: each finished run, newest first, by the person's message it answered and when it ended; the opened
 *  row shows the reply's first line under it (owner 2026-11-04: the person knows a turn by what they asked, and an
 *  "answered:" label over their own line read backwards). The card's id is the seq of the run's terminal, where
 *  SessionStore.fork cuts. */
export function replyCards(records: readonly StoreRecord[]): SessionCardView[] {
	const cards: SessionCardView[] = [];
	let asked = "";
	let reply = "";
	for (const { event: e, ts } of records) {
		if (e.type === "user_input" && e.source !== "system") {
			const content = Array.isArray(e.content) ? (e.content as { type?: string; text?: string }[]).filter((b) => !(b.type === "text" && (isForkNote(b.text ?? "") || isEnvironmentNote(b.text ?? "")))) : e.content;
			asked = (typeof content === "string" ? content : content.map((b) => (b.type === "text" ? (b.text ?? "") : "")).join(" ")).trim();
			reply = "";
		} else if (e.type === "tool_result") reply = "";
		else if (e.type === "text_delta") reply += e.text;
		else if (e.type === "terminal" && e.outcome.kind === "completed") {
			// the row is the person's own line; the reply's first line, inline code read as plain text, opens under it
			const first = (reply.split("\n").map((l) => l.trim()).find((l) => l !== "") ?? "(no reply text)").replace(/`([^`]*)`/g, "$1");
			const line = asked.split("\n").map((l) => l.trim()).find((l) => l !== "") ?? "(no message text)";
			cards.unshift({ id: String(e.seq), title: line, badge: "completed", turns: null, updatedAt: ts, uncertain: 0, asks: 0, outcome: null, detail: `└ ${first}` });
		}
	}
	return cards;
}
