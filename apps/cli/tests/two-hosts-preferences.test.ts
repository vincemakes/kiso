import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

/** The remembered choices are one file for every host over a home: two real processes choosing at once keep both sets of choices. */
it("preferences.json: choices two processes make at once are all kept", async () => {
	const file = join(mkdtempSync(join(tmpdir(), "kiso-two-prefs-")), "preferences.json");
	const start = Date.now() + 600;
	const run = (who: string): Promise<string> => {
		const code = `import { usePreferences, rememberEffort } from ${JSON.stringify(new URL("../dist/preferences.js", import.meta.url).href)};
usePreferences(${JSON.stringify(file)});
while (Date.now() < ${start}) ;
for (let i = 0; i < 40; i++) rememberEffort("${who}" + i, "high");`;
		const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "ignore", "pipe"] });
		let said = "";
		child.stderr.on("data", (d) => (said += d));
		return new Promise((r) => child.once("close", () => r(said)));
	};
	expect(await Promise.all([run("a"), run("b")])).toEqual(["", ""]);
	expect(Object.keys((JSON.parse(readFileSync(file, "utf8")) as { effort: object }).effort)).toHaveLength(80);
});
