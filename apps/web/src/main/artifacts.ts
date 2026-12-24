import { closeSync, copyFileSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, extname, isAbsolute, join, relative, resolve } from "node:path";
import type { Event } from "@vincemakes/kiso-core";
import { picturePath, picturesOf } from "@vincemakes/kiso-runtime/internal";
import type { ArtifactRef } from "../shared/frames.js";
import { resolveInside } from "./files.js";

type ToolResultEvent = Extract<Event, { type: "tool_result" }>;

/**
 * What a tool call made that the page can show, each "best effort, never a guess": an image block of its result; an artifact
 * file a successful write or edit touched; or, for a command, a path its text or its output head names that is inside the
 * folder, of an artifact type, exists, and changed at or after the step began. No folder scan, no watcher.
 *
 * A picture a command made OUTSIDE the folder (a browser tool saving a screenshot under /tmp: owner 2026-11-03, the screenshot
 * must show in the stream) is kept as a copy in the Work's own `<id>.files/`, under the result's `log:` address: the page only
 * ever reads the copy, never the outside path. Only a raster picture (no svg: it can carry script), named by the command or its
 * output, changed during the step, at most KEEP_MAX bytes; it is copied once, so a later file of the same name does not replace
 * it. This widens the 2026-10-31 rule "a file named outside the folder is not taken" for pictures only.
 */

const KINDS: Readonly<Record<string, ArtifactRef["kind"]>> = {
	".png": "image", ".jpg": "image", ".jpeg": "image", ".gif": "image", ".webp": "image", ".svg": "image",
	".html": "page", ".htm": "page", ".md": "doc", ".pdf": "doc", ".csv": "doc", ".tsv": "doc", ".docx": "doc", ".rtf": "doc", ".odt": "doc", ".xlsx": "doc", ".ods": "doc", ".pptx": "doc", ".odp": "doc",
	".mp4": "media", ".webm": "media", ".mov": "media", ".m4v": "media", ".mp3": "media", ".wav": "media", ".m4a": "media", ".ogg": "media", ".flac": "media",
};
const NAMED = /[\w@+./-]+\.(?:png|jpe?g|gif|webp|svg|html?|md|pdf|[ct]sv|docx|rtf|odt|xlsx|ods|pptx|odp|mp4|webm|mov|m4v|mp3|wav|m4a|ogg|flac)\b/gi;
/** a file's clock and the log's may differ by the file system's granularity */
const SLACK_MS = 50;
const KEPT: Readonly<Record<string, string>> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
const KEEP_MAX = 10 * 1024 * 1024;
/** where a kept copy lives: the Work's own folder of files beside its log */
const keptDir = (dir: string, workId: string): string => join(dir, `${workId}.files`);

export const artifactKind = (path: string): ArtifactRef["kind"] | undefined => KINDS[extname(path).toLowerCase()];

/** The call a result answers, as the log has it before the result: the tool, its input, and when it began executing. */
export interface CallInfo {
	readonly name: string;
	readonly input: Readonly<Record<string, unknown>>;
	readonly startedAt: number | null;
}

/** `root`: the folder's real path; `dir`: the sessions directory, where a picture made outside the folder is kept. */
export function artifactsOf(event: ToolResultEvent, workId: string, call: CallInfo | null, root: string, dir: string): ArtifactRef[] {
	const out: ArtifactRef[] = [];
	const ref = (n: number | string, kind: ArtifactRef["kind"], uri: string, mediaType?: string, name?: string, born?: boolean): void => {
		out.push({ id: `${event.callId}:${n}`, workId, callId: event.callId, kind, uri, ...(mediaType !== undefined ? { mediaType } : {}), ...(name !== undefined ? { name } : {}), ...(born === true ? { born: true as const } : {}) });
	};
	if (Array.isArray(event.content)) {
		const blocks = event.content.filter((b) => b.type === "image").length;
		let k = 0;
		event.content.forEach((b, n) => {
			if (b.type !== "image" || !((b.sourceType === "base64" && b.data !== undefined) || b.url?.startsWith("https:") === true)) return;
			// an image block has no file name: the tool, the result's number and, of several, its place
			const ext = (b.mediaType ?? "image/png").split("/")[1]?.replace("jpeg", "jpg") ?? "png";
			ref(n, "image", `log:${event.seq}/${n}`, b.mediaType, `${call?.name ?? "image"}-${event.seq}${blocks > 1 ? `-${(k += 1)}` : ""}.${ext}`);
		});
	}
	// a picture kept beside the log (ADR-0025 Amendment 2 of the runtime): `p<n>`, the n-th of the result's
	picturesOf(event).forEach((p, k, all) => {
		const ext = p.mediaType.slice(p.mediaType.indexOf("/") + 1).replace("jpeg", "jpg");
		ref(`p${k}`, "image", `log:${event.seq}/p${k}`, p.mediaType, `${call?.name ?? "image"}-${event.seq}${all.length > 1 ? `-${k + 1}` : ""}.${ext}`);
	});
	if (event.isError || call === null) return out;
	let kept = 0;
	const outside = (full: string, since: number): void => {
		const ext = extname(full).toLowerCase();
		if (KEPT[ext] === undefined || out.some((a) => a.id === `${event.callId}:${full}`)) return;
		const name = `${event.seq}-k${kept}${ext}`;
		const copy = join(keptDir(dir, workId), name);
		try {
			if (!existsSync(copy)) {
				const stat = statSync(full);
				if (!stat.isFile() || stat.mtimeMs < since - SLACK_MS || stat.size > KEEP_MAX) return;
				mkdirSync(keptDir(dir, workId), { recursive: true });
				copyFileSync(full, copy);
			}
		} catch {
			return;
		}
		ref(full, "image", `log:${event.seq}/k${kept}`, KEPT[ext], basename(full));
		kept += 1;
	};
	// born: a write's "created" tag (or its "absent"); for a command, a birth time in the step, which a tool that saves by replacing the file also gives
	const file = (raw: string, since: number | null, created = false): void => {
		const rel = relative(root, isAbsolute(raw) ? raw : resolve(root, raw));
		const kind = artifactKind(rel);
		if (rel.startsWith("..") && isAbsolute(raw) && since !== null) return outside(raw, since);
		if (kind === undefined || rel.startsWith("..") || out.some((a) => a.uri === `file:${rel}`)) return;
		// a file that is not there is the common case in a replay: no refusal is built for it
		if (!existsSync(resolve(root, rel))) return;
		try {
			const stat = statSync(resolveInside(root, rel));
			if (stat.isFile() && (since === null || stat.mtimeMs >= since - SLACK_MS)) ref(rel, kind, `file:${rel}`, undefined, undefined, created || (since !== null && stat.birthtimeMs >= since - SLACK_MS));
		} catch {
			// gone, outside, protected: not shown
		}
	};
	const path = call.input["path"];
	if ((call.name === "write_file" || call.name === "edit_file") && typeof path === "string") file(path, null, call.name === "write_file" && ((event.tags ?? []).includes("created") || call.input["expectedRevision"] === "absent"));
	if (call.name === "shell" && call.startedAt !== null) {
		const text = `${String(call.input["command"] ?? "")}\n${typeof event.content === "string" ? event.content.slice(0, 16_384) : ""}`;
		for (const m of text.matchAll(NAMED)) file(m[0], call.startedAt);
	}
	return out;
}

