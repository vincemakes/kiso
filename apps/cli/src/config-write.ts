/**
 * The in-app model setup (plan 2026-12-20, decision 2) — the one write path
 * into the user config, `~/.kiso/config.json`: add one profile under
 * `models.<name>`, replace it when the person chose "Change", or remove it.
 *
 * THE FILE IS THE PERSON'S. They write it by hand, in their own layout, with
 * keys this version does not know. So the write is a TEXT EDIT, not parse,
 * change and re-serialize: only the one `models.<name>` member is inserted,
 * replaced or cut, and every other byte stays where it was. Re-serializing
 * would have kept every key's VALUE but not the file — its indentation, key
 * order inside unknown objects, number spellings (`1e3`) and blank lines
 * would all change on the first save from the app, in a file the terminal's
 * docs tell people to edit by hand.
 *
 * The edit is checked before it is written: the new text, parsed, must equal
 * the old text parsed with exactly the intended change, and the terminal's
 * own parser (`parseConfig`) must accept it. Either check failing refuses
 * the save and leaves the file as it was. The write itself is atomic (a
 * temporary file beside it, then rename) under the credential store's lock
 * protocol (a lock directory beside the file), so two hosts over one home
 * never interleave.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { kisoHome } from "@vincemakes/kiso-runtime";
import { ConfigError, parseConfig, type ModelProfile } from "./config.js";
import { deleteCredential, profileCredentialId, withLock } from "./auth/credentials.js";

/** A profile name the app may write: short, and safe as a store id and in a URL. */
export const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;

export function userConfigPath(): string {
	return join(kisoHome(), "config.json");
}

type Json = Record<string, unknown>;

/** Add `models.<name>`; refused when that name exists, unless `replace`. */
export function addProfile(name: string, profile: ModelProfile, options: { readonly replace?: boolean } = {}): void {
	if (!PROFILE_NAME.test(name)) throw new ConfigError(`model ${name}: a profile name is 1 to 40 letters, digits, dots, dashes or underscores`);
	edit((text, before) => {
		const models = (before.models ?? {}) as Json;
		if (Object.hasOwn(models, name) && options.replace !== true) throw new ConfigError(`model ${name}: a profile with this name exists`);
		return { text: putMember(text, name, profile), after: { ...before, models: { ...models, [name]: profile } } };
	});
}

/** Remove `models.<name>` and the key saved under its name; false when there was no such profile. */
export function removeProfile(name: string): boolean {
	let had = false;
	edit((text, before) => {
		const models = (before.models ?? {}) as Json;
		had = Object.hasOwn(models, name);
		if (!had) return null;
		if (before.model === name) throw new ConfigError(`model ${name}: it is the terminal's default model ("model" in config.json); choose another first`);
		const { [name]: _gone, ...rest } = models;
		return { text: cutMember(text, name), after: { ...before, models: rest } };
	});
	if (had) deleteCredential(profileCredentialId(name));
	return had;
}

function edit(change: (text: string, before: Json) => { readonly text: string; readonly after: Json } | null): void {
	const path = userConfigPath();
	mkdirSync(kisoHome(), { recursive: true, mode: 0o700 });
	withLock(path, () => {
		const text = existsSync(path) ? readFileSync(path, "utf8") : "";
		const blank = text.trim() === "";
		let before: unknown = {};
		if (!blank) {
			try {
				before = JSON.parse(text);
			} catch {
				throw new ConfigError("config ~/.kiso/config.json: broken JSON — fix it first; kiso does not write over a file it cannot read");
			}
		}
		if (before === null || typeof before !== "object" || Array.isArray(before)) throw new ConfigError("config ~/.kiso/config.json: the root must be a JSON object");
		const next = change(blank ? "{}\n" : text, before as Json);
		if (next === null) return;
		// the two checks: exactly the intended change, and a file the terminal still accepts
		if (!isDeepStrictEqual(JSON.parse(next.text), next.after)) throw new ConfigError("config ~/.kiso/config.json: its layout could not be edited safely; nothing was written");
		parseConfig(next.text, "~/.kiso/config.json");
		const tmp = `${path}.tmp-${process.pid}`;
		writeFileSync(tmp, next.text, { mode: existsSync(path) ? statSync(path).mode & 0o777 : 0o600 });
		renameSync(tmp, path);
	});
}

// --- a JSON text scanner, run only on text JSON.parse already accepted ---

const isSpace = (c: string | undefined): boolean => c === " " || c === "\t" || c === "\n" || c === "\r";
const skip = (t: string, i: number): number => {
	while (isSpace(t[i])) i++;
	return i;
};

