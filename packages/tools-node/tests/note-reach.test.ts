/**
 * ADR-0065 Amendment 1 — the note reach: the one other place `write_file`
 * writes. A resolver places the target; the write is the tool's own
 * pipeline. Everything else about the folder stays as closed as the home it
 * sits in.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ToolContext } from "@vincemakes/kiso-core";
import { createCodingTools } from "../src/index.js";

const CTX = { signal: { aborted: false, addEventListener: () => {}, removeEventListener: () => {} } } as unknown as ToolContext;
const tmp = (name: string): string => realpathSync(mkdtempSync(join(tmpdir(), `kiso-note-${name}-`)));
const symlinks = process.platform !== "win32";

interface Rig {
	readonly ws: string;
	readonly home: string;
	readonly dir: string;
	readonly admitted: { file: string; content: string }[];
	run(name: string, input: Record<string, unknown>): Promise<{ readonly isError: boolean; readonly content: string }>;
}

/** The hosts' options: kiso's home is a stop, and the note folder sits inside it. */
function rig(admit: (file: string, content: string, dir: string) => string | null = () => null, withNotes = true): Rig {
	const ws = tmp("ws");
	const home = tmp("home");
	const dir = join(home, "memory", "repo");
	const admitted: { file: string; content: string }[] = [];
	const tools = createCodingTools({
		workspaceRoot: ws,
		excludeRoots: [home],
		protectedFiles: [],
		extraReadRoots: [dir],
		...(withNotes
			? {
					noteRoot: {
						dir,
						admit: (file: string, content: string) => {
							admitted.push({ file, content });
							const refusal = admit(file, content, dir);
							if (refusal === null) mkdirSync(dir, { recursive: true });
							return refusal;
						},
					},
				}
			: {}),
		access: () => ({ added: [], outside: "allow", read: "anywhere" }),
		stopRoots: [home],
		readStopRoots: [home],
		secretHomes: { home: tmp("userhome"), kisoHome: home },
	});
	return {
		ws,
		home,
		dir,
		admitted,
		run: async (name, input) => {
			const result = await tools.find((t) => t.name === name)!.execute(input, CTX);
			return { isError: result.isError === true, content: typeof result.content === "string" ? result.content : JSON.stringify(result.content) };
		},
	};
}

const revisionOf = (content: string): string => /\[([^\]]+)\]\s*$/.exec(content)![1]!;

