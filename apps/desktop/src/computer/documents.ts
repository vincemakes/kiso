import { existsSync, lstatSync, readdirSync } from "node:fs";
import { cp, mkdir } from "node:fs/promises";
import { basename, extname, join } from "node:path";

/** The documents the model's `computer` tool opens a copy of (ADR-0073 section 5): which it takes, and the copy. */

const MOST_BYTES = 100 * 2 ** 20, MOST_ENTRIES = 10_000;
/** the apps that keep a document as a folder: Pages, Numbers, Keynote, and TextEdit's rich text with pictures */
const PACKAGE = /\.(pages|numbers|key|rtfd)$/i;
/** Why a path is not a document Kiso copies, or undefined: a regular file, or a package folder of nothing but files and folders; 100
 *  MB and 10,000 entries at most (more than an office document holds, and a copy of it takes about a second). Never a pipe or a device. */
export function notDocument(full: string): string | undefined {
	const top = lstatSync(full, { throwIfNoEntry: false });
	if (top === undefined) return "was not found";
	if (!top.isFile() && !(top.isDirectory() && PACKAGE.test(full))) return "is not a document: Kiso copies a file, or a .pages, .numbers, .key or .rtfd package";
	let bytes = top.isFile() ? top.size : 0;
	const inside = top.isDirectory() ? readdirSync(full, { recursive: true, withFileTypes: true }) : [];
	if (inside.length > MOST_ENTRIES) return "holds more than 10,000 entries, more than Kiso copies";
	for (const d of inside) {
		if (!d.isFile() && !d.isDirectory()) return "holds something that is not a file, which Kiso does not copy";
		if (d.isFile()) bytes += lstatSync(join(d.parentPath, d.name)).size;
	}
	return bytes > MOST_BYTES ? "is more than 100 MB, more than Kiso copies" : undefined;
}
/** A copy of a document in `dir`, under a name not taken there. */
export async function copyOf(from: string, dir: string): Promise<string> {
	await mkdir(dir, { recursive: true, mode: 0o700 });
	const ext = extname(from), stem = basename(from, ext);
	let to = join(dir, basename(from));
	for (let n = 2; existsSync(to); n++) to = join(dir, `${stem} ${n}${ext}`);
	await cp(from, to, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
	return to;
}
