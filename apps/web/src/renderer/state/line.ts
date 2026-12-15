import type { Attachment } from "./view.js";

/** A line's content as the page reads it: the words, and what was attached to them. */

export interface Attached {
	readonly name: string;
	readonly text: string;
}

/** Notes before a line for the model, never shown as the person's: a fork's (runtime fork.ts forkNote) and the host's Environment update (state/envnote.ts). */
const NOTE = /^(This session was forked from the session |Environment update from kiso \()/;

/** An attached file as the composer sends it: a text block of its own, `<name>:` then the text in a fence. */
const FILE_BLOCK = /^([^\n`]+):\n```\n([\s\S]*)\n```$/;

/** The person's line split for showing it: what they typed and the files they attached (a line with no attachment is a plain
 *  string, so a fence typed in it stays text; in a line of blocks each block of the file shape is one). */
export function splitLine(content: unknown): { readonly text: string; readonly files: readonly Attached[] } {
	if (!Array.isArray(content)) return { text: contentText(content), files: [] };
	const files: Attached[] = [];
	let text = "";
	for (const b of content as readonly { type?: string; text?: unknown }[]) {
		if (b?.type !== "text" || NOTE.test(String(b.text ?? ""))) continue;
		const m = FILE_BLOCK.exec(String(b.text ?? ""));
		if (m !== null) files.push({ name: m[1]!, text: m[2]! });
		else text += String(b.text ?? "");
	}
	return { text, files };
}

export function contentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (Array.isArray(content)) return content.map((b) => (b !== null && typeof b === "object" && (b as { type?: string }).type === "text" ? String((b as { text?: unknown }).text ?? "") : "")).join("");
	return "";
}

/** Where a line's pictures are read from the log: `log:<seq>/<n>`, the n-th block of the event. */
export const picturesAt = (seq: number, content: unknown): readonly string[] =>
	Array.isArray(content) ? (content as readonly { type?: string }[]).flatMap((b, n) => (b.type === "image" ? [`log:${seq}/${n}`] : [])) : [];

type Block = { readonly type: string; readonly text?: string; readonly data?: string; readonly mediaType?: Extract<Attachment, { kind: "image" }>["mediaType"] };

/** The pictures of a line the log does not hold yet (a waiting steer), as addresses of their own bytes. */
export const picturesOf = (content: unknown): readonly string[] => (Array.isArray(content) ? (content as readonly Block[]).flatMap((b) => (b.type === "image" ? [`data:${b.mediaType};base64,${b.data}`] : [])) : []);

/** A line taken back (a rewound line, a waiting steer) as the box holds it: the words, and its attachments again. */
export function draftOf(content: unknown): { readonly text: string; readonly attached: readonly Attachment[] } {
	if (typeof content === "string") return { text: content, attached: [] };
	const blocks = (content as readonly Block[]).filter((b) => b.type !== "text" || !NOTE.test(b.text ?? "")); // a note for the model is not the person's text
	const file = (b: string): RegExpExecArray | null => FILE_BLOCK.exec(b);
	const text = blocks.filter((b) => b.type === "text" && file(b.text ?? "") === null).map((b) => b.text).join("\n");
	return { text, attached: blocks.flatMap((b, n): Attachment[] => (b.type === "image" ? [{ kind: "image", name: `picture-${n + 1}`, mediaType: b.mediaType!, data: b.data ?? "" }] : b.type === "text" && file(b.text ?? "") !== null ? [{ kind: "file", name: file(b.text!)![1]!, text: file(b.text!)![2]! }] : [])) };
}