describe("the note reach", () => {
	it("a note is written through write_file, after the host admits its name and whole content", async () => {
		const r = rig();
		const created = await r.run("write_file", { path: join(r.dir, "findings-location.md"), content: "one\n", expectedRevision: "absent" });
		expect(created.isError).toBe(false);
		expect(r.admitted).toEqual([{ file: "findings-location.md", content: "one\n" }]);
		expect(readFileSync(join(r.dir, "findings-location.md"), "utf8")).toBe("one\n");
		// the tool's own pipeline: a replacement cites the revision, and a stale one is refused
		const stale = await r.run("write_file", { path: join(r.dir, "findings-location.md"), content: "two\n", expectedRevision: "absent" });
		expect(stale.isError).toBe(true);
		const replaced = await r.run("write_file", { path: join(r.dir, "findings-location.md"), content: "two\n", expectedRevision: revisionOf(created.content) });
		expect(replaced.isError).toBe(false);
		expect(readFileSync(join(r.dir, "findings-location.md"), "utf8")).toBe("two\n");
		// no temp file is left beside it
		expect(readdirSync(r.dir)).toEqual(["findings-location.md"]);
	});

	it("a path relative to the workspace that lands in the folder is the same note, with the same checks", async () => {
		const r = rig();
		const { relative } = await import("node:path");
		const rel = relative(r.ws, join(r.dir, "by-relative-path.md"));
		expect(rel.startsWith("..")).toBe(true);
		expect((await r.run("write_file", { path: rel, content: "x\n", expectedRevision: "absent" })).isError).toBe(false);
		expect(r.admitted).toEqual([{ file: "by-relative-path.md", content: "x\n" }]);
		expect(readFileSync(join(r.dir, "by-relative-path.md"), "utf8")).toBe("x\n");
		// a relative path that lands anywhere else outside the workspace is refused as before
		expect((await r.run("write_file", { path: relative(r.ws, join(r.dir, "a", "nested.md")), content: "x\n", expectedRevision: "absent" })).isError).toBe(true);
		expect((await r.run("write_file", { path: relative(r.ws, join(r.home, "config.json")), content: "x\n", expectedRevision: "absent" })).isError).toBe(true);
		expect(existsSync(join(r.home, "config.json"))).toBe(false);
	});

	it("the host's refusal writes nothing and says why", async () => {
		const r = rig(() => "the note's text is 742 characters; the limit is 600");
		const refused = await r.run("write_file", { path: join(r.dir, "too-long.md"), content: "x", expectedRevision: "absent" });
		expect(refused.isError).toBe(true);
		expect(refused.content).toContain("was not saved — the note's text is 742 characters; the limit is 600");
		expect(existsSync(r.dir)).toBe(false);
	});

	it("only <slug>.md, exactly one level deep; anything else under kiso's home is refused as before", async () => {
		const r = rig();
		mkdirSync(r.dir, { recursive: true });
		const write = (path: string) => r.run("write_file", { path, content: "x\n", expectedRevision: "absent" });
		for (const path of [join(r.dir, "a", "nested.md"), join(r.dir, "Upper.md"), join(r.dir, "note.txt"), join(r.dir, "repository.json"), join(r.dir, `${"x".repeat(49)}.md`)]) {
			expect((await write(path)).isError, path).toBe(true);
		}
		expect((await write(join(r.dir, "..", "auth.json"))).isError).toBe(true);
		expect((await write(join(r.dir, "..", "..", "config.json"))).isError).toBe(true);
		expect((await write(join(r.home, "memory", "other-repo", "note.md"))).isError).toBe(true);
		// only a name that could be a note ever reaches the host
		expect(r.admitted).toEqual([]);
		expect(readdirSync(r.dir)).toEqual([]);
		expect(existsSync(join(r.home, "auth.json"))).toBe(false);
		expect(existsSync(join(r.home, "config.json"))).toBe(false);
	});

	it.skipIf(!symlinks)("a note that is a link is refused, whether it points outside or at another note", async () => {
		const r = rig();
		mkdirSync(r.dir, { recursive: true });
		const outside = join(tmp("outside"), "target.md");
		writeFileSync(outside, "outside\n");
		symlinkSync(outside, join(r.dir, "to-outside.md"));
		writeFileSync(join(r.dir, "real.md"), "real\n");
		symlinkSync(join(r.dir, "real.md"), join(r.dir, "to-inside.md"));
		symlinkSync(join(tmp("gone"), "absent.md"), join(r.dir, "dangling.md"));
		for (const name of ["to-outside.md", "to-inside.md", "dangling.md"]) {
			const refused = await r.run("write_file", { path: join(r.dir, name), content: "x\n", expectedRevision: "absent" });
			expect(refused.isError, name).toBe(true);
		}
		expect(readFileSync(outside, "utf8")).toBe("outside\n");
		expect(readFileSync(join(r.dir, "real.md"), "utf8")).toBe("real\n");
	});

	it.skipIf(!symlinks)("the folder swapped for a link after the host admitted the note: nothing is written, there or outside", async () => {
		const elsewhere = tmp("elsewhere");
		// the swap happens after the content was checked and before the target is placed
		const s = rig((_file, _content, dir) => {
			if (!existsSync(dir)) symlinkSync(elsewhere, dir);
			return null;
		});
		mkdirSync(join(s.home, "memory"), { recursive: true });
		const refused = await s.run("write_file", { path: join(s.dir, "note.md"), content: "x\n", expectedRevision: "absent" });
		expect(refused.isError).toBe(true);
		expect(refused.content).toContain("is a link");
		expect(readdirSync(elsewhere)).toEqual([]);
	});

	it("nothing else widens: edit_file, list_dir and search_text stay out, and without the option write_file does too", async () => {
		const r = rig();
		const created = await r.run("write_file", { path: join(r.dir, "note.md"), content: "alpha\n", expectedRevision: "absent" });
		expect(created.isError).toBe(false);
		expect((await r.run("read_file", { path: join(r.dir, "note.md") })).content).toContain("alpha");
		expect((await r.run("edit_file", { path: join(r.dir, "note.md"), oldText: "alpha", newText: "beta", expectedRevision: revisionOf(created.content) })).isError).toBe(true);
		expect((await r.run("list_dir", { path: r.dir })).isError).toBe(true);
		expect((await r.run("search_text", { pattern: "alpha", path: r.dir })).isError).toBe(true);
		expect(readFileSync(join(r.dir, "note.md"), "utf8")).toBe("alpha\n");
		const without = rig(() => null, false);
		mkdirSync(without.dir, { recursive: true });
		expect((await without.run("write_file", { path: join(without.dir, "note.md"), content: "x\n", expectedRevision: "absent" })).isError).toBe(true);
		expect(readdirSync(without.dir)).toEqual([]);
	});

	it("a workspace write is untouched by the option", async () => {
		const r = rig();
		expect((await r.run("write_file", { path: "a.txt", content: "x\n", expectedRevision: "absent" })).isError).toBe(false);
		expect(readFileSync(join(r.ws, "a.txt"), "utf8")).toBe("x\n");
		expect(r.admitted).toEqual([]);
	});
});
