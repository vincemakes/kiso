// Kiso Computer's pieces that can be checked without the app (ADR-0071): its source never calls the two functions that could make
// macOS prompt, and main's client finds no helper in a Kiso without one. Nothing here asks macOS for a permission or opens a window.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const helper = fileURLToPath(new URL("../../helper/src", import.meta.url));

test("Kiso Computer never calls what could ask macOS for a permission", () => {
	const files = readdirSync(helper).filter((f) => f.endsWith(".swift"));
	assert.ok(files.length >= 5);
	for (const f of files) {
		const source = readFileSync(join(helper, f), "utf8");
		assert.doesNotMatch(source, /AXIsProcessTrustedWithOptions|CGRequestScreenCaptureAccess|kAXTrustedCheckOptionPrompt/, f);
	}
});

test("main's client says Kiso Computer is missing from a Kiso without it, before starting anything", async () => {
	const { startHelper } = await import("../../dist/computer/helper.js");
	const kiso = mkdtempSync(join(tmpdir(), "kiso-fake-app-"));
	try {
		assert.deepEqual(await startHelper(kiso, 500), { failed: "Kiso Computer is not in this Kiso" });
	} finally {
		rmSync(kiso, { recursive: true, force: true });
	}
});
