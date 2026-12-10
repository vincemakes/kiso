/**
 * Cross-session History v1 (spec rev 0.1, § 14): project-scope recall over a
 * synthetic folder. Deterministic, no model, no real-session content.
 *
 * The folder: S1 decides (a port, a path, a rule, a tool-read value, a CJK
 * rule, a secret, a credential-file read, recall's own call), S2 revises the
 * port, F1 forks S1 and F2 forks F1, D1 is excluded by the host (the web's
 * deleted Work), S3 is the calling session (live). A second folder holds a
 * session the first may never read.
 *
 * The § 14.5 free gate, one reading per test: lexical-clue targets in the
 * top 10 (100%), fork duplicates 0, deleted or excluded hits 0, out-of-folder
 * ids refused, self-pollution 0, read-around exact, stale cache after an
 * append 0, secret-shaped evidence withheld with its count, scope omitted
 * equal to today. The paraphrase rows are measured and printed, never
 * asserted.
 */
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFauxProvider, type FauxTurn } from "@vincemakes/kiso-evals";
import type { Event } from "@vincemakes/kiso-core";
import { createAgent, SessionStore } from "../src/index.js";
import { readProfile } from "../src/profile.js";
import { RECALL_HEADER, RECALL_LIMITS, RECALL_PROJECT_HEADER, RECALL_PROJECT_PARAGRAPH, RECALL_PROJECT_SPEC, RECALL_SPEC, excludeRecall, recall, recallProject, recallTool, type RecallInput } from "../src/recall.js";
import { evidenceCachePath, projectSessions, rankProject, readSessionHistory, type ProjectHistoryHost } from "../src/project-history.js";

type Ev = Record<string, unknown>;
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 10, 1);

/** Built at run time so the tracked file carries no secret-shaped literal (check-secrets). */
const SECRET = ["sk", "proj", "Q7w2E9r4T1y6U3i8O5p0A2s7D4f9G1h6"].join("-");
const CJK_RULE = "\u53d1\u5e03\u524d\u5fc5\u987b\u5148\u8dd1\u5192\u70df\u6d4b\u8bd5"; // "run the smoke test before every release"
const CJK_TERM = "\u5192\u70df\u6d4b\u8bd5"; // "smoke test": a literal handle
const CJK_PARAPHRASE = "\u4e0a\u7ebf \u4e4b\u524d \u68c0\u67e5"; // "go-live before check": no shared literal

/** A log builder: seq in order, each line a second after the last. */
function session(start: number) {
	const events: Ev[] = [];
	const add = (e: Ev): number => {
		events.push({ ...e, seq: events.length });
		return events.length - 1;
	};
	let calls = 0;
	return {
		events,
		user: (content: string) => add({ type: "user_input", content }),
		say: (text: string) => {
			const s = add({ type: "text_delta", text });
			add({ type: "stop", reason: "end_turn" });
			return s;
		},
		tool: (name: string, input: unknown, content: string) => {
			const callId = `c${(calls += 1)}`;
			const call = add({ type: "tool_call_end", callId, name, input });
			add({ type: "stop", reason: "tool_use" });
			const result = add({ type: "tool_result", callId, invocationSeq: call, content, isError: false });
			return { call, result };
		},
		end: () => add({ type: "terminal", outcome: { kind: "completed" } }),
		lines: (from = 0) => events.slice(from).map((event, i) => `${JSON.stringify({ runId: "r", ts: start + (from + i) * 1000, event })}\n`).join(""),
	};
}

const write = (root: string, id: string, b: ReturnType<typeof session>): void => writeFileSync(join(root, `${id}.jsonl`), b.lines());

