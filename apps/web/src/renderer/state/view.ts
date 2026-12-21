/** A thing added to the line: a picture (sent as an image block), a text file (sent as its text, named) or any other file (sent as its path). */
export type Attachment = { readonly kind: "image"; readonly name: string; readonly mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif"; readonly data: string; /** its file on this computer, when it has one */ readonly path?: string } | { readonly kind: "file"; readonly name: string; readonly text: string } | { readonly kind: "path"; readonly name: string; readonly path: string };

/** What the page keeps of how a Work was left, beside its state: where the person was reading (a block of a turn, and its offset from the
 *  top of the view; null: at the end, following) and the line they had not sent. A Work shown again gets both back. */
export interface View {
	pos: { readonly turn: string; readonly n: number; readonly top: number } | null;
	draft: { readonly text: string; readonly attached: readonly Attachment[] } | null;
	/** lines that could not be sent (finding #54), for the box to take: kept here until it does, so another Work's box never gets them */
	back: { readonly text: string; readonly attached: readonly Attachment[] } | null;
	/** a Send the box holds (plan 2026-12-20 section 3): the settings not read yet, or no model; kept here so a new box keeps holding it */
	held?: "unknown" | "model" | null;
}
