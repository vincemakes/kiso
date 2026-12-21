/**
 * A small line diff for an edit step: the lines that changed, with one line
 * of context each side. Not a general diff: an edit's oldText and newText
 * share their head and tail, and what lies between them is shown as removed
 * then added.
 */

export interface DiffLine {
	/** "gap": unchanged lines left out between two parts of git's diff; its text is how many, `n` the first of them */
	readonly kind: "ctx" | "add" | "del" | "gap";
	readonly text: string;
	/** its number in the file (a removed line's, in the file as it was); absent where the log does not say */
	readonly n?: number;
}

/** The lines of git's hunks (`DiffReply.text`), numbered, with a gap between two hunks. */
export function patchLines(patch: string): DiffLine[] {
	const out: DiffLine[] = [];
	let [was, now] = [0, 0];
	for (const line of patch.split("\n")) {
		const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
		if (hunk !== null) {
			const start = Number(hunk[2]);
			if (out.length > 0) out.push({ kind: "gap", text: String(start - now), n: now });
			[was, now] = [Number(hunk[1]), start];
		} else if (line[0] === "+") out.push({ kind: "add", text: line.slice(1), n: now++ });
		else if (line[0] === "-") out.push({ kind: "del", text: line.slice(1), n: was++ });
		else if (line[0] === " ") out.push({ kind: "ctx", text: line.slice(1), n: now++ }), (was += 1);
	}
	return out;
}

/** A whole file's lines (`fetchDiff` with `whole`) as git's hunks show them, three unchanged ones around each change; the gaps opened (`open`,
 *  each by its first line's number) in full. */
export function gapped(lines: readonly DiffLine[], open: ReadonlySet<number>): DiffLine[] {
	const out: DiffLine[] = [];
	for (let i = 0; i < lines.length; ) {
		let end = i;
		while (lines[end]?.kind === "ctx") end += 1;
		if (end === i) {
			out.push(lines[i++]!);
			continue;
		}
		const [from, to] = [i === 0 ? i : i + 3, end === lines.length ? end : end - 3];
		const n = lines[from]?.n;
		if (to <= from || (n !== undefined && open.has(n))) out.push(...lines.slice(i, end));
		else out.push(...lines.slice(i, from), ...(i === 0 || end === lines.length || n === undefined ? [] : [{ kind: "gap" as const, text: String(to - from), n }]), ...lines.slice(to, end));
		i = end;
	}
	return out;
}

export function lineDiff(oldText: string, newText: string, context = 1): DiffLine[] {
	const a = oldText.split("\n");
	const b = newText.split("\n");
	let head = 0;
	while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
	let tail = 0;
	while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
	const out: DiffLine[] = [];
	for (let i = Math.max(0, head - context); i < head; i++) out.push({ kind: "ctx", text: a[i]! });
	for (let i = head; i < a.length - tail; i++) out.push({ kind: "del", text: a[i]! });
	for (let i = head; i < b.length - tail; i++) out.push({ kind: "add", text: b[i]! });
	for (let i = a.length - tail; i < Math.min(a.length, a.length - tail + context); i++) out.push({ kind: "ctx", text: a[i]! });
	return out;
}

/** The lines an `edit_file` call changes, over all its hunks. */
export function editDiff(input: Readonly<Record<string, unknown>> | null): DiffLine[] {
	const edits = input?.["edits"];
	if (!Array.isArray(edits)) return [];
	return edits.flatMap((h) => {
		const hunk = h as { oldText?: unknown; newText?: unknown };
		return typeof hunk.oldText === "string" && typeof hunk.newText === "string" ? lineDiff(hunk.oldText, hunk.newText) : [];
	});
}

/** A file's lines: a final newline ends the last line, it does not start another. */
export const linesOf = (content: string): string[] => (content === "" ? [] : content.replace(/\n$/, "").split("\n"));
