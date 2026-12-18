/**
 * ADR-0025 Amendment 2: a tool's picture lives beside the log and reaches the model.
 *
 * A tool returns `pictures` with its result. Each is written once, by its hash, into `<session>.files/` and synced BEFORE the
 * receipt; the result carries one line of text and one `picture:` tag per picture, which the kernel already copies to the receipt,
 * the result event and the message. Just before a request the tagged results get their pictures back. The log never holds the
 * bytes, and an older kiso reads the line.
 */

import { createHash } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Adapter, ContentBlock, ImageContentBlock, Message, ToolResult } from "@vincemakes/kiso-core";
import { lookupInputModalities } from "./provider/metadata.js";

/** A picture a tool hands back beside its text. `mediaType` is only a claim: the bytes decide. */
export interface ResultPicture {
	readonly bytes: Uint8Array;
}
/** `requiresSight`: the call is for the picture alone (read_file), so a model known not to read pictures gets a refusal. */
export type PictureToolResult = ToolResult & { readonly pictures?: readonly ResultPicture[]; readonly requiresSight?: boolean };

export interface PictureTag {
	readonly sha: string;
	readonly mediaType: NonNullable<ImageContentBlock["mediaType"]>;
	readonly bytes: number;
	/** what the token estimator counts for it */
	readonly tokens: number;
}

const MAX_PICTURE_BYTES = 5 * 1024 * 1024;
/** The attached pictures of one request: past either bound some are left out until both of the lower ones hold, so the
 *  request's prefix changes only at those points and the same history always gives the same choice. */
const MAX_ATTACHED = { base64: 20 * 1024 * 1024, count: 20 };
const KEPT_ATTACHED = { base64: 10 * 1024 * 1024, count: 10 };
/** What an inline image block counts: the highest figure a provider charges for one picture. */
export const IMAGE_BLOCK_TOKENS = 4784;
/** A provider's figure for one picture: DeepSeek's highest, else Anthropic's highest. */
const pictureTokens = (model: string): number => (/deepseek/i.test(model) ? 1024 : IMAGE_BLOCK_TOKENS);

const EXTENSION = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" } as const;

export function pictureType(bytes: Uint8Array): PictureTag["mediaType"] | null {
	const head = Buffer.from(bytes.subarray(0, 12)).toString("latin1");
	if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
	if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
	if (head.startsWith("GIF87a") || head.startsWith("GIF89a")) return "image/gif";
	return head.startsWith("RIFF") && head.slice(8) === "WEBP" ? "image/webp" : null;
}

const TAG = /^picture:([0-9a-f]{64}):(image\/(?:png|jpeg|gif|webp)):(\d+):(\d+)$/;
const lineStart = (sha: string): string => `[picture ${sha.slice(0, 12)}:`;

/** The pictures a result or its message carries: the tag AND the line it wrote. A tag alone outlives a result that compaction
 *  cleared; a line alone may only be text that was read from a file. */
export function picturesOf(carrier: { readonly content: string | readonly ContentBlock[]; readonly tags?: readonly string[] }): PictureTag[] {
	const { content, tags } = carrier;
	if (tags === undefined || typeof content !== "string") return [];
	return tags.flatMap((t) => {
		const m = TAG.exec(t);
		return m === null || !content.includes(lineStart(m[1]!)) ? [] : [{ sha: m[1]!, mediaType: m[2] as PictureTag["mediaType"], bytes: Number(m[3]), tokens: Number(m[4]) }];
	});
}

export const picturePath = (root: string, sessionId: string, p: Pick<PictureTag, "sha" | "mediaType">): string => join(root, `${sessionId}.files`, `${p.sha}.${EXTENSION[p.mediaType]}`);

const hashOf = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

