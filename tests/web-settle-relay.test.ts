// ADR-0073: a run of a Work settles, and the Work's task hub says so to whoever heeds it: the desktop's `computer` lets go of the
// app's window then. Without it a window is never let go, and the person is kept out of their own app.
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSpace } from "../apps/web/src/main/space.js";

describe("a settled run reaches the Work's task hub", () => {
	it("one run, one settled, heard by the Work's listener", { timeout: 15_000 }, async () => {
		const workspace = realpathSync(mkdtempSync(join(tmpdir(), "kiso-settle-")));
		const dir = join(workspace, ".sessions");
		// a stand-in model that answers one line and stops
		const adapter = {
			async *stream() {
				yield { type: "text_delta", text: "done", seq: 0 };
				yield { type: "stop", reason: "end_turn", seq: 0 };
			},
		};
		const space = createSpace({
			key: "k",
			workspace,
			dir,
			prefix: "",
			model: () => ({ kind: "adapter", adapter: adapter as never, model: "stand-in", route: "stand-in" }),
			tierOf: () => "default",
			exposeThinking: false,
			sanitizer: "web",
			followUps: false,
			titles: false,
		});
		try {
			const heard: string[] = [];
			const id = "w1";
			space.tasks.heed(id, (what) => void heard.push(what));
			const run = await space.service.run(id, "hello");
			await run.done;
			await expect.poll(() => heard, { timeout: 2_000 }).toContain("settled");
			expect(heard.filter((w) => w === "settled")).toHaveLength(1);
		} finally {
			await space.close();
		}
	});
});
