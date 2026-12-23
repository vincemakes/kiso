// Open in hands a file of the conversation's folder to the Mac: the default app only for what a person looks at, never something that
// runs when opened; nothing outside the folder, a link out of it included; the path one argument of execFile, never a shell's words.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openOutput, savedCopy } from "../apps/web/src/main/output-doors.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "kiso-doors-")));
const away = realpathSync(mkdtempSync(join(tmpdir(), "kiso-doors-away-")));
const said = join(away, "said.txt");
const before = process.env["KISO_WEB_OPENER"];

/** what the opener was given, one argument a line, once it has run */
async function heard(): Promise<string[]> {
	for (let i = 0; i < 100 && !existsSync(said); i++) await new Promise((r) => setTimeout(r, 20));
	return readFileSync(said, "utf8").split("\n").filter((l) => l !== "");
}
const refusal = (f: () => unknown): string => {
	try {
		f();
		return "none";
	} catch (error) {
		return `${(error as { status?: number }).status} ${(error as Error).message}`;
	}
};

beforeAll(() => {
	const opener = join(away, "opener.sh");
	writeFileSync(opener, `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > "${said}.part" && mv "${said}.part" "${said}"\n`);
	chmodSync(opener, 0o755);
	process.env["KISO_WEB_OPENER"] = opener;
	writeFileSync(join(root, "a page; rm -rf ~.html"), "<title>x</title>");
	writeFileSync(join(root, "run.command"), "echo hi");
	writeFileSync(join(root, "run.sh"), "echo hi");
	writeFileSync(join(root, "tricky.html"), "x");
	chmodSync(join(root, "tricky.html"), 0o755);
	mkdirSync(join(root, "Thing.app"));
	writeFileSync(join(away, "secret.pdf"), "secret");
	symlinkSync(join(away, "secret.pdf"), join(root, "out.pdf"));
});
afterAll(() => (before === undefined ? delete process.env["KISO_WEB_OPENER"] : (process.env["KISO_WEB_OPENER"] = before)));

describe("Open in", () => {
	it("opens a page by its real path as one argument, with no shell", async () => {
		openOutput(root, "a page; rm -rf ~.html", "open");
		expect(await heard()).toEqual(["open", join(root, "a page; rm -rf ~.html")]);
	});
	it("never opens a script, a .command, an app bundle or a file with an execute bit", () => {
		expect(refusal(() => openOutput(root, "run.command", "open"))).toMatch(/^403/);
		expect(refusal(() => openOutput(root, "run.sh", "open"))).toMatch(/^403/);
		expect(refusal(() => openOutput(root, "tricky.html", "open"))).toMatch(/^403/);
		expect(refusal(() => openOutput(root, "Thing.app", "open"))).toBe("403 not a file");
		expect(refusal(() => openOutput(root, "Thing.app", "reveal"))).toBe("403 not a file");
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
