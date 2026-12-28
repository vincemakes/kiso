import { useContext, useState, type ReactNode } from "react";
import { fmt, t } from "../i18n/index.js";
import { editDiff } from "../state/diff.js";
import type { Ask, Item } from "../state/model.js";
import { Warn } from "./Icons.js";
import { SeenContext, seenOf } from "./seen.js";

/** what the browser's actions ask for: to look (as a look does), to use the page, or to run a script in it */
const ASKS: Readonly<Record<string, string>> = { click: "askUse", type: "askUse", press: "askUse", eval: "askScript" };

/** The card's title and the detail under it, by what is being asked; `seen`: the conversation's items, for a page's address and an entry's name. */
export function describe(ask: Ask, seen: readonly Item[] = []): { title: string; detail: { text: string; mark: "" | "a" | "d" }[] } {
	const i = ask.input;
	const str = (k: string): string => (typeof i[k] === "string" ? (i[k] as string) : "");
	if (ask.name === "shell") return { title: t.askRun, detail: [{ text: str("command"), mark: "" }] };
	if (ask.name === "edit_file") {
		const diff = editDiff(i).map((l) => ({ text: `${l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "} ${l.text}`, mark: (l.kind === "add" ? "a" : l.kind === "del" ? "d" : "") as "" | "a" | "d" }));
		return { title: fmt(t.askEdit, { path: str("path") }), detail: diff };
	}
	if (ask.name === "write_file") return { title: fmt(t.askWrite, { path: str("path") }), detail: str("content").split("\n").slice(0, 12).map((text) => ({ text: `+ ${text}`, mark: "a" as const })) };
	// the page, and what is done in it; never what `type` would put in a field: it may be a password
	if (ask.name === "browser") {
		const action = str("action");
		// an outside site is allowed as its exact host (ADR-0069)
		const site = action === "open" && /^https?:\/\//i.test(str("target")) ? URL.parse(str("target"))?.hostname.replace(/^www\./i, "") : undefined;
		if (site !== undefined && !/^(localhost|127\.0\.0\.1|\[::1\])$/i.test(site)) return { title: fmt(t.askOpen, { target: site }), detail: [{ text: str("target"), mark: "" }, { text: fmt(t.askSiteOnly, { host: site }), mark: "" }] };
		const { host, entry } = seenOf(seen, str("page"), str("target"));
		const page = host ?? fmt(t.askPage, { page: str("page") });
		const title = action === "open" ? fmt(t.askOpen, { target: str("target") }) : fmt((t as unknown as Record<string, string>)[ASKS[action] ?? "askLook"]!, { page });
		const at = entry ?? str("target");
		const what = action === "eval" ? str("expression") : str("key") !== "" && at !== "" ? fmt(t.askKeyIn, { key: str("key"), entry: at }) : at || str("key");
		// on an outside site, only a step that cannot be taken back asks (ADR-0069)
		const outside = action in ASKS && action !== "eval" && host !== undefined && !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host);
		return { title, detail: [{ text: [action === "type" ? t.askInto : (t.verb[`browser_${action}`] ?? action), what].filter(Boolean).join(" "), mark: "" }, ...(outside ? [{ text: t.askNoUndo, mark: "" as const }] : [])] };
	}
	return { title: fmt(t.askOther, { name: ask.name }), detail: [{ text: JSON.stringify(i), mark: "" }] };
}

/** What the approval was about, in a few words: the file, or the command's first line. */
function summary(ask: Ask): string {
	const i = ask.input;
	const v = ask.name === "shell" ? i["command"] : i["path"];
	return typeof v === "string" ? v.split("\n")[0]! : "";
}

/** An approval, as its own card. It is never folded into the process while open. */
export function Approval({ ask, onAnswer }: { readonly ask: Ask; readonly onAnswer: ((decisionId: string, allow: boolean) => void) | null }): ReactNode {
	const [sent, setSent] = useState(false);
	const seen = useContext(SeenContext);
	if (ask.decision !== "open") {
		return (
			<div className="note" data-kind="ask-decided">
				<span className={ask.decision === "approved" ? "ok" : "no"} />
				{ask.decision === "approved" ? t.approved : t.denied} · {t.verb[ask.name] ?? ask.name} {summary(ask)}
			</div>
		);
	}
	const { title, detail } = describe(ask, seen);
	const answer = (allow: boolean): void => {
		setSent(true);
		onAnswer?.(ask.decisionId, allow);
	};
	return (
		<div className="ask" data-kind="ask" data-decision={ask.decisionId}>
			<div className="h">
				<Warn />
				{title}
			</div>
			<pre>
				{detail.map((l, i) => (
					<div key={i} className={l.mark}>
						{l.text || " "}
					</div>
				))}
			</pre>
			<button className="btn pri" disabled={sent || onAnswer === null} onClick={() => answer(true)} data-act="allow">
				{t.allow}
			</button>
			<button className="btn" disabled={sent || onAnswer === null} onClick={() => answer(false)} data-act="deny">
				{t.deny}
			</button>
		</div>
	);
}
