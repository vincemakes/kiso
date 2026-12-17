import { statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, resolve, sep } from "node:path";
import { kisoHome } from "@vincemakes/kiso-runtime";
import { isSecretLocation } from "@vincemakes/kiso-secrets";
import { diskPath } from "@vincemakes/kiso-tools-node";
import { isProtected, Refusal } from "./files.js";

/** Whether a file may go to the model by its path: the file tools' own rule for a read outside the folder (the secret places, the files the
 *  policy protects, the kiso home), asked before the person sends, so that the model is never given a path it cannot open. */
export function attachable(path: unknown): void {
	if (typeof path !== "string" || !isAbsolute(path) || /[\0\r\n]/.test(path)) throw new Refusal(400, "its path cannot be given to the model");
	const full = diskPath(resolve(path));
	if (isProtected(full) || isSecretLocation(full, { home: homedir(), kisoHome: kisoHome(), separator: sep })) throw new Refusal(403, "it is in a place Kiso never reads (keys, passwords, Kiso's own folder)");
	const found = statSync(full, { throwIfNoEntry: false });
	if (found === undefined) throw new Refusal(404, "it is not there any more");
	if (found.isDirectory()) throw new Refusal(400, "it is a folder: use Add folder");
}

type Block = { readonly type: string; readonly text?: string };
/** The block of a file attached by its path, as the page writes it (renderer/state/line.ts). */
const PATH_BLOCK = /^Attached file, by path: \/[^\n]+$/;

/** A line's content without the files attached by path: they are no words of the person's, so no title is made of them. */
export const spoken = <T>(content: T): T => (Array.isArray(content) ? (content.filter((b: Block) => b.type !== "text" || !PATH_BLOCK.test(b.text ?? "")) as T) : content);
