/**
 * ADR-0055 Amendment 1 (A1b) — the in-run compaction policy, as data and
 * pure decisions. The kernel only asks, before every request, what to
 * append (LoopConfig.compact); this module answers the WHEN, and the
 * session supplies the summary itself (session.ts compactionPoint).
 *
 * Amendment 4: there is ONE trigger. It stands where the person put it
 * (Auto, Max, or a number of their own) and fires at the next settled round.
 * Auto's 400K is the owner's ruling, not a measurement, and the ADR says so;
 * the prune's break-even is arithmetic on one price table.
 */
import { DO_NOT_COMPACT, MICROCOMPACTABLE, type Event } from "@vincemakes/kiso-core";
import type { ModelCapabilities } from "./provider/metadata.js";
import { estimateEventTokens } from "./summarize.js";

/** Where the person wants compaction: kiso's own choice for the model, the
 *  model's limit, or a number of tokens. The number is kept as typed; what is
 *  in force for a model is `compactionFor(…).trigger`. */
export type CompactAt = "auto" | "max" | number;

/** Auto's ceiling, and the least a person can ask for (both, or half the
 *  window when that is less). */
export const AUTO_COMPACT_AT = 400_000;
export const LEAST_COMPACT_AT = 100_000;

/** What compaction works with for one window, in tokens. */
export interface Compaction {
	/** the number in force: past it, the next settled round compacts */
	readonly trigger: number;
	readonly auto: number;
	/** the latest a request can still fit, and the line of the overflow belt */
	readonly max: number;
	/** the least a person can ask for */
	readonly min: number;
	/** the growth that has to come before compaction is tried again */
	readonly step: number;
	/** the raw tail a compaction keeps */
	readonly tail: number;
}

/** ADR-0055 Amendment 2 (decision 4): the output an endpoint may grant when
 *  neither kiso nor the registry states one. kiso sends no `max_tokens`
 *  where it sends none today, so the endpoint's own default applies — and
 *  the one default observed is 131,072 (the op gateway's refusal on
 *  2026-09-22: "you requested 131072 output tokens" with no max_tokens
 *  sent). Reserving 32K there put Max 99K too high. */
export const UNKNOWN_MAX_OUTPUT = 131_072;

/** The reserve under Max: what the request asks for when kiso sends a
 *  `max_tokens`, else the reserve set from a probe of the served endpoint,
 *  else its registered max output, else UNKNOWN_MAX_OUTPUT — never below the
 *  summary budget. `row` is the model's row at that endpoint. */
export function outputReserve(maxTokens: number | undefined, row: Pick<ModelCapabilities, "maxOutputTokens" | "outputReserve"> | undefined, floor: number): number {
	return Math.max(maxTokens ?? row?.outputReserve?.tokens ?? row?.maxOutputTokens ?? UNKNOWN_MAX_OUTPUT, floor);
}

/** The margin Max keeps under the endpoint's own arithmetic: the context is
 *  partly an estimate, and it was once seen 13% low. */
const MAX_MARGIN = 32_000;

/**
 * Amendment 4: the numbers for one window. Max is the window less what the
 * endpoint reserves for the answer, less the margin, never below half the
 * window (a small window with no output on record would go negative). Auto is
 * the smallest of 400K, half the window and Max; Max is never below half, so
 * it needs no third term.
 */
export function compactionFor(windowTokens: number, reserve: number, at: CompactAt = "auto"): Compaction {
	const half = 0.5 * windowTokens;
	const max = Math.max(half, windowTokens - reserve - Math.min(MAX_MARGIN, 0.05 * windowTokens));
	const auto = Math.min(AUTO_COMPACT_AT, half);
	const min = Math.min(LEAST_COMPACT_AT, half);
	const trigger = at === "auto" ? auto : at === "max" ? max : Math.min(max, Math.max(min, at));
	return { trigger, auto, max, min, step: 0.05 * windowTokens, tail: Math.min(0.1 * windowTokens, 100_000) };
}

/**
 * The test runners, matched on a command's first words once leading
 * `VAR=value` assignments and the plain wrappers are stripped. Amendment 4
 * ended the phase detector that read them; the table stays for the published
 * `runsACheck`.
 */
export const TEST_RUNNERS: readonly string[] = [
	"npm test", "npm run test", "pnpm test", "yarn test", "bun test", "npx vitest", "npx jest", "npx mocha", "node --test",
	"pytest", "python -m pytest", "go test", "cargo test", "make test", "mvn test", "gradle test", "dotnet test", "rspec",
	"phpunit", "mix test", "swift test",
];
const WRAPPERS = new Set(["env", "time", "nice", "nohup", "command", "exec", "sudo"]);

/** Whether one shell command line runs a check: any `&&`/`;`/`|` segment
 *  whose leading words, past assignments and wrappers, start a runner.
 *  @deprecated Nothing in kiso asks this since ADR-0055 Amendment 4; it stays
 *  exported for the hosts that import it. */
