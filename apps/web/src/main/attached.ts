import { statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, resolve, sep } from "node:path";
import { kisoHome } from "@vincemakes/kiso-runtime";
import { isSecretLocation } from "@vincemakes/kiso-secrets";
import { diskPath } from "@vincemakes/kiso-tools-node";
import { isProtected, Refusal } from "./files.js";

const ODD = "its path cannot be given to the model";

/** Whether a file may go to the model by its path, or a small one by its text from the app: the file tools' own rule for a read outside the folder (the secret places, the files the
 *  policy protects, the kiso home), asked before the person sends, so that the model is never given a path it cannot open. */
export function attachable(path: unknown): void {
	if (typeof path !== "string" || !isAbsolute(path) || path.includes("\0")) throw new Refusal(400, ODD);
	const full = diskPath(resolve(path));
	if (isProtected(full) || isSecretLocation(full, { home: homedir(), kisoHome: kisoHome(), separator: sep })) throw new Refusal(403, "it is in a place Kiso never reads (keys, passwords, Kiso's own folder)");
	if (/[\r\n]/.test(path)) throw new Refusal(400, ODD); // after the places: a small text file goes by its text whatever its name, but not from there
	const found = statSync(full, { throwIfNoEntry: false });
	if (found === undefined) throw new Refusal(404, "it is not there any more");
	if (found.isDirectory()) throw new Refusal(400, "it is a folder: use Add folder");
}

type Block = { readonly type: string; readonly text?: string };
/** The block of a file attached by its path, and the one that says where the picture before it is, as the page writes them (renderer/state/line.ts). */
const PATH_BLOCK = /^Attached file, by path: \/[^\n]+$/;
const IMAGE_BLOCK = /^Attached image, its file: \/[^\n]+$/;

/** A line's content without those paths: they are no words of the person's, so no title is made of them. */
export const spoken = <T>(content: T): T => (Array.isArray(content) ? (content.filter((b: Block, n) => b.type !== "text" || !(PATH_BLOCK.test(b.text ?? "") || ((content[n - 1] as Block | undefined)?.type === "image" && IMAGE_BLOCK.test(b.text ?? "")))) as T) : content);
