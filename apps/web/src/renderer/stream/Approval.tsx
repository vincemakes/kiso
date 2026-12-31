import { useContext, useState, type ReactNode } from "react";
import { fmt, t } from "../i18n/index.js";
import { editDiff } from "../state/diff.js";
import type { Ask, Item } from "../state/model.js";
import { Warn } from "./Icons.js";
import { useNamed, type Named } from "../state/kisopages.js";
import { WorkContext } from "./links.js";
import { appNamed, appOf, useApps, workOf } from "../state/computer.js";
import { AppAsk } from "./AppAsk.js";

/** what the browser's actions ask for: to look (as a look does), to use the page, or to run a script in it */
const ASKS: Readonly<Record<string, string>> = { click: "askUse", type: "askUse", press: "askUse", eval: "askScript" };

/** one line of what the model would type, cut short: the card shows it as text, never as markup */
const line = (s: string, max = 80): string => ((one) => ([...one].length > max ? `${[...one].slice(0, max - 1).join("")}…` : one))(s.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim());

/** The card's title and the detail under it, by what is being asked; `named`: what the desktop's main judged of this call (its page's
 *  site, the name of what it acts on, whether it may not be undone), never the page's id or an entry's (state/kisopages.ts);
 *  when main said nothing, a click, a type or a press is warned of as one that may not be undone. */
export function describe(ask: Ask, named?: Named): { title: string; detail: { text: string; mark: "" | "a" | "d" }[] } {
	const i = ask.input;
	const str = (k: string): string => (typeof i[k] === "string" ? (i[k] as string) : "");
	if (ask.name === "shell") return { title: t.askRun, detail: [{ text: str("command"), mark: "" }] };
	if (ask.name === "edit_file") {
		const diff = editDiff(i).map((l) => ({ text: `${l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "} ${l.text}`, mark: (l.kind === "add" ? "a" : l.kind === "del" ? "d" : "") as "" | "a" | "d" }));
		return { title: fmt(t.askEdit, { path: str("path") }), detail: diff };
	}
	if (ask.name === "write_file") return { title: fmt(t.askWrite, { path: str("path") }), detail: str("content").split("\n").slice(0, 12).map((text) => ({ text: `+ ${text}`, mark: "a" as const })) };
	if (ask.name === "browser") {
		const action = str("action");
		// an outside site is allowed as its exact host (ADR-0069)
		const site = action === "open" && /^https?:\/\//i.test(str("target")) ? URL.parse(str("target"))?.hostname.replace(/^www\./i, "") : undefined;
		if (site !== undefined && !/^(localhost|127\.0\.0\.1|\[::1\])$/i.test(site)) return { title: fmt(t.askOpen, { target: site }), detail: [{ text: str("target"), mark: "" }, { text: fmt(t.askSiteOnly, { host: site }), mark: "" }] };
		if (action === "open") return { title: fmt(t.askOpen, { target: str("target") }), detail: [{ text: `${t.verb["browser_open"]} ${str("target")}`, mark: "" }] };
		const title = fmt((t as unknown as Record<string, string>)[ASKS[action] ?? "askLook"]!, { page: named?.site || t.askNoPage });
		const thing = named?.name !== undefined ? `"${line(named.name)}"` : t.askNoName;
		// what `type` puts in a field only when main read it as a plain one: a password is never shown
		const what = action === "eval" ? `${t.verb["browser_eval"]} ${str("expression")}` : action === "type" ? (named?.field === "plain" ? fmt(t.askTyped, { text: `"${line(str("text"))}"`, entry: thing }) : fmt(t.askTypedHidden, { entry: thing })) : action === "press" ? `${t.verb["browser_press"]} ${str("target") !== "" || named?.name !== undefined ? fmt(t.askKeyIn, { key: line(str("key"), 40), entry: thing }) : line(str("key"), 40)}` : action === "click" ? `${t.verb["browser_click"]} ${thing}` : (t.verb[`browser_${action}`] ?? action);
		return { title, detail: [{ text: what, mark: "" }, ...(named?.undo === true || (named === undefined && (action === "click" || action === "type" || action === "press")) ? [{ text: t.askNoUndo, mark: "" as const }] : [])] };
	}
	return { title: fmt(t.askOther, { name: ask.name }), detail: [{ text: JSON.stringify(i), mark: "" }] };
}

/** What the approval was about, in a few words: the file, or the command's first line. */
function summary(ask: Ask): string {
	const i = ask.input;
	const v = ask.name === "shell" ? i["command"] : ask.name === "computer" ? i["app"] : i["path"];
	return typeof v === "string" ? v.split("\n")[0]! : "";
}

/** An approval, as its own card. It is never folded into the process while open. */
export function Approval({ ask, items, onAnswer }: { readonly ask: Ask; readonly items?: readonly Item[]; readonly onAnswer: ((decisionId: string, allow: boolean, reason?: string) => void) | null }): ReactNode {
	const [sent, setSent] = useState(false);
	const session = useContext(WorkContext);
	const named = useNamed(session, ask.name === "browser" ? ask.callId : undefined);
	const apps = useApps(session), app = appNamed(apps, ask.name === "computer" ? ask.callId : undefined);
	if (ask.decision !== "open") {
		return (
			<div className="note" data-kind="ask-decided">
				<span className={ask.decision === "approved" ? "ok" : "no"} />
				{ask.decision === "approved" ? t.approved : t.denied} · {t.verb[ask.name] ?? ask.name} {summary(ask)}
			</div>
		);
	}
	if (ask.name === "computer") return <AppAsk ask={ask} app={app ?? appOf(ask.callId, ask.input)} apps={apps} work={workOf(session)} {...(items !== undefined ? { items } : {})} onAnswer={onAnswer} />;
	const { title, detail } = describe(ask, named);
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