function syncDir(dir: string): void {
	let fd: number | undefined;
	try {
		fd = openSync(dir, "r");
		fsyncSync(fd);
	} catch {
		// a platform that refuses a directory sync: the file's own holds
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}

/** Temporary file, sync, rename to its hash, sync the folder: what the receipt names is on disk before the receipt is. */
function keep(root: string, sessionId: string, sha: string, mediaType: PictureTag["mediaType"], bytes: Uint8Array): void {
	const path = picturePath(root, sessionId, { sha, mediaType });
	if (existsSync(path) && hashOf(readFileSync(path)) === sha) return;
	const dir = join(root, `${sessionId}.files`);
	if (mkdirSync(dir, { recursive: true, mode: 0o700 }) !== undefined) syncDir(root);
	const tmp = `${path}.tmp-${process.pid}`;
	const fd = openSync(tmp, "w", 0o600);
	try {
		writeFileSync(fd, bytes); // all of it: one write may stop short
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
	renameSync(tmp, path);
	syncDir(dir);
}

const megabytes = (n: number): string => `${(n / (1024 * 1024)).toFixed(1)} MB`;

/** A tool's result on its way to the receipt: its pictures stored, its text and tags naming them. A result without pictures is
 *  the same object; a `picture:` tag a tool wrote itself is dropped. */
export function keepPictures(root: string, sessionId: string, tool: string, result: ToolResult, model: string, endpoint: string | undefined): ToolResult {
	const { pictures, requiresSight, ...rest } = result as PictureToolResult;
	const own = rest.tags?.some((t) => t.startsWith("picture:")) === true;
	if (pictures === undefined && !own) return result;
	const tags = (rest.tags ?? []).filter((t) => !t.startsWith("picture:"));
	const reads = lookupInputModalities(model, endpoint);
	if (requiresSight === true && reads !== null && !reads.includes("image")) {
		return { content: `${tool}: this file is a picture, and ${model} does not read pictures`, isError: true, errorKind: "precondition" };
	}
	const lines: string[] = [];
	for (const { bytes } of pictures ?? []) {
		const mediaType = pictureType(bytes);
		if (mediaType === null) lines.push("[a picture was not attached: it is not PNG, JPEG, GIF or WebP]");
		else if (bytes.length > MAX_PICTURE_BYTES) lines.push(`[a picture of ${megabytes(bytes.length)} was not attached: the limit is 5 MB]`);
		else {
			const sha = hashOf(bytes);
			try {
				keep(root, sessionId, sha, mediaType, bytes);
			} catch (error) {
				lines.push(`[a picture could not be saved: ${(error as Error).message}]`);
				continue;
			}
			lines.push(`${lineStart(sha)} ${mediaType}, ${Math.max(1, Math.round(bytes.length / 1024))} KB, attached to this result; if you see no picture, it did not reach you]`);
			tags.push(`picture:${sha}:${mediaType}:${bytes.length}:${pictureTokens(model)}`);
		}
	}
	const content = [rest.content, ...lines].filter((s) => s !== "").join("\n");
	return { ...rest, content, ...(rest.tags !== undefined || tags.length > 0 ? { tags } : {}) };
}

/** A request's pictures, in order: a tool's by its tag, a pasted one by its inline block in the person's line. */
function picturesIn(m: Message): { readonly base64: number; readonly tokens: number; readonly pasted: boolean }[] {
	if (m.role === "tool") return picturesOf(m).map((p) => ({ base64: Math.ceil(p.bytes / 3) * 4, tokens: p.tokens, pasted: false }));
	if (m.role !== "user" || typeof m.content === "string") return [];
	return m.content.flatMap((b) => (b.type === "image" ? [{ base64: b.data?.length ?? 0, tokens: IMAGE_BLOCK_TOKENS, pasted: true }] : []));
}

/** The pictures left out of a request, a pure function of its history (see MAX_ATTACHED): which, by their order, and what the
 *  estimator had counted for them. A tool's go first, oldest first; a pasted one, often what the work is judged against, only when
 *  no tool's is left. */
export function picturesLeftOut(messages: readonly Message[]): { readonly out: ReadonlySet<number>; readonly tokens: number } {
	const all = messages.flatMap(picturesIn);
	const out = new Set<number>();
	let tokens = 0;
	let base64 = 0;
	let count = 0;
	// where the search for the next one of each kind to leave out resumes
	let tool = 0;
	let pasted = 0;
	for (let i = 0; i < all.length; i++) {
		base64 += all[i]!.base64;
		count += 1;
		if (base64 <= MAX_ATTACHED.base64 && count <= MAX_ATTACHED.count) continue;
		while (base64 > KEPT_ATTACHED.base64 || count > KEPT_ATTACHED.count) {
			while (tool <= i && all[tool]!.pasted) tool += 1;
			if (tool > i) while (!all[pasted]!.pasted) pasted += 1;
			const gone = tool <= i ? tool++ : pasted++;
			out.add(gone);
			base64 -= all[gone]!.base64;
			count -= 1;
			tokens += all[gone]!.tokens;
		}
	}
	return { out, tokens };
}

/** The request's messages with each tagged result's pictures after its text, and every picture past the limit replaced by a
 *  sentence, pasted ones included. The same array when nothing changes. */
export function attachPictures(messages: readonly Message[], root: string, sessionId: string): readonly Message[] {
	const { out } = picturesLeftOut(messages);
	if (out.size === 0 && !messages.some((m) => m.role === "tool" && picturesOf(m).length > 0)) return messages;
	let at = 0; // this picture's place in the request's order
	const sentence = (text: string): ContentBlock => ({ type: "text", text });
	return messages.map((m) => {
		if (m.role === "user" && typeof m.content !== "string") {
			const content = m.content.map((b) => {
				if (b.type !== "image" || !out.has(at++)) return b;
				return sentence("[a pasted picture is left out of this request: too many pictures in this conversation]");
			});
			return { ...m, content };
		}
		if (m.role !== "tool") return m;
		const tags = picturesOf(m);
		if (tags.length === 0) return m;
		const content: ContentBlock[] = [sentence(m.content as string)];
		for (const p of tags) {
			const name = `\n[picture ${p.sha.slice(0, 12)}`;
			if (out.has(at++)) {
				content.push(sentence(`${name} is left out: too many pictures in this conversation; read the file again if you need it]`));
				continue;
			}
			let bytes: Buffer;
			try {
				bytes = readFileSync(picturePath(root, sessionId, p));
			} catch {
				content.push(sentence(`${name} is missing from this session's folder]`));
				continue;
			}
			content.push(hashOf(bytes) === p.sha ? { type: "image", sourceType: "base64", mediaType: p.mediaType, data: bytes.toString("base64") } : sentence(`${name} is damaged]`));
		}
		return { ...m, content };
	});
}

/** A provider saying the model or the route takes no pictures: the only refusal that stops them. A size, format or rate error
 *  about one picture, and any other bad request, is not that. */
const NO_PICTURES = /(does not|doesn't|do not) support (image|vision|multimodal)|\b(images?|vision)( inputs?)?( is| are)? not (supported|allowed|accepted)|unknown variant [`'"]image_url|image urls? (is|are) only (allowed|supported)/i;

/** The bindings whose provider refused a picture, for this process: a refused one stays in the history, so without this every
 *  later turn would fail the same way. */
const refusedPictures = new Set<string>();

/** The adapter a session's runs use: pictures attached just before the request, so everything above sees text. Nothing is
 *  attached for a model known not to read pictures. */
export function withPictures(adapter: Adapter, root: string, sessionId: string, endpoint: string | undefined): Adapter {
	return {
		async *stream(options) {
			const key = `${endpoint ?? ""}\n${options.model}`;
			const reads = lookupInputModalities(options.model, endpoint);
			const messages = refusedPictures.has(key) || (reads !== null && !reads.includes("image")) ? options.messages : attachPictures(options.messages, root, sessionId);
			// only a request that carries a tool's picture can be refused for one
			if (!messages.some((m, i) => m.role === "tool" && m !== options.messages[i])) {
				yield* adapter.stream(messages === options.messages ? options : { ...options, messages });
				return;
			}
			try {
				yield* adapter.stream({ ...options, messages });
			} catch (error) {
				const e = error as { code?: unknown; message?: unknown } | null;
				if (e?.code === "invalid_request" && typeof e.message === "string" && NO_PICTURES.test(e.message)) {
					refusedPictures.add(key);
					e.message += ` — kiso sends no more tool pictures to ${options.model} until it restarts; send your message again`;
				}
				throw error;
			}
		},
	};
}