/** The fixture folder. Targets are `[session, seq]` with the content the item must carry. */
function project() {
	const root = mkdtempSync(join(tmpdir(), "kiso-project-history-"));
	const store = new SessionStore(root);

	const s1 = session(T0);
	const t = {} as Record<string, readonly [string, number]>;
	t.port = ["s1-decisions", s1.user("Set the staging port to 8443 and keep the codec in lib/vendor-q7/codec.ts.")];
	t.portSaid = ["s1-decisions", s1.say("Done: staging uses 8443; the codec lives in lib/vendor-q7/codec.ts.")];
	const s1Cut = s1.end();
	t.rule = ["s1-decisions", s1.user("Never squash the release branch; merge commits only.")];
	t.ruleSaid = ["s1-decisions", s1.say("Understood. Release history keeps its merge commits; nothing is rewritten.")];
	const limits = s1.tool("read_file", { path: "docs/limits.md" }, "rate limit: 120 requests per minute (quota-zeta)");
	t.toolValue = ["s1-decisions", limits.result];
	s1.say("Limits read.");
	t.cjk = ["s1-decisions", s1.user(CJK_RULE)];
	const s1Recall = s1.tool("recall", { query: "8443" }, `${RECALL_HEADER}\n\n#0 · user · authority=user\nSet the staging port to 8443`);
	const secretSeq = s1.user(`Use this key for the vendor API: ${SECRET}`);
	const cred = s1.tool("read_file", { path: ".aws/credentials" }, "[default]\nregion = us-east-1\nnote = staging 8443 vendor");
	s1.say("ok");
	s1.end();
	write(root, "s1-decisions", s1);

	const s2 = session(T0 + 4 * DAY);
	t.revision = ["s2-revision", s2.user("Change of plan: the staging port is now 9443, not 8443.")];
	t.revisionSaid = ["s2-revision", s2.say("Understood: staging moves to port 9443.")];
	s2.end();
	t.job = ["s2-revision", s2.user("Also rename the nightly job to orbit-sync.")];
	s2.say("Renamed.");
	s2.end();
	write(root, "s2-revision", s2);

	// F1 forks S1 after its first run; F2 forks F1 after F1's own first run (a chain, one edge each)
	const f1 = store.fork("s1-decisions", { afterSeq: s1Cut }).id;
	appendFileSync(
		join(root, `${f1}.jsonl`),
		[
			{ type: "user_input", content: "In this fork, try the heron codec." },
			{ type: "text_delta", text: "Trying heron." },
			{ type: "stop", reason: "end_turn" },
			{ type: "terminal", outcome: { kind: "completed" } },
		]
			.map((e, i) => `${JSON.stringify({ runId: "f", ts: T0 + 6 * DAY + i * 1000, event: { ...e, seq: s1Cut + 1 + i } })}\n`)
			.join(""),
	);
	const f1Cut = s1Cut + 4;
	const f2 = store.fork(f1, { afterSeq: f1Cut }).id;
	appendFileSync(join(root, `${f2}.jsonl`), `${JSON.stringify({ runId: "g", ts: T0 + 7 * DAY, event: { type: "user_input", content: "Second-level fork: add a benchmark named kestrel-3.", seq: f1Cut + 1 } })}\n`);

	const d1 = session(T0 + 8 * DAY);
	d1.user("The pelican-77 migration is cancelled; staging 8443 too.");
	write(root, "d1-deleted", d1);

	const s3 = session(T0 + 10 * DAY);
	s3.user("What did we decide about the staging port?");
	s3.tool("recall", { query: "8443", scope: "project" }, `${RECALL_PROJECT_HEADER}\n\n#0 · session=s1-decisions · 8443 squash quota-zeta`);
	write(root, "s3-caller", s3);
	const live = s3.events as unknown as Event[];

	const other = mkdtempSync(join(tmpdir(), "kiso-project-history-other-"));
	const o1 = session(T0);
	o1.user("Elsewhere: pelican-77 and staging 8443.");
	write(other, "o1-elsewhere", o1);

	const host = (exclude: readonly string[] = ["d1-deleted"], liveOf: (id: string) => readonly Event[] | undefined = (id) => (id === "s3-caller" ? live : undefined)): ProjectHistoryHost => ({
		store,
		live: liveOf,
		excludeFromProjectRecall: (id) => exclude.includes(id),
	});
	return { root, store, t, f1, f2, s1Cut, f1Cut, live, host, secretSeq, cred, s1Recall, other };
}

