/**
 * What a paste writes (ADR-0068, 3.2). Never the bracket's own markers, so a pasted text cannot end the bracket early. When the program
 * did not ask for the bracket, no control character but tab and the line breaks either (an ESC or a Ctrl-C in it would act as a key),
 * and the person is asked first when it would run a line or lost a character. Pure: scripts/checks/term.mjs.
 */
export interface Paste {
	readonly text: string;
	readonly lines: number;
	readonly removed: number;
	/** it holds a line break, which runs what comes before it */
	readonly runs: boolean;
	readonly ask: boolean;
}

export function pasted(raw: string, bracketed: boolean): Paste {
	let removed = 0;
	let text = raw.replace(/\x1b\[20[01]~/g, "");
	if (!bracketed) text = text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, () => ((removed += 1), ""));
	const runs = /[\r\n]/.test(text);
	return { text, lines: text.split(/\r\n|\r|\n/).filter((line) => line !== "").length, removed, runs, ask: !bracketed && (runs || removed > 0) };
}

/** What the question says. */
export const question = ({ lines, removed, runs }: Paste): string =>
	`${!runs ? "Paste this text?" : lines > 1 ? `Paste ${lines} lines? Each runs as a command.` : "Paste this line? It runs as a command."}${removed > 0 ? ` ${removed} control character${removed === 1 ? " was" : "s were"} taken out.` : ""}`;
