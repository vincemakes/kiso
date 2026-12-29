import { fmt, t } from "../i18n/index.js";

/** A runtime notice the model was given (a task ended): drawn as a quiet line, never as the person's. */
export interface Notice {
	readonly kind: "notice";
	readonly id: string;
	readonly seq: number;
	readonly text: string;
	/** the task's title or the agent's role after the text, else "" */
	readonly name: string;
	/** a failure's text is red */
	readonly tone: "" | "fail";
	/** "exit 2" beside a failure, else "" */
	readonly code: string;
	/** a background task or agent that ended, however it ended: the quiet form folds it in with the steps around it */
	readonly ended?: true;
}

type Line = Pick<Notice, "text" | "name" | "tone" | "code" | "ended">;
type Via = { readonly kind?: unknown; readonly items?: unknown };
type Status = keyof typeof t.taskNotice;

const attr = (tag: string, name: string): string => new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1] ?? "";

/** The lines a runtime notice reads as, one for each task it reports: "Background task finished: ‹title›", "… failed: ‹title› · exit 2",
 *  "Background agent finished: ‹role›"; the title is found on this Work's own steps, and an id it does not know has none. Which
 *  tasks: the event's own receipts (`via.items`), never the text alone, since a tag can also stand in a command's output or an
 *  agent's answer. A log from before the receipts is read by its tags, without those marked as reported earlier. */
export function noticesOf(raw: string, via: Via | undefined, titleOf: (id: string) => string | null = () => null): readonly Line[] {
	const tags = raw.match(/^<kiso-task [^\n]*?\/>/gm) ?? [];
	const receipts = via?.kind === "tasks" && Array.isArray(via.items) ? (via.items as readonly { readonly taskId: string; readonly transition: string }[]) : [];
	const told = receipts.length > 0
		? receipts.map((r) => ({ id: r.taskId, status: r.transition, tag: tags.find((x) => attr(x, "id") === r.taskId && attr(x, "status") === r.transition) ?? "" }))
		: tags.filter((x) => attr(x, "reported") === "").map((x) => ({ id: attr(x, "id"), status: attr(x, "status"), tag: x }));
	if (told.length === 0) return [{ text: raw.replace(/<[^>]*>/g, "").trim().split("\n")[0]!.slice(0, 120), name: "", tone: "", code: "" }];
	return told.map(({ id, status, tag }) => {
		const agent = attr(tag, "kind") === "agent";
		const exit = attr(tag, "code");
		// an old log could say "exited" beside a code other than 0
		const how: Status = status === "exited" && exit !== "" && exit !== "0" ? "failed" : status in t.taskNotice ? (status as Status) : "unknown";
		return {
			text: (agent ? t.agentNotice : t.taskNotice)[how],
			name: agent ? attr(tag, "role") : (titleOf(id) ?? ""),
			tone: how === "failed" ? "fail" : "",
			code: how === "failed" && exit !== "" && exit !== "0" ? fmt(t.noticeExit, { code: exit }) : "",
			...(how === "exited" || how === "failed" || how === "stopped" ? { ended: true as const } : {}),
		};
	});
}
