// The packaged app names its own Node and the runner to the host (KISO_TASK_NODE, KISO_TASK_RUNNER; ADR-0070). The host's task hub
// takes them, and the commands the model runs do not inherit them: a kiso started from inside the app would otherwise use this app's
// Node and runner, possibly of another version.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

const runner = join(dirname(createRequire(import.meta.url).resolve("@vincemakes/kiso-tools-node")), "task-runner.js");

test("a background command does not see KISO_TASK_NODE or KISO_TASK_RUNNER, and the task still runs on the Node named", async () => {
	const home = mkdtempSync(join(tmpdir(), "kiso-task-node-"));
	try {
		process.env["KISO_TASK_NODE"] = process.execPath;
		process.env["KISO_TASK_RUNNER"] = runner;
		const { createTaskHub } = await import("@vincemakes/kiso-web/dist/main/tasks.js");
		const hub = createTaskHub(home);
		assert.deepEqual([process.env["KISO_TASK_NODE"], process.env["KISO_TASK_RUNNER"]], [undefined, undefined], "the host's environment no longer holds them");
		const manager = hub.managerFor("s");
		const task = await manager.start({ command: "env; echo ran", cwd: home });
		const settled = await manager.awaitSettled(task.id, "end", 20_000);
		assert.equal(settled.settled, true);
		const output = readFileSync(manager.get(task.id).outputPath, "utf8");
		assert.match(output, /^ran$/m);
		assert.deepEqual(output.split("\n").filter((line) => line.startsWith("KISO_TASK_")), []);
		await hub.close();
	} finally {
		delete process.env["KISO_TASK_NODE"];
		delete process.env["KISO_TASK_RUNNER"];
		rmSync(home, { recursive: true, force: true });
	}
});
