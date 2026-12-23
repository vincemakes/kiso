// Open in hands a file of the conversation's folder to the Mac: the default app only for what a person looks at, never something that
// runs when opened; nothing outside the folder, a link out of it included; the path one argument of execFile, never a shell's words.
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openOutput, savedCopy } from "../apps/web/src/main/output-doors.js";

// what reached execFile: the program, its arguments and its options. Nothing is run, so the same test holds on Windows, where a script
// cannot be spawned as a program (the panels-ui proof runs a real opener on the Mac and Linux).
const calls = vi.hoisted(() => [] as unknown[][]);
vi.mock("node:child_process", async (original) => ({ ...(await original<object>()), execFile: (...args: unknown[]) => void calls.push(args) }));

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
	it("opens a page by its real path as one argument, with no shell", () => {
		openOutput(root, "a page; rm -rf ~.html", "open");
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
		expect(copy.headers["content-disposition"]).toBe('attachment; filename="a_page__rm_-rf__.html"');
	});
});
