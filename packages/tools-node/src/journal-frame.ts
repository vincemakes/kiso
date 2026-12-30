/**
 * ADR-0058 Amendment 23 (#705) — the runner's side of the task journal's
 * framing: a torn tail is SEALED with a `torn_tail` marker in the same
 * write as the next record, never truncated (another writer's record may
 * follow it). The runner cannot import the runtime, so this is a copy of
 * `sealFor` in `packages/runtime/src/tasks/journal.ts`; a test keeps the
 * two byte-identical. The reading side (what is a record, what is
 * corruption) is the runtime's `readRecords`.
 */

import { closeSync, fsyncSync, openSync, readFileSync, writeSync } from "node:fs";

const TORN_TAIL = "torn_tail";

type Line = { readonly start: number; readonly end: number };
type Kind = { readonly kind: "blank" } | { readonly kind: "bad"; readonly text: string } | { readonly kind: "record"; readonly value: unknown };

export function linesOf(buf: Buffer): Line[] {
	const out: Line[] = [];
	for (let start = 0; start < buf.length; ) {
		const nl = buf.indexOf(0x0a, start);
		if (nl < 0) {
			out.push({ start, end: buf.length });
			break;
		}
		out.push({ start, end: nl });
		start = nl + 1;
	}
	return out;
}

export function classify(buf: Buffer, l: Line): Kind {
	const text = buf.toString("utf8", l.start, l.end);
	if (text.trim() === "") return { kind: "blank" };
	try {
		return { kind: "record", value: JSON.parse(text) as unknown };
	} catch {
		return { kind: "bad", text };
	}
}

function isJoined(text: string): boolean {
	for (let p = text.indexOf('{"type":"', 1); p > 0; p = text.indexOf('{"type":"', p + 1)) {
		try {
			const v = JSON.parse(text.slice(p)) as unknown;
			if (typeof v === "object" && v !== null && typeof (v as { type?: unknown }).type === "string") return true;
		} catch {
			// not a record from here
		}
	}
	return false;
}

/** What goes before the next record, given the journal's bytes now. */
export function sealFor(buf: Buffer, ts: number = Date.now()): Buffer {
	if (buf.length === 0) return Buffer.alloc(0);
	const endsLine = buf[buf.length - 1] === 0x0a;
	const lines = linesOf(buf);
	let runStart = -1;
	let joined = false;
	for (let i = lines.length - 1; i >= 0; i--) {
		const c = classify(buf, lines[i]!);
		if (c.kind === "blank") continue;
		if (c.kind === "record") break;
		runStart = lines[i]!.start;
		if (isJoined(c.text)) joined = true;
	}
	const newline = Buffer.from(endsLine ? "" : "\n");
	if (runStart < 0 || joined) return newline;
	const bytes = (endsLine ? buf.length - 1 : buf.length) - runStart;
	return Buffer.concat([newline, Buffer.from(`${JSON.stringify({ type: TORN_TAIL, ts, bytes })}\n`)]);
}

/** Append one record and fsync it. A short write leaves this writer's own
 *  half as a torn tail: it is sealed and the WHOLE record written again,
 *  once — never the remainder, which another writer's record may already
 *  follow. `write` is the test seam for a planted short write. */
export function appendFramed(journal: string, record: Record<string, unknown>, write: (fd: number, out: Buffer) => number = writeSync): void {
	const line = Buffer.from(`${JSON.stringify(record)}\n`);
	const fd = openSync(journal, "a");
	try {
		let out = Buffer.concat([sealFor(readFileSync(journal)), line]);
		if (write(fd, out) !== out.length) {
			out = Buffer.concat([sealFor(readFileSync(journal)), line]);
			const n = write(fd, out);
			if (n !== out.length) throw new Error(`task journal ${journal}: a short write, twice (${n} of ${out.length} bytes)`);
		}
		// Windows: an append handle cannot be flushed; the flush goes
		// through a read-write handle (the runtime journal's syncFile)
		if (process.platform === "win32") {
			const sync = openSync(journal, "r+");
			try {
				fsyncSync(sync);
			} finally {
				closeSync(sync);
			}
		} else fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
}
