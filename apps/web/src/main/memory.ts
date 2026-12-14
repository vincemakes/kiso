import { kisoHome } from "@vincemakes/kiso-runtime";
import { forgetNote, isNoteFile, MEMORY_MAX_NOTES, projectMemory, readNotes, saveNote } from "@vincemakes/kiso-code/policy";
import { Refusal } from "./files.js";
import type { MemoryReply } from "../shared/memory.js";

/**
 * ADR-0065 Amendment 2: the person's doors to a folder's memory notes: the list, deleting one, saving an edit of one. What a note
 * is, and every refusal of an edit, is the terminal's (`memory.ts`, through the policy door): the same check a model's write meets.
 */

export function memoryOf(workspace: string): MemoryReply {
	const { id, dir } = projectMemory(kisoHome(), workspace);
	const { notes, skipped } = readNotes(dir);
	return { identity: id.identity, proof: id.proof, folder: dir, max: MEMORY_MAX_NOTES, notes: notes.map((n) => ({ ...n, modified: n.modified.getTime() })), skipped };
}

/** `{ forget: file }`, or `{ save: file, text, was }` with `was` the text the edit started from; the answer is the list after it. */
export function changeMemory(workspace: string, body: Readonly<Record<string, unknown>>): MemoryReply {
	const { forget, save, text, was } = body;
	const file = forget ?? save;
	// judged before anything is looked up on disk
	if (typeof file !== "string" || !isNoteFile(file)) throw new Refusal(400, "not a note name");
	if (forget !== undefined) {
		if (!forgetNote(kisoHome(), workspace, file).removed) throw new Refusal(404, `there is no note named ${file.slice(0, -3)}`);
	} else {
		if (typeof text !== "string" || typeof was !== "string") throw new Refusal(400, "an edit is the new text and the text it started from");
		const refusal = saveNote(kisoHome(), workspace, file, text, was);
		if (refusal !== null) throw new Refusal(409, refusal);
	}
	return memoryOf(workspace);
}