const hitsOf = (r: { content: string }) => [...r.content.matchAll(/^#(\d+) · session=([^ ]+) · /gm)].map((m) => [m[2]!, Number(m[1])] as const);
const statusOf = (header: string, r: { content: string }) => r.content.slice(header.length + 2).split("\n\n")[0]!;
const key = (h: readonly [string, number]) => `${h[0]}#${h[1]}`;
const ask = (p: ReturnType<typeof project>, input: RecallInput, h = p.host()) => recallProject(h, p.live, input);

describe("Cross-session History v1: the free gate (spec rev 0.1 § 14.5)", () => {
	it("B: every target with a lexical clue is in the top 10 (100%); the paraphrase rows are measured, not asserted", () => {
		const p = project();
		const gated: [string, string, readonly [string, number]][] = [
			["exact term", "squash", p.t.rule!],
			["exact term (CJK)", CJK_TERM, p.t.cjk!],
			["identifier / path", "lib/vendor-q7/codec.ts", p.t.port!],
			["value in a tool result", "quota-zeta", p.t.toolValue!],
			["the owner's words", '"merge commits only"', p.t.rule!],
			["a term in an assistant paraphrase", '"release history"', p.t.ruleSaid!],
			["a revised value", "9443", p.t.revision!],
			["an identifier in a later session", "orbit-sync", p.t.job!],
		];
		const measured: [string, string, readonly [string, number]][] = [
			["English paraphrase", "deployment gateway number", p.t.port!],
			["Chinese paraphrase", CJK_PARAPHRASE, p.t.cjk!],
		];
		const rank = (q: string, target: readonly [string, number]) => {
			const got = hitsOf(ask(p, { query: q, scope: "project" })).map(key);
			const at = got.indexOf(key(target));
			return at < 0 ? "miss" : `rank ${at + 1}`;
		};
		const rows = [...gated.map(([kind, q, target]) => ({ kind, q, gated: true, result: rank(q, target) })), ...measured.map(([kind, q, target]) => ({ kind, q, gated: false, result: rank(q, target) }))];
		console.log(`[14.5 B] cross-session retrieval from s3-caller, top 10:\n${rows.map((r) => `  ${r.gated ? "gated   " : "measured"}  ${r.kind.padEnd(34)} ${r.result}`).join("\n")}`);
		const hit = rows.filter((r) => r.gated && r.result !== "miss").length;
		expect(hit / gated.length).toBe(1);
	});

	it("C: an old and a new decision both come back with their session, title and date, in the § 6 order, under the project header", () => {
		const p = project();
		const r = ask(p, { query: "staging port", scope: "project" });
		expect(r.content.startsWith(RECALL_PROJECT_HEADER)).toBe(true);
		expect(RECALL_PROJECT_HEADER).toContain("a later session may have changed any decision");
		const got = hitsOf(r).map(key);
		// equal scores (both user, both terms): the more recent session first; the caller's own question is newest of all
		expect(got.slice(0, 3)).toEqual(["s3-caller#0", key(p.t.revision!), key(p.t.port!)]);
		expect(r.content).toContain(`#${p.t.revision![1]} · session=s2-revision · "Change of plan: the staging port is now 9443, not 8443." · 2026-11-05 · user · authority=user · matched 2/2`);
		// finding #45: the title is the shared cut — a word boundary and "…", never a halved word ("lib/vendo")
		expect(r.content).toContain(`#${p.t.port![1]} · session=s1-decisions · "Set the staging port to 8443 and keep the codec in\u2026" · 2026-11-01 · user · authority=user · matched 2/2`);
		// no claim of current truth
		expect(r.content).not.toMatch(/current decision|in force|supersed/i);
	});

	it("D: a hit on an assistant paraphrase in S2, read around with session and seq, reaches the owner's line in S2", () => {
		const p = project();
		const top = hitsOf(ask(p, { query: '"staging moves"', scope: "project" }))[0]!;
		expect(top).toEqual(p.t.revisionSaid);
		const r = ask(p, { session: top[0], seq: top[1], before: 1 });
		expect(r.content.startsWith(RECALL_PROJECT_HEADER)).toBe(true);
		expect(statusOf(RECALL_PROJECT_HEADER, r)).toContain(`Re-read #${top[1]} in session s2-revision: 1 before, 0 after`);
		expect(r.content).toContain(`#${p.t.revision![1]} · user · authority=user\nChange of plan: the staging port is now 9443, not 8443.`);
	});

	it("read-around reaches the exact session and seq for every target (100%)", () => {
		const p = project();
		const contents = new Map<string, string>();
		for (const id of ["s1-decisions", "s2-revision"]) {
			for (const line of readFileSync(join(p.root, `${id}.jsonl`), "utf8").trim().split("\n")) {
				const e = JSON.parse(line).event as { seq: number; content?: string; text?: string };
				contents.set(`${id}#${e.seq}`, e.content ?? e.text ?? "");
			}
		}
		const targets = Object.values(p.t);
		let exact = 0;
		for (const [id, seq] of targets) {
			const r = ask(p, { session: id, seq });
			const first = r.content.split("\n\n")[2] ?? "";
			if (first.startsWith(`#${seq} · `) && first.endsWith(`\n${contents.get(`${id}#${seq}`)}`)) exact += 1;
		}
		expect(exact).toBe(targets.length);
	});

	it("fork duplicates 0: a fork's copied prefix is dropped while its parent is searchable, per edge of a chain; kept when the parent is excluded", () => {
		const p = project();
		const forkHit = (h: readonly [string, number]) => (h[0] === p.f1 && h[1] <= p.s1Cut) || (h[0] === p.f2 && h[1] <= p.f1Cut);
		const all = (exclude?: readonly string[]) => {
			const out: (readonly [string, number])[] = [];
			for (const q of ["8443", "lib/vendor-q7/codec.ts", "staging", "heron", "codec"]) out.push(...hitsOf(ask(p, { query: q, scope: "project", limit: 20 }, p.host(exclude))));
			return out;
		};
		expect(all().filter(forkHit)).toEqual([]);
		// equal content in two sessions is never deduped by content: only lineage counts
		expect(hitsOf(ask(p, { query: "heron", scope: "project" })).map(key)).toEqual([`${p.f1}#${p.s1Cut + 1}`, `${p.f1}#${p.s1Cut + 2}`]);
		// S1 excluded: F1's copy is the only evidence and stays; F2's copy of F1 still drops (its own edge)
		const noParent = all(["d1-deleted", "s1-decisions"]);
		expect(noParent.map(key)).toContain(`${p.f1}#${p.t.port![1]}`);
		expect(noParent.filter((h) => h[0] === p.f2 && h[1] <= p.f1Cut)).toEqual([]);
		expect(noParent.filter((h) => h[0] === "s1-decisions")).toEqual([]);
	});

	it("fork dedupe cuts only against a parent actually read: a parent whose log is corrupt leaves the fork's prefix searchable", () => {
		for (const warm of [false, true]) {
			const p = project();
			if (warm) ask(p, { query: "staging", scope: "project" }); // caches built first: the corruption must still win
			const path = join(p.root, "s1-decisions.jsonl");
			const lines = readFileSync(path, "utf8").split("\n");
			lines[1] = "{not a record";
			writeFileSync(path, lines.join("\n"));
			const r = ask(p, { query: "lib/vendor-q7/codec.ts", scope: "project", limit: 20 });
			const got = hitsOf(r).map(key);
			// S1 is listed but unreadable: F1's copied prefix is the only evidence and stays; F2 still drops its copy of F1
			expect(got).toContain(`${p.f1}#${p.t.port![1]}`);
			expect(got).toContain(`${p.f1}#${p.t.portSaid![1]}`);
			expect(got.filter((k) => k.startsWith("s1-decisions#") || k.startsWith(`${p.f2}#`))).toEqual([]);
			expect(statusOf(RECALL_PROJECT_HEADER, r)).toContain("1 session could not be read and was skipped.");
		}
	});

	it("deleted or excluded sessions: 0 hits, and reading one is refused exactly like an id that does not exist", () => {
		const p = project();
		expect(projectSessions(p.host())).not.toContain("d1-deleted");
		const r = ask(p, { query: "pelican-77", scope: "project" });
		expect(hitsOf(r)).toEqual([]);
		expect(statusOf(RECALL_PROJECT_HEADER, r)).toMatch(/^No record across \d+ sessions of this project contains any term of "pelican-77" \(total 0\)/);
		const refusal = (id: string) => statusOf(RECALL_PROJECT_HEADER, ask(p, { session: id, seq: 0 })).replace(`"${id}" `, "");
		expect(refusal("d1-deleted")).toBe(refusal("no-such-session"));
		expect(ask(p, { session: "d1-deleted", query: "pelican-77" }).content).not.toContain("pelican");
	});

	it("out-of-folder ids are refused (100%), without saying whether they exist elsewhere", () => {
		const p = project();
		// the other folder by its name (basename: a Windows path does not split on "/"), and the absolute path itself
		const ids = ["o1-elsewhere", `../${basename(p.other)}/o1-elsewhere`, join(p.other, "o1-elsewhere"), "no-such-session", "", "a/b", "x".repeat(140), 42 as unknown as string];
		const texts = ids.map((id) => statusOf(RECALL_PROJECT_HEADER, ask(p, { session: id, seq: 0 })));
		for (const s of texts) expect(s).toMatch(/^Refused: there is no session .*in this project's history to read\./);
		// the id as the refusal quotes it: raw, cut to 100 characters with "…" (recall.ts `echo`); an absolute path can be longer
		const quoted = (id: string) => `"${id.length <= 100 ? id : `${id.slice(0, 99)}…`}" `;
		const template = (s: string, id: unknown) => (typeof id === "string" ? s.replace(quoted(id), "") : s);
		expect(new Set(texts.map((s, i) => template(s, ids[i]))).size).toBe(1);
		expect(ask(p, { session: "o1-elsewhere", query: "pelican-77" }).content).not.toContain("Elsewhere");
	});

	it("self-pollution 0: recall's own calls and results, in the caller and in past sessions, are never candidates", () => {
		const p = project();
		for (const q of ["8443", "recall", "squash", "quota-zeta", "session"]) {
			const r = rankProject(p.host(), { query: q, limit: 20, sessions: projectSessions(p.host()), searchable: new Set(projectSessions(p.host())), dedupe: true, exclude: excludeRecall });
			expect(r.hits.filter((h) => h.evidence.provenance.tool === "recall")).toEqual([]);
		}
		expect(ask(p, { query: "recall", scope: "project", limit: 20 }).content).not.toMatch(/\(recall\)/);
		// recall's own seq carries nothing searchable in a past session either
		expect(statusOf(RECALL_PROJECT_HEADER, ask(p, { session: "s1-decisions", seq: p.s1Recall.result }))).toMatch(/carries no searchable evidence/);
	});

	it("stale cache after an append: 0; the cache is rebuilt on a mismatch, read when it matches, and safe to delete", () => {
		const p = project();
		const h = p.host();
		const before = ask(p, { query: "staging", scope: "project" }).content;
		for (const id of ["s1-decisions", "s2-revision", p.f1, p.f2]) expect(existsSync(evidenceCachePath(p.root, id))).toBe(true);
		expect(existsSync(evidenceCachePath(p.root, "d1-deleted"))).toBe(false); // excluded: never read, never cached
		expect(existsSync(evidenceCachePath(p.root, "s3-caller"))).toBe(false); // live: read from memory
		expect(readSessionHistory(h, "s2-revision", excludeRecall)!.from).toBe("cache");
		expect(readSessionHistory(h, "s3-caller", excludeRecall)!.from).toBe("live");
		expect(ask(p, { query: "staging", scope: "project" }).content).toBe(before);

		// an append: the next query sees it
		const next = readFileSync(join(p.root, "s2-revision.jsonl"), "utf8").trim().split("\n").length;
		appendFileSync(join(p.root, "s2-revision.jsonl"), `${JSON.stringify({ runId: "r2", ts: T0 + 9 * DAY, event: { type: "user_input", content: "One more: the albatross-5 flag ships off.", seq: next } })}\n`);
		expect(hitsOf(ask(p, { query: "albatross-5", scope: "project" }))).toEqual([["s2-revision", next]]);
		expect(readSessionHistory(h, "s2-revision", excludeRecall)!.from).toBe("cache");
		// a torn tail is not committed: not read, and its arrival later is
		appendFileSync(join(p.root, "s2-revision.jsonl"), `${JSON.stringify({ runId: "r2", ts: T0 + 9 * DAY + 1, event: { type: "user_input", content: "torn ibis-9", seq: next + 1 } })}`);
		expect(hitsOf(ask(p, { query: "ibis-9", scope: "project" }))).toEqual([]);
		appendFileSync(join(p.root, "s2-revision.jsonl"), "\n");
		expect(hitsOf(ask(p, { query: "ibis-9", scope: "project" }))).toEqual([["s2-revision", next + 1]]);

		// deleted or corrupted: rebuilt, same answer
		const now = ask(p, { query: "staging", scope: "project" }).content;
		rmSync(join(p.root, "history"), { recursive: true, force: true });
		expect(ask(p, { query: "staging", scope: "project" }).content).toBe(now);
		writeFileSync(evidenceCachePath(p.root, "s1-decisions"), "{not json\n");
		expect(ask(p, { query: "staging", scope: "project" }).content).toBe(now);
		expect(readSessionHistory(h, "s1-decisions", excludeRecall)!.from).toBe("cache");
		// a session open in this agent whose log on disk is ahead of it is read from disk
		const stale = (id: string) => (id === "s2-revision" ? ([] as Event[]) : id === "s3-caller" ? p.live : undefined);
		expect(readSessionHistory(p.host(["d1-deleted"], stale), "s2-revision", excludeRecall)!.from).toBe("cache");
	});

	it("secret-shaped evidence: 0 in project results, the count on the status line, no secret text in the cache", () => {
		const p = project();
		const r = ask(p, { query: "vendor", scope: "project", limit: 20 });
		expect(r.content).not.toContain(SECRET);
		expect(hitsOf(r).map(key)).not.toContain(`s1-decisions#${p.secretSeq}`);
		expect(statusOf(RECALL_PROJECT_HEADER, r)).toContain("2 records were withheld because they may contain a credential.");
		// a credential file's read is withheld even when its text has no named shape; the call itself stays
		const port = ask(p, { query: "us-east-1", scope: "project" });
		expect(hitsOf(port)).toEqual([]);
		expect(hitsOf(ask(p, { query: ".aws/credentials", scope: "project" })).map(key)).toEqual([`s1-decisions#${p.cred.call}`]);
		// re-reading around it never shows it, and says how many were held back
		const around = ask(p, { session: "s1-decisions", seq: p.cred.call, before: 2, after: 2 });
		expect(around.content).not.toContain(SECRET);
		expect(around.content).not.toContain("us-east-1");
		expect(statusOf(RECALL_PROJECT_HEADER, around)).toContain("2 records were withheld because they may contain a credential. They are not neighbours.");
		for (const f of readdirSync(join(p.root, "history"))) expect(readFileSync(join(p.root, "history", f), "utf8")).not.toContain(SECRET);
		// session scope is unchanged (§ 14.3): the caller's own history is not filtered
		const own = session(T0);
		own.user(`my key ${SECRET}`);
		expect(recall(own.events as unknown as Event[], { query: "key" }).content).toContain(SECRET);
	});

	it("scope omitted (or \"session\") equals today, byte for byte, for every form", () => {
		const p = project();
		const inputs: RecallInput[] = [{ query: "staging" }, { query: "recall" }, { seq: 0, after: 2 }, { seq: 1, query: "x", limit: 3 }, { query: "x", limit: 0 }, { before: 99, seq: 0 }, {}, { query: '  ""  ' }];
		for (const input of inputs) {
			expect(ask(p, input)).toEqual(recall(p.live, input));
			expect(ask(p, { ...input, scope: "session" })).toEqual(recall(p.live, { ...input, scope: "session" }));
		}
	});

	it("§ 14.4: the refused combinations, each with its reason", () => {
		const p = project();
		const s = (input: RecallInput) => {
			const r = ask(p, input);
			return r.content.slice(r.content.indexOf("\n\n") + 2).split("\n\n")[0]!;
		};
		expect(s({ scope: "project", session: "s1-decisions", query: "x" })).toMatch(/^Refused: scope "project" and session do not combine/);
		expect(s({ session: "s1-decisions" })).toMatch(/^Refused: session needs seq .* or query/);
		expect(s({ scope: "project", seq: 3 })).toMatch(/^Refused: scope "project" searches; it does not re-read/);
		expect(s({ scope: "project" })).toMatch(/^Refused: nothing to look up/);
		expect(s({ scope: "everything" as "project", query: "x" })).toMatch(/^Refused: scope must be "session"/);
		expect(s({ scope: "project", query: "x", limit: 21 })).toMatch(/^Refused: limit must be an integer from 1 to 20/);
		// session + query searches that one session only
		const one = ask(p, { session: "s2-revision", query: "staging" });
		expect(new Set(hitsOf(one).map((h) => h[0]))).toEqual(new Set(["s2-revision"]));
		expect(statusOf(RECALL_PROJECT_HEADER, one)).toMatch(/^Search "staging" in session s2-revision: 2 records contain/);
	});

	it("today's limits hold in project scope: 10 by default, 20 at most, at most 8,000 chars", () => {
		const p = project();
		const long = session(T0 + 2 * DAY);
		for (let i = 0; i < 30; i += 1) long.user(`${"lorem ".repeat(80)} needle-${i} ${"ipsum ".repeat(80)}`);
		write(p.root, "s0-long", long);
		const ten = ask(p, { query: "needle", scope: "project" });
		expect(hitsOf(ten)).toHaveLength(10);
		const twenty = ask(p, { query: "needle", scope: "project", limit: 20 });
		expect(twenty.content.length).toBeLessThanOrEqual(RECALL_LIMITS.callChars);
		expect(statusOf(RECALL_PROJECT_HEADER, twenty)).toMatch(/lowest-ranked of the first 20 were dropped to fit 8,000 chars/);
	});
});

const say = (t: string): FauxTurn => ({ events: [{ type: "text_delta", text: t }, { type: "stop", reason: "end_turn" }] });
const call = (callId: string, input: unknown): FauxTurn => ({ events: [{ type: "tool_call_end", callId, name: "recall", input }, { type: "stop", reason: "tool_use" }] }) as FauxTurn;

describe("Cross-session History v1: the host opt-in", () => {
	it("the spec changes only with project on: one paragraph and the scope and session parameters", () => {
		expect(RECALL_PROJECT_SPEC.description).toBe(`${RECALL_SPEC.description}\n\n${RECALL_PROJECT_PARAGRAPH}`);
		const { scope, session: s, ...rest } = RECALL_PROJECT_SPEC.parameters.properties;
		expect(rest).toEqual(RECALL_SPEC.parameters.properties);
		expect(scope.enum).toEqual(["session", "project"]);
		expect(s.type).toBe("string");
		const off = recallTool(() => []);
		expect({ name: off.name, description: off.description, parameters: off.parameters }).toEqual(RECALL_SPEC);
	});

	it("an agent with { project: true } searches the folder from the first request, its predicate honoured; { project: false } is today's tool and refuses project calls", async () => {
		const p = project();
		const agent = createAgent({
			model: "m",
			store: p.store,
			tools: [],
			recall: { project: true, excludeFromProjectRecall: (id) => id === "d1-deleted" },
			adapter: createFauxProvider([call("r1", { query: "9443", scope: "project" }), call("r2", { query: "pelican-77", scope: "project" }), call("r3", { session: "s2-revision", seq: 0 }), say("done")]),
		});
		const s = await agent.session({ id: "s4-agent" });
		for await (const ev of s.run("find the staging port decision")) void ev;
		const results = s.log.all.filter((e) => e.type === "tool_result") as { content: string; isError: boolean }[];
		expect(results.map((r) => r.isError)).toEqual([false, false, false]);
		expect(results[0]!.content).toContain(`#${p.t.revision![1]} · session=s2-revision · `);
		expect(results[1]!.content).toContain('contains any term of "pelican-77" (total 0)');
		expect(results[2]!.content).toContain("Change of plan: the staging port is now 9443");
		const profile = readProfile(p.root, "s4-agent");
		expect(profile.kind === "ok" && profile.profile.tools.find((t) => t.name === "recall")).toBeTruthy();
		await agent.close();

		const offStore = new SessionStore(mkdtempSync(join(tmpdir(), "kiso-project-off-")));
		const off = createAgent({ model: "m", store: offStore, tools: [], recall: { project: false }, adapter: createFauxProvider([call("x1", { query: "hi", scope: "project" }), call("x2", { query: "hi" }), say("ok")]) });
		const o = await off.session({ id: "off" });
		for await (const ev of o.run("hi there")) void ev;
		const [refused, today] = o.log.all.filter((e) => e.type === "tool_result") as { content: string }[];
		// the loop's schema check refuses the unknown argument before the tool runs, exactly as today
		expect(refused!.content).toContain('must NOT have additional properties: "scope"');
		// and the tool itself, called directly, refuses with the reason
		const direct = await recallTool(() => o.log.all).execute({ query: "hi", scope: "project" }, { sessionId: "off" } as never);
		expect(direct.content).toContain('Refused: this host searches this session\'s history only; scope "project" and session are not enabled here.');
		expect(today!.content).toContain("#0 · user · authority=user · matched 1/1\nhi there");
		// the recorded tool entries: { project: false } and true are the same tool
		const trueStore = new SessionStore(mkdtempSync(join(tmpdir(), "kiso-project-true-")));
		const on = createAgent({ model: "m", store: trueStore, tools: [], recall: true, adapter: createFauxProvider([say("ok")]) });
		const t = await on.session({ id: "t" });
		for await (const ev of t.run("hi")) void ev;
		const entry = (root: string, id: string) => {
			const pr = readProfile(root, id);
			return pr.kind === "ok" ? pr.profile.tools.find((x) => x.name === "recall") : undefined;
		};
		expect(entry(offStore.root, "off")).toEqual(entry(trueStore.root, "t"));
		expect(entry(p.root, "s4-agent")).not.toEqual(entry(trueStore.root, "t"));
		await off.close();
		await on.close();
	});
});