/** The index just past the value that starts at `i`. */
function valueEnd(t: string, i: number): number {
	const c = t[i];
	if (c === '"') {
		for (i++; t[i] !== '"'; i++) if (t[i] === "\\") i++;
		return i + 1;
	}
	if (c === "{" || c === "[") {
		let depth = 0;
		for (; ; i++) {
			if (t[i] === '"') i = valueEnd(t, i) - 1;
			else if (t[i] === "{" || t[i] === "[") depth++;
			else if ((t[i] === "}" || t[i] === "]") && --depth === 0) return i + 1;
		}
	}
	while (i < t.length && !isSpace(t[i]) && t[i] !== "," && t[i] !== "}" && t[i] !== "]") i++;
	return i;
}

interface Member {
	readonly key: string;
	/** where its key's opening quote is */
	readonly start: number;
	readonly valueStart: number;
	/** just past its value */
	readonly end: number;
}

/** The members of the object whose `{` is at `open`, and where its `}` is. */
function membersOf(t: string, open: number): { readonly members: readonly Member[]; readonly close: number } {
	const members: Member[] = [];
	let i = skip(t, open + 1);
	if (t[i] === "}") return { members, close: i };
	for (;;) {
		const start = i;
		const keyEnd = valueEnd(t, i);
		const valueStart = skip(t, skip(t, keyEnd) + 1);
		const end = valueEnd(t, valueStart);
		members.push({ key: JSON.parse(t.slice(start, keyEnd)) as string, start, valueStart, end });
		i = skip(t, end);
		if (t[i] !== ",") return { members, close: i };
		i = skip(t, i + 1);
	}
}

/** The whitespace a line starts with, for the line `at` is on. */
function indentAt(t: string, at: number): string {
	const line = t.lastIndexOf("\n", at - 1) + 1;
	let i = line;
	while (t[i] === " " || t[i] === "\t") i++;
	return t.slice(line, i);
}

/** The file's own indent step: its first indented line's, else two spaces (the terminal's scaffold). */
function stepOf(t: string): string {
	return /\n([ \t]+)\S/.exec(t)?.[1] ?? "  ";
}

/** A value written at `indent`, in the file's step. */
function render(value: unknown, indent: string, step: string): string {
	return JSON.stringify(value, null, step).split("\n").join(`\n${indent}`);
}

/** JSON.parse keeps the last of two equal keys, so the last is the one edited. */
const last = (members: readonly Member[], key: string): Member | undefined => members.filter((m) => m.key === key).at(-1);

function rootOpen(t: string): number {
	return skip(t, 0);
}

/** `models.<name>` set to `profile`: its value replaced in place, else a member appended, else a `models` object appended. */
function putMember(t: string, name: string, profile: ModelProfile): string {
	const step = stepOf(t);
	const root = membersOf(t, rootOpen(t));
	const models = last(root.members, "models");
	if (models === undefined) return append(t, rootOpen(t), root, "models", { [name]: profile }, step);
	const inner = membersOf(t, models.valueStart);
	const own = last(inner.members, name);
	if (own !== undefined) return t.slice(0, own.valueStart) + render(profile, indentAt(t, own.start), step) + t.slice(own.end);
	return append(t, models.valueStart, inner, name, profile, step);
}

/** A member added at the end of the object whose `{` is at `open`. */
function append(t: string, open: number, obj: ReturnType<typeof membersOf>, key: string, value: unknown, step: string): string {
	const tail = obj.members.at(-1);
	if (tail === undefined) {
		// an empty object: it is opened onto lines of its own
		const outer = indentAt(t, open);
		return `${t.slice(0, open)}{\n${outer}${step}${JSON.stringify(key)}: ${render(value, outer + step, step)}\n${outer}}${t.slice(obj.close + 1)}`;
	}
	const indent = indentAt(t, tail.start);
	return `${t.slice(0, tail.end)},\n${indent}${JSON.stringify(key)}: ${render(value, indent, step)}${t.slice(tail.end)}`;
}

/** `models.<name>` cut, with the comma that joined it to a neighbour. */
function cutMember(t: string, name: string): string {
	const models = last(membersOf(t, rootOpen(t)).members, "models")!;
	const inner = membersOf(t, models.valueStart);
	const at = inner.members.lastIndexOf(last(inner.members, name)!);
	const own = inner.members[at]!;
	const next = inner.members[at + 1];
	if (next !== undefined) return t.slice(0, own.start) + t.slice(next.start);
	const prev = inner.members[at - 1];
	if (prev !== undefined) return t.slice(0, prev.end) + t.slice(own.end);
	return `${t.slice(0, models.valueStart)}{}${t.slice(models.end)}`;
}
