import type { WireContentBlock, WireInput } from "@vincemakes/kiso-protocol";
import { fmt, t } from "../i18n/index.js";
import { askAttachable, Refusal } from "./desk.js";
import { imageLine, pathLine, plain } from "./line.js";
import type { Attachment } from "./view.js";

declare global {
	interface Window {
		/** the desktop app's: where a file is on this computer, "" for one that has no place on disk (apps/desktop/src/preload.cts) */
		readonly kisoPathOf?: (file: File) => string;
	}
}

type Picture = Extract<Attachment, { kind: "image" }>;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const IMAGE_CAP = 5 * 1024 * 1024;
const TEXT_CAP = 256 * 1024;
/** the longest side a provider takes, and the most pixels every browser draws */
const SIDE = 8000;
const PIXELS = 16_000_000;

async function picture(name: string, blob: Blob): Promise<Picture> {
	const bytes = new Uint8Array(await blob.arrayBuffer());
	let bin = "";
	for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return { kind: "image", name, mediaType: blob.type as Picture["mediaType"], data: btoa(bin) };
}

/** Moving pictures lose their frames when they are drawn again: a GIF, and a WebP or PNG that says in its first bytes that it moves. */
const moves = async (file: File): Promise<boolean> => file.type === "image/gif" || /ANIM|acTL/.test(new TextDecoder("latin1").decode(await file.slice(0, 4096).arrayBuffer()));

/** A picture over the limit, drawn smaller until it is under it: its proportions kept, and its transparency (only a JPEG has none to
 *  lose). Null when this browser cannot read it. */
async function smaller(file: File): Promise<Picture | null> {
	if (await moves(file)) return null;
	const whole = await createImageBitmap(file).catch(() => null);
	if (whole === null) return null;
	try {
		const { width, height } = whole;
		const canvas = document.createElement("canvas");
		for (let scale = Math.min(1, SIDE / Math.max(width, height), Math.sqrt(PIXELS / (width * height))); scale * Math.min(width, height) >= 1; scale *= 0.8) {
			canvas.width = Math.round(width * scale);
			canvas.height = Math.round(height * scale);
			const pen = canvas.getContext("2d");
			if (pen === null) return null;
			pen.imageSmoothingQuality = "high";
			pen.drawImage(whole, 0, 0, canvas.width, canvas.height);
			const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, file.type === "image/jpeg" ? "image/jpeg" : "image/webp", 0.92));
			if (blob === null) return null;
			if (blob.size <= IMAGE_CAP) return await picture(file.name || "pasted.png", blob);
		}
		return null;
	} finally {
		whole.close();
	}
}

/** Why the host would not have this path go to the model; null: it may. */
const refused = (path: string): Promise<Error | null> => askAttachable(path).then(() => null, (e: Error) => e);
const unread = (file: File, no: Error): string => fmt(t.attachRefused, { name: file.name, why: no.message });

/** Read a dropped, pasted or chosen file. A picture goes as a picture, made smaller when it is over the limit, and a small text file as its
 *  text. Anything else goes by its path, unread, where there is one to give (the desktop app); elsewhere it is refused in words. */
export async function attach(file: File): Promise<Attachment | string> {
	const path = window.kisoPathOf?.(file) ?? "";
	const big = (cap: string): string => fmt(t.attachTooBig, { name: file.name, cap });
	let why = fmt(t.attachNotText, { name: file.name });
	if (IMAGE_TYPES.has(file.type)) {
		const made = file.size <= IMAGE_CAP ? await picture(file.name || "pasted.png", file) : await smaller(file);
		// with the original's place, so that the model can use the file itself; one its tools could not open is shown without it
		if (made !== null) return path !== "" && (await refused(path)) === null ? { ...made, path } : made;
		why = big("5 MB");
	} else if (file.size > TEXT_CAP) why = big("256 KB");
	else {
		const text = await file.text().catch(() => null); // a folder cannot be read
		// a NUL, or the decoder's replacement character, says the bytes are not UTF-8 text
		if (text !== null && !text.includes("\u0000") && !text.includes("�")) {
			// its text is the file: one in a place Kiso never reads is not sent either, nor one the host gave no answer about. Any other
			// refusal is about the path (the file is gone, its name is odd), and what was read here still goes
			const no = path === "" ? null : await refused(path);
			return no === null || (no instanceof Refusal && no.status !== 403) ? { kind: "file", name: file.name, text } : unread(file, no);
		}
	}
	if (path === "") return why;
	const no = await refused(path);
	return no === null ? { kind: "path", name: file.name, path } : unread(file, no);
}

/** What was refused, in words; a browser, which is never told where a file is, adds once where such files can go. */
export const refusal = (whys: readonly string[]): string | null => (whys.length === 0 ? null : [...whys, ...(window.kisoPathOf === undefined ? [t.attachElsewhere] : [])].join(" "));

/** The line as the wire takes it: plain text when nothing is attached, else its blocks (the words, the pictures, each with its file's place when it has one, each file's text or path). */
export function lineOf(text: string, attached: readonly Attachment[]): WireInput {
	const words = plain(text);
	if (attached.length === 0) return words;
	const blocks: WireContentBlock[] = text === "" ? [] : [{ type: "text", text: words }];
	for (const a of attached) {
		if (a.kind !== "image") blocks.push({ type: "text", text: a.kind === "path" ? pathLine(a.path) : `${a.name}:\n\`\`\`\n${a.text}\n\`\`\`` });
		else blocks.push({ type: "image", sourceType: "base64", data: a.data, mediaType: a.mediaType }, ...(a.path === undefined ? [] : [{ type: "text" as const, text: imageLine(a.path) }]));
	}
	return blocks;
}
