// Open in hands a file of the conversation's folder to the Mac: the default app only for what a person looks at, never something that
// runs when opened; nothing outside the folder, a link out of it included; the path one argument of execFile, never a shell's words.
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openOutput, savedCopy } from "../apps/web/src/main/output-doors.js";

// what reached execFile: the program, its arguments and its options. Nothing is run, so the same test holds on Windows, where a script
// cannot be spawned as a program (the panels-ui proof runs a real opener on the Mac and Linux). `exits` is how the next opener ends.
type Ended = (error: Error | null, out: string, err: string) => void;
const { calls, exits } = vi.hoisted(() => ({ calls: [] as unknown[][], exits: [] as string[] }));
vi.mock("node:child_process", async (original) => ({
	...(await original<object>()),
	execFile: (...args: unknown[]) => {
		calls.push(args);
		const err = exits.shift();
		setTimeout(() => (args.at(-1) as Ended)(err === undefined ? null : new Error("exit 1"), "", err ?? ""), 5);
	},
}));

const root = realpathSync(mkdtempSync(join(tmpdir(), "kiso-doors-")));
const away = realpathSync(mkdtempSync(join(tmpdir(), "kiso-doors-away-")));
const opener = join(away, "opener");
const before = process.env["KISO_WEB_OPENER"];
/** what Windows runs or follows when it is opened: none is a kind a conversation makes, so none passes the list of kinds */
const WINDOWS_RUNS = [".bat", ".cmd", ".ps1", ".exe", ".com", ".lnk", ".url", ".vbs", ".js", ".msi", ".scr", ".BAT"];
const refusal = (f: () => unknown): string => {
	try {
		f();
		return "none";
	} catch (error) {
		return `${(error as { status?: number }).status} ${(error as Error).message}`;
	}
};

beforeAll(() => {
	process.env["KISO_WEB_OPENER"] = opener;
	writeFileSync(join(root, "a page; rm -rf ~.html"), "<title>x</title>");
	writeFileSync(join(root, "run.command"), "echo hi");
	writeFileSync(join(root, "run.sh"), "echo hi");
	for (const kind of WINDOWS_RUNS) writeFileSync(join(root, `run${kind}`), "x");
	writeFileSync(join(root, "tricky.html"), "x");
	chmodSync(join(root, "tricky.html"), 0o755);
	mkdirSync(join(root, "Thing.app"));
	writeFileSync(join(away, "secret.pdf"), "secret");
	symlinkSync(join(away, "secret.pdf"), join(root, "out.pdf"));
});
beforeEach(() => void calls.splice(0));
afterAll(() => (before === undefined ? delete process.env["KISO_WEB_OPENER"] : (process.env["KISO_WEB_OPENER"] = before)));

describe("Open in", () => {
	it("opens a page by its real path as one argument, with no shell", async () => {
		await openOutput(root, "a page; rm -rf ~.html", "open");
		expect(calls).toHaveLength(1);
		const [program, args, options] = calls[0] ?? [];
		expect(program).toBe(opener);
		expect(args).toEqual(["open", join(root, "a page; rm -rf ~.html")]);
		// execFile's third argument is the callback: no options, so no `shell`
		expect(typeof options).toBe("function");
	});
	it("never opens a script, a .command, an app bundle or a file with an execute bit", () => {
		expect(refusal(() => openOutput(root, "run.command", "open"))).toMatch(/^403/);
		expect(refusal(() => openOutput(root, "run.sh", "open"))).toMatch(/^403/);
		for (const kind of WINDOWS_RUNS) expect(refusal(() => openOutput(root, `run${kind}`, "open")), kind).toMatch(/^403 only a page/);
		// Windows keeps no execute bit (chmod there only sets read-only), so a page is a page on it: only the list of kinds applies
		if (process.platform !== "win32") expect(refusal(() => openOutput(root, "tricky.html", "open"))).toBe("403 a file that can run is not opened outside kiso");
		expect(refusal(() => openOutput(root, "Thing.app", "open"))).toBe("403 not a file");
		expect(refusal(() => openOutput(root, "Thing.app", "reveal"))).toBe("403 not a file");
		expect(calls).toHaveLength(0);
	});
	it("says why the Mac opened nothing: the opener's own first line, without the error domain", async () => {
		exits.push("No application knows how to open URL file:///x/sheet.xlsx (Error Domain=NSOSStatusErrorDomain Code=-10814)\nmore");
		await expect(openOutput(root, "a page; rm -rf ~.html", "open")).rejects.toMatchObject({ status: 422, message: "No application knows how to open URL file:///x/sheet.xlsx" });
		exits.push("");
		await expect(openOutput(root, "a page; rm -rf ~.html", "reveal")).rejects.toMatchObject({ status: 422, message: "the Mac could not open it" });
	});
	it("refuses what lies outside the folder, through a link or a path", () => {
		expect(refusal(() => openOutput(root, "out.pdf", "open"))).toBe("403 outside the folder");
		expect(refusal(() => openOutput(root, "../kiso-doors-away/secret.pdf", "reveal"))).toMatch(/^403/);
		expect(refusal(() => openOutput(root, join(away, "secret.pdf"), "open"))).toMatch(/^400/);
		expect(refusal(() => savedCopy(root, "out.pdf"))).toBe("403 outside the folder");
		expect(refusal(() => openOutput(root, "tricky.html", "terminal"))).toBe("400 no such door");
	});
	it("saves a copy of a file of the folder as a download", () => {
		const copy = savedCopy(root, "a page; rm -rf ~.html");
		expect(copy.body.toString()).toBe("<title>x</title>");
		expect(copy.headers["content-disposition"]).toBe(`attachment; filename="a_page__rm_-rf__.html"; filename*=UTF-8''a%20page%3B%20rm%20-rf%20~.html`);
	});
	it("keeps a name in any script: the plain form for an old browser, the file's own in filename*", () => {
		// a report, in Chinese, with a space, quotes, parentheses, a star and an emoji (Windows allows no double quote and no star in a name)
		const name = process.platform === "win32" ? "\u62a5\u544a 'v1' (x)\u{1f600}.docx" : "\u62a5\u544a 'v1' \"x\" (y)*\u{1f600}.docx";
		writeFileSync(join(root, name), "x");
		const header = savedCopy(root, name).headers["content-disposition"] ?? "";
		const [plain, own] = header.split("; filename*=UTF-8''");
		expect(plain).toMatch(/^attachment; filename="[\w.-]+"$/);
		expect(own).toMatch(/^[\w.~%-]+$/);
		expect(decodeURIComponent(own ?? "")).toBe(name);
		expect(header).not.toMatch(/[\r\n]/);
	});
});
