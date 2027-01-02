import { describe, expect, it } from "vitest";
import { t } from "../apps/web/src/renderer/i18n/index.js";
import { groupLabel } from "../apps/web/src/renderer/state/groups.js";
import type { Step } from "../apps/web/src/renderer/state/model.js";

const step = (name: string, status: Step["status"], n = 0): Step =>
	({ kind: "step", id: `s${n}`, seq: n, callId: `c${n}`, name, input: { command: "npm test" }, status, startedAt: 0, endedAt: 1, output: null, error: null, taskId: null }) as Step;
const words = { more: t.didMore, moreOne: t.didMoreOne, failed: t.didFailed, ended: t.didEnded, endedOne: t.didEndedOne, denied: t.didDenied, interrupted: t.didInterrupted, none: t.didNone };
const label = (...steps: Step[]): string => groupLabel(steps, t.did, words);

describe("the folded line never says a refused or stopped step was done", () => {
	it("one denied command reads as denied, not as run", () => {
		expect(label(step("shell", "denied"))).toBe("Denied a command");
	});
	it("only what ran is counted under a done word; denied and interrupted stand beside failed", () => {
		expect(label(step("shell", "done", 1), step("shell", "denied", 2))).toBe("Ran a command (1 denied)");
		expect(label(step("shell", "done", 1), step("shell", "failed", 2), step("shell", "interrupted", 3), step("edit_file", "denied", 4))).toBe("Ran 2 commands (1 failed) (1 denied) (1 interrupted)");
	});
	it("a group where nothing ran says what was refused, then what stopped", () => {
		expect(label(step("shell", "denied", 1), step("shell", "denied", 2))).toBe("Denied 2 commands");
		expect(label(step("shell", "denied", 1), step("edit_file", "denied", 2))).toBe("Denied 2 actions");
		expect(label(step("shell", "interrupted"))).toBe("Interrupted a command");
		expect(label(step("shell", "denied", 1), step("shell", "interrupted", 2))).toBe("Denied a command (1 interrupted)");
	});
	it("a drag in an app is using the app, never looking at it, and has its own words", () => {
		const drag = { ...step("computer", "done", 1), input: { action: "drag", page: "a3" } } as Step;
		expect(label(drag)).toBe("Used an app");
		expect([t.verb["computer_drag"], t.doing["computer_drag"], t.done["computer_drag"]]).toEqual(["Drag", "Dragging", "Dragged"]);
	});
	it("a group that all went well reads as before", () => {
		expect(label(step("shell", "done", 1), step("read_file", "done", 2), step("read_file", "done", 3))).toBe("Ran a command, read 2 files");
	});
});
