// The Workbench's Outputs are the things a conversation made for a person: a file one of its calls brought into being, or a picture a
// tool returned. A file it only edited is in Changes alone; a picture read back is not made. One rule feeds Outputs, Start and the rail.
import { mkdtempSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { artifactsOf } from "../apps/web/src/main/artifacts.js";
import { madeIn, oursOf, outputsOf } from "../apps/web/src/renderer/rail/derive.js";
import type { State, Step } from "../apps/web/src/renderer/state/model.js";
import type { ArtifactRef } from "../apps/web/src/shared/frames.js";

const art = (callId: string, uri: string, born = false): ArtifactRef => ({ id: `${callId}:0`, workId: "w", callId, kind: uri.endsWith(".png") || uri.startsWith("log:") ? "image" : "doc", uri, ...(born ? { born: true as const } : {}) });
let seq = 0;
const step = (name: string, artifacts: readonly ArtifactRef[], at: number): Step => ({
	kind: "step", id: `s${(seq += 1)}`, seq, callId: artifacts[0]?.callId ?? `c${seq}`, name, input: {}, status: "done", startedAt: at, endedAt: at, error: null, taskId: null,
	output: { seq, callId: artifacts[0]?.callId ?? `c${seq}`, isError: false, head: [], lines: 1, bytes: 1, truncated: false, artifacts },
});
const stateOf = (...turns: (readonly Step[])[]): State => ({ turns: turns.map((items) => ({ items })) }) as unknown as State;

describe("outputsOf", () => {
	it("lists what a call created and pictures a tool returned, newest first, and not what was only edited or read", () => {
		const state = stateOf(
			[step("write_file", [art("c1", "file:report.md", true)], 1), step("edit_file", [art("c2", "file:README.md")], 2), step("read_file", [art("c3", "log:3/0")], 3)],
			[step("shell", [art("c4", "file:chart.png", true), art("c4", "file:old.pdf")], 4), step("screenshot", [art("c5", "log:5/0")], 5)],
		);
		expect(outputsOf(state).map((o) => o.focus)).toEqual(["log:w/5/0", "chart.png", "report.md"]);
	});
	it("keeps a file the conversation created and later edited, at its latest step", () => {
		const state = stateOf([step("write_file", [art("c1", "file:page.html", true)], 1)], [step("edit_file", [art("c2", "file:page.html")], 9)]);
		expect(outputsOf(state).map((o) => [o.focus, o.at])).toEqual([["page.html", 9]]);
	});
});

describe("the browser's own pictures (finding W5)", () => {
	// a look at a page and an act on it return a picture of the page: the model's way to see, no finished product
	const looked = (): State => stateOf([step("browser", [art("c1", "log:1/0")], 1), step("browser", [art("c2", "log:2/0")], 2), step("shell", [art("c3", "file:shot.png", true)], 3), step("write_file", [art("c4", "file:site.png", true)], 4)]);
	it("are not outputs: not in Outputs, the Start page or the rail (outputsOf), nor under the answer (madeIn)", () => {
		const state = looked();
		expect(outputsOf(state).map((o) => o.focus)).toEqual(["site.png", "shot.png"]);
		expect(state.turns.map((turn) => madeIn(turn, oursOf(state.turns)).map((a) => a.uri))).toEqual([["file:shot.png", "file:site.png"]]);
	});
	it("while a picture the model saved itself, with a command or a write, still is one", () => {
		expect([...oursOf(looked().turns)]).toEqual(["shot.png", "site.png"]);
	});
	it("and so are the pictures `computer` took of an app, even one with no look to say so", () => {
		const state = stateOf([step("computer", [art("c1", "log:1/0")], 1), step("write_file", [art("c2", "file:notes.md", true)], 2)]);
		expect(outputsOf(state).map((o) => o.focus)).toEqual(["notes.md"]);
		expect(state.turns.map((turn) => madeIn(turn, oursOf(state.turns)).map((a) => a.uri))).toEqual([["file:notes.md"]]);
	});
});

describe("an answer's chips", () => {
	const chips = (state: State): string[][] => state.turns.map((turn) => madeIn(turn, oursOf(state.turns)).map((a) => a.uri));
	it("list what the turn made by the Outputs rule, not what it only edited or read", () => {
		const state = stateOf([step("write_file", [art("c1", "file:report.md", true)], 1), step("edit_file", [art("c2", "file:README.md")], 2), step("read_file", [art("c3", "log:3/0")], 3), step("screenshot", [art("c4", "log:4/0")], 4)]);
		expect(chips(state)).toEqual([["file:report.md", "log:4/0"]]);
	});
	it("show a file made in one turn and edited in a later one under both, and leave a turn with none empty", () => {
		const state = stateOf([step("write_file", [art("c1", "file:page.html", true)], 1)], [step("edit_file", [art("c2", "file:notes.md")], 2)], [step("edit_file", [art("c3", "file:page.html")], 3)]);
		expect(chips(state)).toEqual([["file:page.html"], [], ["file:page.html"]]);
	});
	it("show no file from an old conversation that never said what it created, and still its pictures", () => {
		const state = stateOf([step("write_file", [art("c1", "file:old.md")], 1), step("shell", [art("c2", "log:2/0")], 2)]);
		expect(chips(state)).toEqual([["log:2/0"]]);
	});
});

describe("the host's artifacts", () => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "kiso-out-")));
	const result = (callId: string, tags?: string[]) => ({ type: "tool_result" as const, seq: 1, callId, isError: false, content: "ok", ...(tags === undefined ? {} : { tags }) });
	it("marks a write that created its file, and not a rewrite or an edit", () => {
		writeFileSync(join(root, "new.md"), "x");
		const born = (callId: string, name: string, tags?: string[], input: Record<string, unknown> = { path: "new.md" }) => artifactsOf(result(callId, tags), "w", { name, input, startedAt: null }, root, root)[0]?.born;
		expect(born("a", "write_file", ["created"])).toBe(true);
		expect(born("b", "write_file", undefined, { path: "new.md", expectedRevision: "absent" })).toBe(true);
		expect(born("c", "write_file")).toBeUndefined();
		expect(born("d", "edit_file", ["created"])).toBeUndefined();
	});
	it("marks a file a command named that came into being in the step, and not an older one it changed", () => {
		writeFileSync(join(root, "old.csv"), "a");
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150); // past the clocks' slack
		const since = Date.now();
		writeFileSync(join(root, "old.csv"), "b");
		writeFileSync(join(root, "fresh.csv"), "c");
		const found = artifactsOf(result("e"), "w", { name: "shell", input: { command: "make old.csv fresh.csv" }, startedAt: since }, root, root);
		// a file system that keeps no birth time (birthtimeMs 0) can say of no command's file that it made it
		const kept = statSync(join(root, "fresh.csv")).birthtimeMs > 0;
		expect(found.map((a) => [a.uri, a.born ?? false])).toEqual([["file:old.csv", false], ["file:fresh.csv", kept]]);
	});
	it("takes documents, tables and slides as artifacts, and never code or styles", () => {
		for (const f of ["a.docx", "b.xlsx", "c.pptx", "d.ts", "e.css", "f.js"]) writeFileSync(join(root, f), "x");
		const found = artifactsOf(result("f"), "w", { name: "shell", input: { command: "ls a.docx b.xlsx c.pptx d.ts e.css f.js" }, startedAt: 0 }, root, root);
		expect(found.map((a) => a.uri)).toEqual(["file:a.docx", "file:b.xlsx", "file:c.pptx"]);
	});
});