export function runsACheck(command: string, extra: readonly string[] = []): boolean {
	const runners = [...extra, ...TEST_RUNNERS];
	return command.split(/&&|\|\||;|\|/).some((segment) => {
		const words = segment.trim().split(/\s+/);
		while (words.length > 0 && (WRAPPERS.has(words[0]!) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0]!))) words.shift();
		if (words[0] === "timeout") words.splice(0, 2);
		const line = words.join(" ");
		return runners.some((r) => line === r || line.startsWith(`${r} `));
	});
}

/** The default number of the newest compactable results a prune keeps. */
export const KEEP_COMPACTABLE_RESULTS = 4;

/**
 * The prune primitive's boundary (moved unchanged from the kernel, where
 * the standing trigger that used it was removed — A4): drawn by
 * compactable-result recentness, never user turns. The newest
 * `keepResults` still-visible compactable results stay; the boundary is
 * the (K+1)th-newest. A do-not-compact result is uncountable, exactly as
 * the projection refuses to clear it. Undefined when nothing would clear.
 */
export function microcompactBoundarySeq(events: readonly Event[], keepResults: number = KEEP_COMPACTABLE_RESULTS): number | undefined {
	const callName = new Map<string, string>();
	let lastCleared = -1;
	for (const ev of events) {
		if (ev.type === "tool_call_end") callName.set(ev.callId, ev.name);
		if (ev.type === "microcompacted" && ev.beforeSeq > lastCleared) lastCleared = ev.beforeSeq;
	}
	const visible: number[] = [];
	for (const ev of events) {
		if (ev.type !== "tool_result" || ev.seq <= lastCleared) continue;
		const name = callName.get(ev.callId);
		if (name !== undefined && MICROCOMPACTABLE.has(name) && !(ev.tags ?? []).includes(DO_NOT_COMPACT)) visible.push(ev.seq);
	}
	if (visible.length <= keepResults) return undefined;
	return visible[visible.length - keepResults - 1]!;
}

/** A4(c): the requests a run is assumed to have left when nothing better
 *  is known — a stated position, not a prediction. */
export const REQUESTS_ASSUMED_LEFT = 50;

/**
 * A4(c) — a prune that drops `dropped` tokens and re-sends `keptAfter`
 * tokens cold (everything after the first cleared result) pays only if at
 * least `factor · keptAfter / dropped` requests follow. `factor` is
 * (miss − hit) / hit from the model's price table: 49 at DeepSeek V4.1
 * Flash off-peak (0.15 and 0.003 per million, 2026-09-19).
 */
export function pruneBreaksEven(dropped: number, keptAfter: number, factor: number, requestsLeft: number = REQUESTS_ASSUMED_LEFT): boolean {
	if (dropped <= 0) return false;
	return requestsLeft >= (factor * keptAfter) / dropped;
}

/** The factor for a price table: (miss − hit) / hit, or 49 (the DeepSeek
 *  V4.1 Flash off-peak figure) when the table cannot say. */
export function breakEvenFactor(missPerMillion: number | undefined, hitPerMillion: number | undefined): number {
	if (missPerMillion === undefined || hitPerMillion === undefined || hitPerMillion <= 0) return 49;
	return (missPerMillion - hitPerMillion) / hitPerMillion;
}

/**
 * A4(b) with its (c) guard — the prune at an overflow, only where it pays. D is
 * what the clear drops (the clearable results up to the boundary), S what
 * is re-sent cold (everything from the first cleared result on, minus D).
 * Undefined: nothing to clear, or too few requests left to earn it back.
 */
export function guardedPruneSeq(events: readonly Event[], factor: number, requestsLeft: number = REQUESTS_ASSUMED_LEFT, keepResults: number = KEEP_COMPACTABLE_RESULTS): number | undefined {
	const beforeSeq = microcompactBoundarySeq(events, keepResults);
	if (beforeSeq === undefined) return undefined;
	const callName = new Map<string, string>();
	let lastCleared = -1;
	for (const ev of events) {
		if (ev.type === "tool_call_end") callName.set(ev.callId, ev.name);
		if (ev.type === "microcompacted" && ev.beforeSeq > lastCleared) lastCleared = ev.beforeSeq;
	}
	let dropped = 0;
	let first: number | undefined;
	for (const ev of events) {
		if (ev.type !== "tool_result" || ev.seq <= lastCleared || ev.seq > beforeSeq) continue;
		const name = callName.get(ev.callId);
		if (name === undefined || !MICROCOMPACTABLE.has(name) || (ev.tags ?? []).includes(DO_NOT_COMPACT)) continue;
		dropped += estimateEventTokens(ev);
		first ??= ev.seq;
	}
	if (first === undefined) return undefined;
	let after = 0;
	for (const ev of events) if (ev.seq >= first) after += estimateEventTokens(ev);
	return pruneBreaksEven(dropped, after - dropped, factor, requestsLeft) ? beforeSeq : undefined;
}
