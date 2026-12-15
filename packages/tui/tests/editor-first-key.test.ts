/** ADR-0067: the editor says when an empty box gets its first character, after that character is in the box and drawn. */
import { describe, expect, it } from "vitest";
import { Editor } from "../src/editor.js";

const enc = (s: string) => new TextEncoder().encode(s);

describe("onFirstKey", () => {
	it("fires once per empty box, with the character already drawn; not for a key that types nothing; not after its removal", () => {
		const drawn: string[] = [];
		const seen: string[] = [];
		const editor: Editor = new Editor(() => drawn.push(editor.line()));
		const off = editor.onFirstKey(() => seen.push(`${editor.line()}|${drawn.at(-1)}`));
		editor.feed(enc("\x1b[A")); // up: nothing to recall
		expect(seen).toEqual([]);
		editor.feed(enc("a"));
		editor.feed(enc("b"));
		expect(seen).toEqual(["a|a"]);
		editor.feed(enc("\x7f\x7f"));
		editor.feed(enc("\x1b[200~pasted\x1b[201~"));
		expect(seen).toEqual(["a|a", "pasted|pasted"]);
		editor.feed(enc("\r"));
		off();
		editor.feed(enc("c"));
		expect(seen.length).toBe(2);
	});

	it("does not fire for a line entered whole in one read: the box is empty again, and Enter looks for itself", () => {
		let fired = 0;
		const editor = new Editor(() => {});
		editor.onLine(() => {});
		editor.onFirstKey(() => (fired += 1));
		editor.feed(enc("whole line\r"));
		expect(fired).toBe(0);
	});
});

it("a listener that removes itself while the list is walked does not hide the next one (Esc)", () => {
	const heard: string[] = [];
	const editor = new Editor(() => {});
	const off = editor.onEscape(() => {
		heard.push("first");
		off();
	});
	editor.onEscape(() => heard.push("second"));
	editor.feed(enc("\x1b"));
	expect(heard).toEqual(["first", "second"]);
	editor.feed(enc("\x1b"));
	expect(heard).toEqual(["first", "second", "second"]);
});