/**
 * Image blocks of results and of the person's own lines, read from the session's log: an index of seq to the byte range of its line, built once per log and
 * extended as it grows, so a request reads one event, never the whole log.
 */
export class LogImages {
	readonly #dir: string;
	readonly #logs = new Map<string, { size: number; lines: Map<number, readonly [number, number]> }>();

	constructor(dir: string) {
		this.#dir = dir;
	}

	/** The n-th block of the result or the line at `seq`: its bytes, an https address to pass on, or null; `k<n>`: the n-th
	 *  picture of that result kept from outside the folder. */
	block(sessionId: string, seq: number, n: number | string): { readonly type: string; readonly bytes: Buffer } | { readonly url: string } | null {
		if (typeof n === "string" && n.startsWith("k")) {
			const name = (() => {
				try {
					return readdirSync(keptDir(this.#dir, sessionId)).find((f) => f.startsWith(`${seq}-${n}.`));
				} catch {
					return undefined;
				}
			})();
			const type = name === undefined ? undefined : KEPT[extname(name)];
			return name === undefined || type === undefined ? null : { type, bytes: readFileSync(join(keptDir(this.#dir, sessionId), name)) };
		}
		const file = join(this.#dir, `${sessionId}.jsonl`);
		const at = this.#index(file).get(seq);
		if (at === undefined) return null;
		// a tool's result, or the person's own line (a picture pasted into the composer)
		const event = (JSON.parse(read(file, at[0], at[1]).toString("utf8")) as { event: ToolResultEvent | Extract<Event, { type: "user_input" }> }).event;
		if (typeof n === "string") {
			const picture = event.type === "tool_result" ? picturesOf(event)[Number(n.slice(1))] : undefined;
			if (picture === undefined) return null;
			try {
				return { type: picture.mediaType, bytes: readFileSync(picturePath(this.#dir, sessionId, picture)) };
			} catch {
				return null;
			}
		}
		const b = (event.type === "tool_result" || event.type === "user_input") && Array.isArray(event.content) ? event.content[n] : undefined;
		if (b?.type !== "image") return null;
		if (b.sourceType === "base64" && b.data !== undefined) return { type: b.mediaType ?? "image/png", bytes: Buffer.from(b.data, "base64") };
		return b.url?.startsWith("https:") === true ? { url: b.url } : null;
	}

	#index(file: string): Map<number, readonly [number, number]> {
		let log = this.#logs.get(file);
		const size = statSync(file).size;
		if (log === undefined || size < log.size) this.#logs.set(file, (log = { size: 0, lines: new Map() }));
		if (size > log.size) {
			const chunk = read(file, log.size, size - log.size);
			let from = 0;
			for (let nl = chunk.indexOf(10); nl !== -1; from = nl + 1, nl = chunk.indexOf(10, from)) {
				try {
					const seq = (JSON.parse(chunk.subarray(from, nl).toString("utf8")) as { event: { seq: number } }).event.seq;
					log.lines.set(seq, [log.size + from, nl - from]);
				} catch {
					// a line that is not a record: skipped
				}
			}
			// a line still being written is read next time
			log.size += from;
		}
		return log.lines;
	}
}

function read(file: string, start: number, length: number): Buffer {
	const fd = openSync(file, "r");
	try {
		const buf = Buffer.alloc(Math.max(0, Math.min(length, fstatSync(fd).size - start)));
		readSync(fd, buf, 0, buf.length, start);
		return buf;
	} finally {
		closeSync(fd);
	}
}
