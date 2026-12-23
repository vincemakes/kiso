import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename } from "node:path";
import { artifactKind } from "./artifacts.js";
import { openDoor } from "./environment.js";
import { Refusal, resolveInside } from "./files.js";

/** A file of the folder by its real path, every link followed (files.ts): never one outside it. A folder (an app is one) is no file. */
function fileOf(workspace: string, rel: string): { readonly real: string; readonly mode: number; readonly size: number } {
	const real = resolveInside(realpathSync(workspace), rel);
	const stat = statSync(real);
	if (!stat.isFile()) throw new Refusal(403, "not a file");
	return { real, mode: stat.mode, size: stat.size };
}

/** Open in (Open.tsx): Show in Finder, or the default app only for the kinds a conversation makes for a person to look at (artifacts.ts),
 *  never a script or anything else that runs when opened: a file with an execute bit is refused whatever its name. */
export function openOutput(workspace: string, rel: string, door: unknown): Promise<void> {
	const { real, mode } = fileOf(workspace, rel);
	if (door !== "open" && door !== "reveal") throw new Refusal(400, "no such door");
	if (door === "open") {
		// the kind is read from the real path, after every link: a link named page.html to a script is the script
		if (artifactKind(real) === undefined) throw new Refusal(403, "only a page, a picture, a document or media opens outside kiso");
		if ((mode & 0o111) !== 0) throw new Refusal(403, "a file that can run is not opened outside kiso");
	}
	return openDoor(door, real);
}

/** Save a copy: the file's bytes, as a download of its own name, at most 64 MB. The header wins over the link's `download` name. */
export function savedCopy(workspace: string, rel: string): { readonly status: number; readonly body: Buffer; readonly headers: Readonly<Record<string, string>> } {
	const { real, size } = fileOf(workspace, rel);
	if (size > 64 * 1024 * 1024) throw new Refusal(413, "too large to save from here");
	// the name as the file has it, UTF-8 and percent-encoded (RFC 6266, 8187), so a name in any script survives; encodeURIComponent leaves
	// ' ( ) * as they are, which that form does not allow. A browser that does not read it takes the plain name: anything but letters,
	// digits, dot and dash made "_". Neither form can carry a quote, a CR or an LF into the header.
	const own = encodeURIComponent(basename(real)).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
	const plain = basename(real).replace(/[^\w.-]/g, "_");
	const disposition = `attachment; filename="${plain}"; filename*=UTF-8''${own}`;
	const headers = { "content-type": "application/octet-stream", "content-disposition": disposition, "x-content-type-options": "nosniff", "cache-control": "no-store" };
	return { status: 200, body: readFileSync(real), headers };
}
