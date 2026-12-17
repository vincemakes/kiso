import type { Attachment } from "./view.js";

/** A line's content as the page reads it: the words, and what was attached to them. */

export interface Attached {
	readonly name: string;
	readonly text: string;
	/** a file attached by its path: its text is not here */
	readonly path?: string;
}

/** Notes before a line for the model, never shown as the person's: a fork's (runtime fork.ts forkNote) and the host's Environment update (state/envnote.ts). */
const NOTE = /^(This session was forked from the session |Environment update from kiso \()/;

/** An attached file as the composer sends it: a text block of its own, `<name>:` then the text in a fence. */
const FILE_BLOCK = /^([^\n`]+):\n```\n([\s\S]*)\n```$/;

/** A file attached by its path: a text block of its own, this line and nothing more (main/attached.ts reads it too). */
export const pathLine = (path: string): string => `Attached file, by path: ${path}`;
const PATH_BLOCK = /^Attached file, by path: (\/[^\n]+)$/;
/** Where a picture's file is: a text block right after the picture's own, and a line of the model's only there (words never follow a picture). */
export const imageLine = (path: string): string => `Attached image, its file: ${path}`;
const IMAGE_BLOCK = /^Attached image, its file: (\/[^\n]+)$/;
const imageFile = (blocks: readonly { type?: string; text?: unknown }[], n: number): string | null => (blocks[n - 1]?.type === "image" && blocks[n]?.type === "text" ? (IMAGE_BLOCK.exec(String(blocks[n]!.text ?? ""))?.[1] ?? null) : null);
const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** The person's own words, which are no attachment whatever they look like: a newline at the end sets them apart. */
export const plain = (text: string): string => (PATH_BLOCK.test(text) || FILE_BLOCK.test(text) ? `${text}\n` : text);

/** The file a text block carries, or null when it is words. */
function fileOf(text: string): Attached | null {
	const [file, path] = [FILE_BLOCK.exec(text), PATH_BLOCK.exec(text)];
	return path !== null ? { name: nameOf(path[1]!), text: "", path: path[1]! } : file !== null ? { name: file[1]!, text: file[2]! } : null;
}

/** The person's line split for showing it: what they typed and the files they attached (a line with no attachment is a plain
 *  string, so a fence typed in it stays text; in a line of blocks each block of the file shape is one). */
export function splitLine(content: unknown): { readonly text: string; readonly files: readonly Attached[] } {
	if (!Array.isArray(content)) return { text: contentText(content), files: [] };
	const files: Attached[] = [];
	let text = "";
	for (const [n, b] of (content as readonly { type?: string; text?: unknown }[]).entries()) {
		if (b?.type !== "text" || imageFile(content, n) !== null || NOTE.test(String(b.text ?? ""))) continue;
		const file = fileOf(String(b.text ?? ""));
		if (file !== null) files.push(file);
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
	const text = blocks.filter((b, n) => b.type === "text" && imageFile(blocks, n) === null && fileOf(b.text ?? "") === null).map((b) => b.text).join("\n");
	const back = (b: Block, n: number): Attachment | null => {
		if (b.type === "image") {
			const path = imageFile(blocks, n + 1);
			return { kind: "image", name: path === null ? `picture-${n + 1}` : nameOf(path), mediaType: b.mediaType!, data: b.data ?? "", ...(path === null ? {} : { path }) };
		}
		const file = b.type === "text" ? fileOf(b.text ?? "") : null;
		return file === null ? null : file.path !== undefined ? { kind: "path", name: file.name, path: file.path } : { kind: "file", name: file.name, text: file.text };
	};
	return { text, attached: blocks.map(back).filter((a) => a !== null) };
}
